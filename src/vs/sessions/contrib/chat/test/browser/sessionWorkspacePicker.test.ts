/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { getWindow } from '../../../../../base/browser/dom.js';
import { isManagedHoverTooltipMarkdownString } from '../../../../../base/browser/ui/hover/hover.js';
import { getBaseLayerHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate2.js';
import { IAction, SubmenuAction, toAction } from '../../../../../base/common/actions.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Schemas } from '../../../../../base/common/network.js';
import * as touch from '../../../../../base/browser/touch.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { CancellationError, errorHandler } from '../../../../../base/common/errors.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, IObservable, ISettableObservable, observableValue, waitForState } from '../../../../../base/common/observable.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService, IWorkspaceRecency } from '../../../../../workbench/services/sessions/common/sessionWorkspaces.js';
import { SESSIONS_WORKSPACES_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { ActionListItemKind, ActionListWidget, IActionListDelegate, IActionListItem, IActionListOptions } from '../../../../../platform/actionWidget/browser/actionList.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { NullOpenerService } from '../../../../../platform/opener/test/common/nullOpenerService.js';
import '../../../../../base/browser/ui/codicons/codiconStyles.js';
import { RemoteAgentHostConnectionStatus, IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { TUNNEL_ADDRESS_PREFIX } from '../../../../../platform/agentHost/common/tunnelAgentHost.js';
import { cloudSandboxAddress } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { AGENT_HOST_SCHEME, agentHostAuthority } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { devContainerSamples, devContainerSampleUri, findDevContainerSample } from '../../../../../platform/agentHost/common/devContainerSamples.js';
import { DevContainerAgentHostEnabledSettingId, DevContainerSamplesEnabledSettingId } from '../../../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { TestStorageService } from '../../../../../workbench/test/common/workbenchTestServices.js';
import { IPreferencesService } from '../../../../../workbench/services/preferences/common/preferences.js';
import { IOutputService } from '../../../../../workbench/services/output/common/output.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { basename, extUri } from '../../../../../base/common/resources.js';
import { ISessionsProvidersChangeEvent, ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISendRequestOptions, ISessionChangeEvent, ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { AgentHostFilterConnectionStatus, IAgentHostFilterEntry, IAgentHostFilterService } from '../../../../../workbench/contrib/sessions/common/agentHostFilter.js';
import { IAgentHostSessionsProvider } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { GITHUB_REMOTE_FILE_SCHEME, IGitHubInfo, ISession, ISessionWorkspace, ISessionWorkspaceBrowseAction, SessionStatus, SessionTypeAuthRequirement, SESSION_WORKSPACE_GROUP_GITHUB, SESSION_WORKSPACE_GROUP_LOCAL, SESSION_WORKSPACE_GROUP_REMOTE } from '../../../../../workbench/services/sessions/common/session.js';
import { type IResolvedFolderWorkspace, IWorkspacePickerItem, IWorkspacePickerOptions, WorkspacePicker } from '../../../../../workbench/contrib/sessions/browser/chat/sessionWorkspacePicker.js';
import { WebWorkspacePicker } from '../../../../../workbench/contrib/sessions/browser/chat/webWorkspacePicker.js';
import { NewSessionWorkspacePreselectionSource } from '../../../../../workbench/contrib/sessions/browser/newSessionComposerService.js';
import { ISelectNoWorkspaceOptions, WorkspaceSelectionOrigin } from '../../../../../workbench/services/sessions/common/workspaceSelection.js';
import { NewChatWidget } from '../../../../../workbench/contrib/sessions/browser/chat/newChatWidget.js';
import { SessionFolderPills } from '../../../../../workbench/contrib/sessions/browser/chat/sessionFolderPills.js';
import { ICreateNewSessionOptions } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { INewSessionTarget } from '../../../../../workbench/contrib/sessions/browser/parts/chatView.js';
import '../../../../../workbench/contrib/sessions/browser/chat/media/chatWidget.css';
import '../../../../../workbench/contrib/sessions/browser/chat/media/defaultNewSessionPresentation.css';
import { ISessionsRecentWorkspacesService, SessionsRecentWorkspacesService } from '../../../../../workbench/contrib/sessions/browser/sessionsRecentWorkspacesService.js';
import { AutomationsWorkspacePicker, MobileAutomationsWorkspacePicker } from '../../../automations/browser/automationDialog.js';
import { AutomationIsolationModel } from '../../../automations/common/isolationGroupModel.js';
import { buildMobileWorkspacePickerRows, showMobileWorkspacePickerSheet } from '../../../../../workbench/contrib/sessions/browser/chat/mobile/mobileWorkspacePickerSheet.js';
import { IWorkbenchLayoutService } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { AutomationToolCatalog, IAutomationProviderConfiguration, IAutomationWorkspaceTarget } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { IWorkspacesService } from '../../../../../platform/workspaces/common/workspaces.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService, IFileDialogService, IOpenDialogOptions } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestDialogService } from '../../../../../platform/dialogs/test/common/testDialogService.js';
import { createFileSystemProviderError, FileSystemProviderErrorCode, IFileContent, IFileService, IFileStatWithPartialMetadata, IFileSystemWatcher } from '../../../../../platform/files/common/files.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService, MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { SessionWorkspacesEnabledContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { NEW_SESSION_WORKSPACE_COMMAND_ID, SessionWorkspaceEditorAvailableContext } from '../../../../../workbench/contrib/sessions/browser/workspaceEditor/sessionWorkspaceEditorCommands.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { INotification, INotificationHandle, INotificationService, NoOpNotification, NotificationMessage } from '../../../../../platform/notification/common/notification.js';
import { IProgressService } from '../../../../../platform/progress/common/progress.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { AGENTIC_SIGN_IN_COMMAND_ID } from '../../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { IChatRequestVariableEntry, toPasteVariableEntry } from '../../../../../workbench/contrib/chat/common/attachments/chatVariableEntries.js';
import { getAdditionalFolderContextId, getAdditionalRepositoryContextId } from '../../../../../workbench/contrib/sessions/common/newChatContextIds.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../platform/hover/test/browser/nullHoverService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { hasOnboardingTargetSelection, onDidSelectOnboardingTarget } from '../../../../../workbench/contrib/onboarding/browser/spotlight/onboardingTarget.js';
import { getDefaultSessionCreationEnvironment, ISessionCreationEnvironment } from '../../../../../workbench/contrib/sessions/browser/chat/sessionEnvironmentPicker.js';

// ---- Storage key (must match the one in sessionWorkspacePicker.ts) ----------
const STORAGE_KEY_RECENT_WORKSPACES = 'sessions.recentlyPickedWorkspaces';

// ---- Mock providers ---------------------------------------------------------

// Maps mock provider id → URI path prefix it resolves. In production, the
// URI's authority/scheme determines which provider can resolve it; the
// tests use file URIs only, so we map provider ids to their conventional
// path roots (e.g. /remote, /local, /copilot, /agent-host).
const MOCK_PROVIDER_PATH_PREFIXES: Record<string, string> = {
	'agenthost-remote-1': '/remote',
	'local-1': '/local',
	'default-copilot': '/copilot',
	'local-agent-host': '/agent-host',
};

function createMockProvider(id: string, opts?: {
	connectionStatus?: ISettableObservable<RemoteAgentHostConnectionStatus>;
	hostDescription?: IAgentHostSessionsProvider['hostDescription'];
	isVisibleInEnvironmentPicker?: IAgentHostSessionsProvider['isVisibleInEnvironmentPicker'];
	canRemove?: boolean;
	browseActions?: readonly ISessionWorkspaceBrowseAction[];
	supportsWorkspaceSelection?: boolean;
	canConnectOnDemand?: boolean;
	connect?: () => Promise<void>;
	onDidReportConnectProgress?: Event<{ readonly connectionKey: string; readonly message: string }>;
	onDidChangeSessionTypes?: Event<void>;
	remoteAddress?: string;
	getSessions?: () => ISession[];
	onDidChangeSessions?: Event<ISessionChangeEvent>;
	group?: string;
	onDidChangeDevContainerAvailability?: Event<void>;
	isDevContainerWorkspaceAvailable?: (workspaceUri: URI) => Promise<boolean>;
}): ISessionsProvider {
	const pathPrefix = MOCK_PROVIDER_PATH_PREFIXES[id];
	const canResolve = (uri: URI) => !pathPrefix || uri.path === pathPrefix || uri.path.startsWith(`${pathPrefix}/`) || (id === 'local-agent-host' && !!findDevContainerSample(uri));
	const base = {
		id,
		label: `Provider ${id}`,
		environment: { id, label: `Provider ${id}` },
		icon: Codicon.remote,
		order: 0,
		sessionTypes: [],
		onDidChangeSessionTypes: opts?.onDidChangeSessionTypes ?? Event.None,
		browseActions: opts?.browseActions ?? [],
		supportsWorkspaceSelection: opts?.supportsWorkspaceSelection,
		resolveWorkspace: (uri: URI): ISessionWorkspace | undefined => {
			if (!canResolve(uri)) {
				return undefined;
			}
			return {
				uri,
				label: uri.path.substring(1) || uri.path,
				icon: Codicon.folder,
				group: opts?.group,
				folders: [{
					root: uri,
					workingDirectory: uri,
					name: uri.path.substring(1) || uri.path,
					description: undefined,
					gitRepository: { uri, workTreeUri: undefined, baseBranchName: undefined, gitHubInfo: constObservable(undefined) },
				}],
				requiresWorkspaceTrust: false,
				isVirtualWorkspace: false,
			};
		},
		onDidChangeSessions: opts?.onDidChangeSessions ?? Event.None,
		onDidMoveChat: Event.None,
		getSessions: opts?.getSessions ?? (() => []),
		getSession: () => undefined,
		createNewSession: () => { throw new Error('Not implemented'); },
		createQuickChat: () => { throw new Error('Not implemented'); },
		deleteNewSession: () => { },
		getSessionTypes: () => [],
		renameChat: async () => { },
		renameSession: async () => { },
		getModelsSnapshot: () => ({ models: [], desiredModelResolution: { kind: 'notRequested' as const }, modelTarget: undefined }),
		getModelPickerOptions: () => ({ showUnavailableFeatured: false, showManageModelsAction: false }),
		onDidChangeModels: Event.None,
		setModel: () => { },
		archiveSession: async () => { },
		unarchiveSession: async () => { },
		setSessionReadState: async () => { },
		deleteSession: async () => { },
		deleteSessions: async () => { },
		deleteChat: async () => true,
		canMoveChat: () => false,
		moveChat: async () => { },
		canMoveSessionUnder: () => false,
		moveSessionUnder: async () => { },
		createNewChat: async () => { throw new Error('Not implemented'); },
		getNestedChatWorkspaceSupport: () => undefined,
		resolveNestedChatFolder: async () => { throw new Error('Not implemented'); },
		getNestedChatBranches: async () => [],
		applyNestedChatWorkspace: async () => { throw new Error('Not implemented'); },
		forkChat: async () => { throw new Error('Not implemented'); },
		createSideChat: async () => { throw new Error('Not implemented'); },
		sendRequest: async (_sessionId: string, _chatResource: URI, _options: ISendRequestOptions) => { throw new Error('Not implemented'); },
	};
	if (opts?.connectionStatus || opts?.isDevContainerWorkspaceAvailable || opts?.onDidChangeDevContainerAvailability) {
		return {
			...base,
			canConnectOnDemand: opts.canConnectOnDemand,
			connect: opts.connect,
			connectionStatus: opts.connectionStatus,
			hostDescription: opts.hostDescription,
			isVisibleInEnvironmentPicker: opts.isVisibleInEnvironmentPicker,
			canRemove: opts.canRemove,
			onDidReportConnectProgress: opts.onDidReportConnectProgress,
			remoteAddress: opts.remoteAddress,
			onDidChangeDevContainerAvailability: opts.onDidChangeDevContainerAvailability,
			isDevContainerWorkspaceAvailable: opts.isDevContainerWorkspaceAvailable,
			onDidChangeSessionConfig: Event.None,
			getSessionConfig: () => undefined,
			setSessionConfigValue: async () => { },
			replaceSessionConfig: async () => { },
			getSessionConfigCompletions: async () => [],
			getCreateSessionConfig: () => undefined,
			clearSessionConfig: () => { },
			onDidChangeRootConfig: Event.None,
			getRootConfig: () => undefined,
			setRootConfigValue: async () => { },
			replaceRootConfig: async () => { },
		} as unknown as IAgentHostSessionsProvider;
	}
	return base;
}

class MockSessionsProvidersService extends Disposable {
	declare readonly _serviceBrand: undefined;

	batchProviderChanges<T>(fn: () => T): T {
		return fn();
	}

	private readonly _onDidChangeProviders = this._register(new Emitter<ISessionsProvidersChangeEvent>());
	readonly onDidChangeProviders: Event<ISessionsProvidersChangeEvent> = this._onDidChangeProviders.event;

	private _providers: ISessionsProvider[] = [];

	setProviders(providers: ISessionsProvider[]): void {
		const oldProviders = this._providers;
		this._providers = providers;
		const oldIds = new Set(oldProviders.map(p => p.id));
		const newIds = new Set(providers.map(p => p.id));
		this._onDidChangeProviders.fire({
			added: providers.filter(p => !oldIds.has(p.id)),
			removed: oldProviders.filter(p => !newIds.has(p.id)),
		});
	}

	registerProvider(provider: ISessionsProvider): IDisposable {
		this.setProviders([...this._providers, provider]);
		return toDisposable(() => this.setProviders(this._providers.filter(p => p !== provider)));
	}

	registerSessionBackend(): IDisposable {
		throw new Error('Unexpected internal session backend');
	}

	getProviders(): ISessionsProvider[] {
		return this._providers;
	}

	getProvider<T extends ISessionsProvider>(providerId: string): T | undefined {
		return this._providers.find(p => p.id === providerId) as T | undefined;
	}

	resolveWorkspace(folderUri: URI, preferredProviderId?: string) {
		if (preferredProviderId) {
			const preferred = this.getProvider(preferredProviderId);
			const workspace = preferred?.resolveWorkspace(folderUri);
			if (workspace) {
				return { providerId: preferredProviderId, workspace };
			}
		}
		for (const provider of this.getProviders()) {
			const workspace = provider.resolveWorkspace(folderUri);
			if (workspace) {
				return { providerId: provider.id, workspace };
			}
		}
		return undefined;
	}
}

class RecordingNotificationHandle extends NoOpNotification {
	closed = false;
	messages: NotificationMessage[] = [];

	constructor(message: NotificationMessage) {
		super();
		this.messages.push(message);
	}

	override updateMessage(message: NotificationMessage): void {
		this.messages.push(message);
	}

	override close(): void {
		this.closed = true;
	}
}

class RecordingNotificationService extends TestNotificationService {
	readonly handles: RecordingNotificationHandle[] = [];
	readonly errors: Array<string | Error> = [];

	override notify(notification: INotification): INotificationHandle {
		const handle = new RecordingNotificationHandle(notification.message);
		this.handles.push(handle);
		return handle;
	}

	override error(error: string | Error): INotificationHandle {
		this.errors.push(error);
		return super.error(error);
	}
}

class DispatchingWorkspacePicker extends WorkspacePicker {
	getItems() {
		return this._buildItems();
	}

	getListOptions(items: readonly IActionListItem<IWorkspacePickerItem>[]): IActionListOptions {
		return this._buildListOptions(items, undefined);
	}

	dispatchFolder(folderUri: URI, providerId: string): Promise<boolean> {
		return this._dispatchPickerItem({ folderUri, providerId });
	}

	dispatchItem(item: IWorkspacePickerItem): Promise<boolean> {
		return this._dispatchPickerItem(item);
	}

	setDirectFilter(group: string | undefined, attachesContext?: boolean): void {
		this._setDirectPickerFilter(group, attachesContext);
	}

	selectTab(group: string): void {
		this._selectWorkspaceGroup(group);
	}
}

class TestWebWorkspacePicker extends WebWorkspacePicker {
	dispatchItem(item: IWorkspacePickerItem): Promise<boolean> {
		return this._dispatchPickerItem(item);
	}

	getItems() {
		return this._buildItems();
	}

	async select(label: string): Promise<void> {
		const entry = this.getItems().find(candidate => candidate.label === label);
		assert.ok(entry?.item, `Expected picker item '${label}'`);
		await this._dispatchPickerItem(entry.item);
	}
}

class TestAutomationsWorkspacePicker extends AutomationsWorkspacePicker {
	waitForTargets(token: CancellationToken): Promise<boolean> {
		return this.waitForWorkspaceTargets(token);
	}

	getItems() {
		return this._buildItems();
	}

	getMobileItems() {
		return this._buildMobileItems();
	}

	getListOptions() {
		return this._buildListOptions(this.getItems(), undefined);
	}

	getItemStates(): Array<{ readonly label: string; readonly checked: boolean }> {
		return this.getItems()
			.filter(entry => entry.item)
			.map(entry => ({ label: entry.label ?? '', checked: entry.item?.checked === true }));
	}

	async select(label: string): Promise<void> {
		const entry = this.getItems().find(candidate => candidate.label === label);
		assert.ok(entry?.item, `Expected picker item '${label}'`);
		await this._dispatchPickerItem(entry.item);
	}
}

// ---- Test helpers -----------------------------------------------------------

function seedStorage(storageService: IStorageService, entries: { uri: URI; providerId: string; checked: boolean }[]): void {
	const stored = entries.map(e => ({
		uri: e.uri.toJSON(),
		providerId: e.providerId,
		checked: e.checked,
	}));
	storageService.store(STORAGE_KEY_RECENT_WORKSPACES, JSON.stringify(stored), StorageScope.PROFILE, StorageTarget.MACHINE);
}

/**
 * `stat` and `exists` as the file service has them: `stat` throws the error its provider has for a folder, if any, and
 * `exists` is false for any error.
 */
function statFolders(errorFor: (folder: URI) => Error | undefined | Promise<Error | undefined>): Pick<IFileService, 'exists' | 'stat'> {
	return {
		exists: async folder => !await errorFor(folder),
		stat: async folder => {
			const error = await errorFor(folder);
			if (error) {
				throw error;
			}
			return upcastPartial<IFileStatWithPartialMetadata>({ resource: folder, isDirectory: true });
		},
	};
}

function notFoundError(): Error {
	return createFileSystemProviderError('not found', FileSystemProviderErrorCode.FileNotFound);
}

function createTestPicker(
	disposables: Pick<DisposableStore, 'add'>,
	providersService: MockSessionsProvidersService,
	storageService?: IStorageService,
	notificationService: INotificationService = new TestNotificationService(),
	pickerCtor: typeof WorkspacePicker | typeof WebWorkspacePicker = WorkspacePicker,
	fileDialogService: Partial<IFileDialogService> = {},
	workspacesService: IWorkspacesService = { getRecentlyOpened: async () => ({ workspaces: [], files: [] }), onDidChangeRecentlyOpened: Event.None } as unknown as IWorkspacesService,
	recentWorkspacesService?: ISessionsRecentWorkspacesService,
	options?: IWorkspacePickerOptions & { readonly configuration?: Record<string, unknown>; readonly quality?: string; readonly telemetryService?: ITelemetryService; readonly hoverService?: IHoverService; readonly commandService?: Partial<ICommandService>; readonly sessionWorkspacesService?: Partial<ISessionWorkspacesService>; readonly contextKeys?: Record<string, boolean> },
	fileService: IFileService = upcastPartial<IFileService>({
		onDidFilesChange: Event.None,
		onDidChangeFileSystemProviderRegistrations: Event.None,
		hasProvider: () => true,
		...statFolders(() => undefined),
	}),
	actionWidgetService?: IActionWidgetService,
	dialogService: IDialogService = new TestDialogService(),
	agentHostFilterService?: IAgentHostFilterService,
	layoutService?: IWorkbenchLayoutService,
): WorkspacePicker {
	const instantiationService = disposables.add(new TestInstantiationService());
	const storage = storageService ?? disposables.add(new TestStorageService());

	instantiationService.stub(IActionWidgetService, actionWidgetService ?? upcastPartial<IActionWidgetService>({ isVisible: false, hide: () => { }, show: () => { }, updateItems: () => { } }));
	instantiationService.stub(IContextViewService, { showContextView: () => ({ close: () => { } }), hideContextView: () => { }, layout: () => { } });
	instantiationService.stub(IStorageService, storage);
	instantiationService.stub(IUriIdentityService, { extUri });
	instantiationService.stub(ISessionsProvidersService, providersService);
	instantiationService.stub(IRemoteAgentHostService, { connections: [] });
	instantiationService.stub(IQuickInputService, {});
	instantiationService.stub(IClipboardService, {});
	instantiationService.stub(IPreferencesService, {});
	instantiationService.stub(IOutputService, {});
	instantiationService.stub(IConfigurationService, new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true, ...options?.configuration }));
	instantiationService.stub(ICommandService, options?.commandService ?? { executeCommand: async () => { } });
	instantiationService.stub(IFileDialogService, fileDialogService);
	instantiationService.stub(IDialogService, dialogService);
	instantiationService.stub(IFileService, upcastPartial<IFileService>({
		...fileService,
		onDidFilesChange: fileService.onDidFilesChange ?? Event.None,
	}));
	// With context keys given, a context key service that matches the rules of the keys
	const contextKeyService: IContextKeyService = options?.contextKeys ? disposables.add(new ContextKeyService(new TestConfigurationService())) : new MockContextKeyService();
	for (const [key, value] of Object.entries(options?.contextKeys ?? {})) {
		contextKeyService.createKey(key, value);
	}
	instantiationService.stub(IContextKeyService, contextKeyService);
	instantiationService.stub(IMenuService, {
		createMenu: () => ({ onDidChange: Event.None, getActions: () => [], dispose: () => { } }),
		getMenuActions: () => [],
	});
	instantiationService.stub(INotificationService, notificationService);
	instantiationService.stub(IProgressService, { withProgress: async (_options, task) => task({ report: () => { } }) });
	instantiationService.stub(IWorkspacesService, workspacesService);
	instantiationService.stub(ILogService, disposables.add(new NullLogService()));
	instantiationService.stub(ISessionsRecentWorkspacesService, recentWorkspacesService ?? disposables.add(instantiationService.createInstance(SessionsRecentWorkspacesService)));
	instantiationService.stub(ITelemetryService, options?.telemetryService ?? NullTelemetryService);
	instantiationService.stub(IHoverService, options?.hoverService ?? NullHoverService);
	instantiationService.stub(IKeybindingService, new MockKeybindingService());
	instantiationService.stub(IAgentHostFilterService, { isDiscovering: false, rediscover: async () => true });
	instantiationService.stub(ISessionWorkspacesService, { getRecencies: () => new ResourceMap<IWorkspaceRecency>(), ...options?.sessionWorkspacesService ?? { workspaces: constObservable([]), getWorkspace: () => undefined, touchWorkspace: () => { } } });
	instantiationService.stub(ILabelService, upcastPartial<ILabelService>({ getUriLabel: uri => uri.path }));
	instantiationService.stub(IProductService, upcastPartial<IProductService>({ quality: options?.quality }));
	if (agentHostFilterService) {
		instantiationService.stub(IAgentHostFilterService, agentHostFilterService);
		instantiationService.stub(IWorkbenchLayoutService, layoutService ?? {});
	}

	return disposables.add(instantiationService.createInstance(pickerCtor, options ?? {}));
}

function createMockSession(
	provider: ISessionsProvider,
	folderUri: URI,
	updatedAt: number,
	options?: { readonly worktreePending?: boolean; readonly workTreeUri?: URI; readonly repositoryUri?: URI; readonly isArchived?: boolean; readonly isExternal?: boolean },
): ISession {
	const workspace = provider.resolveWorkspace(folderUri);
	if (!workspace) {
		throw new Error(`Provider ${provider.id} cannot resolve ${folderUri.toString()}`);
	}
	const firstFolder = workspace.folders[0];
	const sessionWorkspace = options?.workTreeUri && firstFolder?.gitRepository
		? {
			...workspace,
			folders: [
				{ ...firstFolder, gitRepository: { ...firstFolder.gitRepository, uri: options.repositoryUri ?? firstFolder.gitRepository.uri, workTreeUri: options.workTreeUri } },
				...workspace.folders.slice(1),
			],
		}
		: workspace;
	return upcastPartial<ISession>({
		providerId: provider.id,
		updatedAt: constObservable(new Date(updatedAt)),
		workspace: constObservable(sessionWorkspace),
		isArchived: constObservable(options?.isArchived ?? false),
		isExternal: constObservable(options?.isExternal ?? false),
		isQuickChat: constObservable(false),
		worktreePending: constObservable(options?.worktreePending ?? false),
	});
}

/**
 * Builds a {@link SessionsRecentWorkspacesService} and waits for its initial
 * (asynchronous) VS Code recents fetch to complete, so a picker constructed
 * against it afterwards restores against a fully-populated recents list
 * instead of racing the fetch (as happens when {@link createTestPicker}
 * builds its own service inline).
 */
async function createResolvedRecentWorkspacesService(
	disposables: Pick<DisposableStore, 'add'>,
	storageService: IStorageService,
	providersService: MockSessionsProvidersService,
	workspacesService: IWorkspacesService,
	fileService: IFileService = upcastPartial<IFileService>({ onDidChangeFileSystemProviderRegistrations: Event.None, hasProvider: () => false }),
): Promise<ISessionsRecentWorkspacesService> {
	const instantiationService = disposables.add(new TestInstantiationService());
	instantiationService.stub(IStorageService, storageService);
	instantiationService.stub(IUriIdentityService, { extUri });
	instantiationService.stub(IWorkspacesService, workspacesService);
	instantiationService.stub(ISessionsProvidersService, providersService);
	instantiationService.stub(IFileService, fileService);
	instantiationService.stub(ILogService, disposables.add(new NullLogService()));
	const recentWorkspacesService = disposables.add(instantiationService.createInstance(SessionsRecentWorkspacesService));
	await waitForState(recentWorkspacesService.historyLoadState, state => state !== 'loading');
	return recentWorkspacesService;
}

// ---- Assertion helpers ------------------------------------------------------

function assertSelectedProvider(picker: WorkspacePicker, expectedProviderId: string | undefined, message?: string): void {
	assert.strictEqual(picker.selectedResolved?.providerId, expectedProviderId, message);
}

// ---- Tests ------------------------------------------------------------------

suite('WorkspacePicker - Workspaces', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const app = URI.file('/work/app');
	const appLib = URI.file('/work/app-lib');
	const otherLib = URI.file('/other/app-lib');
	const docs = URI.file('/work/docs');
	const product: IRecentSessionWorkspace = { uri: URI.file('/ws/product.code-workspace'), name: 'Product', folders: [app, appLib, otherLib], owned: true, icon: 'rocket' };
	const formerProductUri = URI.file('/ws/old-product.code-workspace');
	const gone: IRecentSessionWorkspace = { uri: URI.file('/ws/gone.code-workspace'), name: 'Gone', folders: [docs], owned: true, missing: true };

	function setupPicker(enabled = true, allowedFolders?: IObservable<readonly URI[]>, quality?: string, workspaceList: readonly IRecentSessionWorkspace[] | IObservable<readonly IRecentSessionWorkspace[]> = [product, gone], storage?: TestStorageService, allowedWorkspace?: IObservable<URI | undefined>, recency: (uri: URI) => IWorkspaceRecency = () => ({})) {
		const catalog = Array.isArray(workspaceList) ? constObservable(workspaceList) : workspaceList as IObservable<readonly IRecentSessionWorkspace[]>;
		const touched: URI[] = [];
		const commands: [string, unknown][] = [];
		const providersService = store.add(new MockSessionsProvidersService());
		providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
		const picker = createTestPicker(store, providersService, storage, undefined, DispatchingWorkspacePicker, undefined, undefined, undefined, {
			restoreFromSessions: false,
			allowedFolders,
			allowedWorkspace,
			configuration: { [SESSIONS_WORKSPACES_ENABLED_SETTING]: enabled },
			quality,
			commandService: { executeCommand: async (id: string, arg: unknown) => { commands.push([id, arg]); return undefined; } },
			sessionWorkspacesService: {
				workspaces: catalog,
				// As the service resolves a workspace by its former file too, after a rename
				getWorkspace: uri => catalog.get().find(workspace => extUri.isEqual(workspace.uri, uri) || (workspace === product && extUri.isEqual(formerProductUri, uri))),
				touchWorkspace: uri => { touched.push(uri); },
				getRecencies: () => new ResourceMap<IWorkspaceRecency>(catalog.get().map((workspace): [URI, IWorkspaceRecency] => [workspace.uri, recency(workspace.uri)])),
			},
		});
		assert.ok(picker instanceof DispatchingWorkspacePicker);
		const workspaceRows = () => picker.getItems().filter(item => item.item?.id?.startsWith('workspacePicker.sessionWorkspace.'));
		return { picker, touched, commands, workspaceRows };
	}

	test('lists workspaces in Stable when they are enabled, as in Insiders', () => {
		assert.deepStrictEqual({
			stable: setupPicker(true, undefined, 'stable').workspaceRows().length,
			insiders: setupPicker(true, undefined, 'insider').workspaceRows().length,
		}, { stable: 2, insiders: 2 });
	});

	test('lists workspaces with their folders, and a missing workspace file that cannot be picked', () => {
		const { workspaceRows } = setupPicker();
		assert.deepStrictEqual(workspaceRows().map(row => ({ label: row.label, description: row.description, disabled: !!row.disabled, aria: row.item?.ariaLabel, folder: row.item?.folderUri?.path, actions: row.toolbarActions?.map(action => action.id) })), [
			{ label: 'Product (Workspace)', description: 'app, work/app-lib, other/app-lib', disabled: false, aria: 'Product (Workspace), app, work/app-lib, other/app-lib', folder: '/work/app', actions: ['workspacePicker.sessionWorkspace.openInEditor', 'workspacePicker.sessionWorkspace.edit', 'workspacePicker.sessionWorkspace.remove'] },
			{ label: 'Gone (Workspace)', description: 'Workspace file missing', disabled: false, aria: 'Gone (Workspace), Workspace file missing, activate to open Edit Workspace', folder: undefined, actions: ['workspacePicker.sessionWorkspace.edit', 'workspacePicker.sessionWorkspace.remove'] },
		]);
	});

	test('offers to open in an editor window only a workspace on this computer', () => {
		const remote: IRecentSessionWorkspace = { uri: URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+host', path: '/ws/remote.code-workspace' }), name: 'Remote', folders: [URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+host', path: '/work/remote' })], owned: true };
		const { workspaceRows } = setupPicker(true, undefined, undefined, [product, remote]);
		assert.deepStrictEqual(workspaceRows().map(row => ({ label: row.label, actions: row.toolbarActions?.map(action => action.id) })), [
			{ label: 'Product (Workspace)', actions: ['workspacePicker.sessionWorkspace.openInEditor', 'workspacePicker.sessionWorkspace.edit', 'workspacePicker.sessionWorkspace.remove'] },
			{ label: 'Remote (Workspace)', actions: ['workspacePicker.sessionWorkspace.edit', 'workspacePicker.sessionWorkspace.remove'] },
		]);
	});

	test('activating a missing workspace opens it for editing instead of selecting it', async () => {
		const { picker, commands, touched, workspaceRows } = setupPicker();
		const selected = picker.selectedFolderUri?.path;
		await picker.dispatchItem(workspaceRows()[1].item!);
		await timeout(0);
		assert.deepStrictEqual({ folder: picker.selectedFolderUri?.path, workspace: picker.selectedSessionWorkspace, touched, commands: commands.map(([id, uri]) => [id, (uri as URI).path]) }, {
			folder: selected, workspace: undefined, touched: [], commands: [['sessions.workspaces.edit', '/ws/gone.code-workspace']],
		});
	});

	test('shows no Workspaces group while workspaces are off', () => {
		const { workspaceRows } = setupPicker(false);
		assert.deepStrictEqual(workspaceRows(), []);
	});

	suite('with the recent folders', () => {
		// Folders the mock local agent host resolves
		const web = URI.file('/agent-host/web');
		const api = URI.file('/agent-host/api');

		function labels(picker: DispatchingWorkspacePicker): string[] {
			return picker.getItems().map(item => item.kind === ActionListItemKind.Separator ? '---' : item.kind === ActionListItemKind.Header ? `header ${item.label}` : item.label ?? '');
		}

		/** The picker with the recent folders `web` and `api`, picked at the times given, and `product` and `gone`, used at theirs. */
		function setupMixed(times: { readonly web?: number; readonly api?: number; readonly product: number; readonly gone: number }, enabled = true) {
			const storage = store.add(new TestStorageService());
			seedStorage(storage, [{ uri: web, providerId: 'local-agent-host', checked: false }, { uri: api, providerId: 'local-agent-host', checked: false }]);
			if (times.web !== undefined && times.api !== undefined) {
				storage.store('sessions.recentlyPickedWorkspacesLastUsed', JSON.stringify({ [extUri.getComparisonKey(web)]: times.web, [extUri.getComparisonKey(api)]: times.api }), StorageScope.PROFILE, StorageTarget.MACHINE);
			}
			return setupPicker(enabled, undefined, undefined, undefined, storage, undefined, uri => ({ lastUsed: extUri.isEqual(uri, product.uri) ? times.product : times.gone }));
		}

		test('lists the workspaces among the recent folders of this computer, most recently used first, without a Workspaces header', () => {
			const rows = (picker: DispatchingWorkspacePicker) => picker.getItems().filter(item => item.kind === ActionListItemKind.Action && (item.item?.folderUri || item.item?.id?.startsWith('workspacePicker.sessionWorkspace.'))).map(item => ({ label: item.label, aria: item.item?.ariaLabel ?? item.label }));
			const workspaceFirst = setupMixed({ web: 300, api: 100, product: 400, gone: 200 }).picker;
			const folderFirst = setupMixed({ web: 300, api: 100, product: 50, gone: 200 }).picker;
			assert.deepStrictEqual({ workspaceFirst: labels(workspaceFirst), folderFirst: labels(folderFirst), rows: rows(workspaceFirst) }, {
				workspaceFirst: ['Product (Workspace)', 'agent-host/web', 'Gone (Workspace)', 'agent-host/api', '---', 'Open Folder...', 'Open Workspace from File...'],
				folderFirst: ['agent-host/web', 'Gone (Workspace)', 'agent-host/api', 'Product (Workspace)', '---', 'Open Folder...', 'Open Workspace from File...'],
				rows: [
					{ label: 'Product (Workspace)', aria: 'Product (Workspace), app, work/app-lib, other/app-lib' },
					{ label: 'agent-host/web', aria: 'agent-host/web' },
					{ label: 'Gone (Workspace)', aria: 'Gone (Workspace), Workspace file missing, activate to open Edit Workspace' },
					{ label: 'agent-host/api', aria: 'agent-host/api' },
				],
			});
		});

		test('shows no hover on workspace or folder rows, and Tab reaches the actions of either', async () => {
			const { picker } = setupMixed({ web: 300, api: 100, product: 400, gone: 200 });
			const items = picker.getItems();
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.set(IKeybindingService, new MockKeybindingService());
			instantiationService.set(IHoverService, NullHoverService);
			instantiationService.set(IOpenerService, NullOpenerService);
			const widget = store.add(instantiationService.createInstance(ActionListWidget<IWorkspacePickerItem>, 'workspacePicker', false, items, { onHide: () => { }, onSelect: () => { } }, undefined, { ...picker.getListOptions(items), onDidChangeFilter: undefined }));
			const wrapper = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
			wrapper.classList.add('action-widget');
			wrapper.append(widget.filterContainer!, widget.domNode);
			store.add({ dispose: () => wrapper.remove() });
			widget.layout(400, 400);
			widget.focus();
			/** Focuses the row labelled `label` in the list, as Up and Down Arrow do, then presses Tab. */
			const tabFrom = (label: string) => {
				widget.domNode.querySelector<HTMLElement>('.monaco-list')?.focus();
				for (let i = 0; i < items.length && widget.getFocusedElement()?.label !== label; i++) {
					widget.focusNext();
				}
				const focused = widget.getFocusedElement()?.label;
				mainWindow.document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
				return [focused, mainWindow.document.activeElement?.getAttribute('aria-label')];
			};
			assert.deepStrictEqual({
				hovers: items.filter(item => item.item?.folderUri || item.item?.id?.startsWith('workspacePicker.sessionWorkspace.')).map(item => [item.label, item.hover]),
				fromWorkspace: tabFrom('Product (Workspace)'),
				fromFolder: tabFrom('agent-host/web'),
			}, {
				hovers: [['Product (Workspace)', undefined], ['agent-host/web', undefined], ['Gone (Workspace)', undefined], ['agent-host/api', undefined]],
				fromWorkspace: ['Product (Workspace)', 'Open in Editor Window'],
				fromFolder: ['agent-host/web', 'Remove'],
			});
		});

		test('lists only the recent folders, in their order, while workspaces are off', () => {
			assert.deepStrictEqual(labels(setupMixed({ web: 300, api: 100, product: 400, gone: 200 }, false).picker), ['agent-host/web', 'agent-host/api', '---', 'Open Folder...']);
		});

		test('restores recent folders stored before they recorded when they were picked, after workspaces used as long ago, until one is picked', async () => {
			// As an older version stored them: in their order, without the time; and the workspaces it used, without one either
			const { picker } = setupMixed({ product: 0, gone: 0 });
			const restored = labels(picker);
			await picker.dispatchFolder(api, 'local-agent-host');
			assert.deepStrictEqual({ restored, afterPick: labels(picker) }, {
				restored: ['Product (Workspace)', 'Gone (Workspace)', 'agent-host/web', 'agent-host/api', '---', 'Open Folder...', 'Open Workspace from File...'],
				afterPick: ['agent-host/api', 'Product (Workspace)', 'Gone (Workspace)', 'agent-host/web', '---', 'Open Folder...', 'Open Workspace from File...'],
			});
		});
	});

	test('picking a workspace selects its default folder and its configuration until another folder is picked', async () => {
		const { picker, touched, workspaceRows } = setupPicker();
		await picker.dispatchItem(workspaceRows()[0].item!);
		const picked = { folder: picker.selectedFolderUri?.path, workspace: picker.selectedSessionWorkspace?.name, config: picker.selectedWorkspaceConfig?.uri.path, touched: touched.map(uri => uri.path) };
		await picker.dispatchFolder(docs, 'local-agent-host');
		assert.deepStrictEqual([picked, { folder: picker.selectedFolderUri?.path, workspace: picker.selectedSessionWorkspace?.name, config: picker.selectedWorkspaceConfig?.uri.path }], [
			{ folder: '/work/app', workspace: 'Product', config: '/ws/product.code-workspace', touched: ['/ws/product.code-workspace'] },
			{ folder: '/work/docs', workspace: undefined, config: undefined },
		]);
	});

	test('a restart restores a picked workspace once it is known, and only its folder while its file is missing or after the user picks', async () => {
		// Folders its provider resolves, as a restart restores only folders a provider knows
		const host: IRecentSessionWorkspace = { uri: URI.file('/ws/host.code-workspace'), name: 'Host', folders: [URI.file('/agent-host/app'), URI.file('/agent-host/lib')], owned: true };
		const missingHost: IRecentSessionWorkspace = { ...host, missing: true };
		const editedHost: IRecentSessionWorkspace = { ...host, folders: [URI.file('/agent-host/app'), URI.file('/agent-host/docs')] };
		const reorderedHost: IRecentSessionWorkspace = { ...host, folders: [URI.file('/agent-host/lib'), URI.file('/agent-host/app')] };
		const storage = store.add(new TestStorageService());
		const { picker, workspaceRows } = setupPicker(true, undefined, undefined, [host], storage);
		await picker.dispatchItem(workspaceRows()[0].item!);
		const selection = (restored: WorkspacePicker) => ({ folder: restored.selectedFolderUri?.path, workspace: restored.selectedSessionWorkspace?.name, config: restored.selectedWorkspaceConfig?.folders.map(folder => folder.path) });
		// As VS Code's recent workspace files load after startup, and a workspace file goes missing
		const restoreThen = (initial: readonly IRecentSessionWorkspace[], later: readonly IRecentSessionWorkspace[], pick?: URI, syncedDraft?: URI, syncedWorkspace?: URI, clear?: boolean, last?: readonly IRecentSessionWorkspace[]) => {
			const catalog = observableValue<readonly IRecentSessionWorkspace[]>('catalog', initial);
			const restored = setupPicker(true, undefined, undefined, catalog, storage).picker;
			const before = selection(restored);
			const announced: (string | undefined)[] = [];
			store.add(restored.onDidSelectWorkspace(folder => announced.push(folder?.path)));
			// A workspace whose folders change is followed instead, once
			store.add(restored.onDidChangeSelectedWorkspaceFolders(workspace => announced.push(`follows ${workspace.path}`)));
			if (pick) {
				restored.setSelectedWorkspace(pick, { fireEvent: false, origin: WorkspaceSelectionOrigin.User, persist: false });
			}
			if (syncedDraft) {
				// As the composer syncs the folder of its draft when the draft's configuration resolves
				restored.setSelectedWorkspace(syncedDraft, { fireEvent: false, providerId: 'local-agent-host', persist: false, preferDevContainer: false, origin: WorkspaceSelectionOrigin.SessionSync, sessionWorkspaceUri: syncedWorkspace, sessionFolders: [syncedDraft] });
			}
			if (clear) {
				restored.clearSelection();
				announced.length = 0;
			}
			catalog.set(later, undefined);
			if (last) {
				catalog.set(last, undefined);
			}
			return { before, after: selection(restored), announced };
		};
		const appOnly = () => ({ folder: '/agent-host/app', workspace: undefined, config: undefined });
		const inHost = (config = ['/agent-host/app', '/agent-host/lib']) => ({ folder: '/agent-host/app', workspace: 'Host', config });
		// The selection follows its workspace into its new first folder, and still to that folder alone once its file is missing.
		// The recent workspaces remember the selection there, so the workspace is selected in its first folder again for the others.
		const reorderedThenMissing = restoreThen([host], [reorderedHost], undefined, undefined, undefined, undefined, [{ ...reorderedHost, missing: true }]);
		picker.setSelectedWorkspace(URI.file('/agent-host/app'), { providerId: 'local-agent-host', sessionWorkspaceUri: host.uri });
		assert.deepStrictEqual({
			known: selection(setupPicker(true, undefined, undefined, [host], storage).picker),
			missing: selection(setupPicker(true, undefined, undefined, [missingHost], storage).picker),
			knownLater: restoreThen([], [host]),
			missingLater: restoreThen([host], [missingHost]),
			editedLater: restoreThen([host], [editedHost]),
			pickedBeforeKnown: restoreThen([], [host], URI.file('/agent-host/other')),
			draftSyncedBeforeKnown: restoreThen([], [host], undefined, URI.file('/agent-host/app')),
			otherDraftSyncedBeforeKnown: restoreThen([], [host], undefined, URI.file('/agent-host/other')),
			// A draft created in the workspace as it was stored, before its file is read again
			draftInStoredWorkspaceSyncedBeforeEdited: restoreThen([host], [editedHost], undefined, URI.file('/agent-host/app'), host.uri),
			draftInStoredWorkspaceSyncedBeforeMissing: restoreThen([host], [missingHost], undefined, URI.file('/agent-host/app'), host.uri),
			reorderedThenMissing,
			// Last: clearing the selection forgets it for the pickers created after
			clearedThenEdited: restoreThen([host], [editedHost], undefined, undefined, undefined, true),
		}, {
			known: inHost(),
			missing: appOnly(),
			knownLater: { before: appOnly(), after: inHost(), announced: ['follows /ws/host.code-workspace'] },
			missingLater: { before: inHost(), after: appOnly(), announced: ['follows /ws/host.code-workspace'] },
			editedLater: { before: inHost(), after: inHost(['/agent-host/app', '/agent-host/docs']), announced: ['follows /ws/host.code-workspace'] },
			draftSyncedBeforeKnown: { before: appOnly(), after: inHost(), announced: ['follows /ws/host.code-workspace'] },
			otherDraftSyncedBeforeKnown: { before: appOnly(), after: { folder: '/agent-host/other', workspace: undefined, config: undefined }, announced: [] },
			draftInStoredWorkspaceSyncedBeforeEdited: { before: inHost(), after: inHost(['/agent-host/app', '/agent-host/docs']), announced: ['follows /ws/host.code-workspace'] },
			draftInStoredWorkspaceSyncedBeforeMissing: { before: inHost(), after: appOnly(), announced: ['follows /ws/host.code-workspace'] },
			reorderedThenMissing: { before: inHost(), after: { folder: '/agent-host/lib', workspace: undefined, config: undefined }, announced: ['follows /ws/host.code-workspace', 'follows /ws/host.code-workspace'] },
			clearedThenEdited: { before: inHost(), after: { folder: undefined, workspace: undefined, config: undefined }, announced: [] },
			pickedBeforeKnown: { before: appOnly(), after: { folder: '/agent-host/other', workspace: undefined, config: undefined }, announced: [] },
		});
	});

	test('a restart selects a restored workspace only while it is known, so the composer can always send in its folder', async () => {
		const host: IRecentSessionWorkspace = { uri: URI.file('/ws/host.code-workspace'), name: 'Host', folders: [URI.file('/agent-host/app'), URI.file('/agent-host/lib')], owned: false };
		const storage = store.add(new TestStorageService());
		const { picker, workspaceRows } = setupPicker(true, undefined, undefined, [host], storage);
		await picker.dispatchItem(workspaceRows()[0].item!);
		// As VS Code's recent workspace files load after startup, or a deleted one never does
		const catalog = observableValue<readonly IRecentSessionWorkspace[]>('catalog', []);
		const restored = setupPicker(true, undefined, undefined, catalog, storage).picker;
		const loading = { folder: restored.selectedFolderUri?.path, unavailable: restored.isSelectedWorkspaceUnavailable };
		await restored.whenWorkspaceRestored(CancellationToken.None);
		catalog.set([host], undefined);
		const afterHistory = { workspace: restored.selectedSessionWorkspace?.name, unavailable: restored.isSelectedWorkspaceUnavailable };

		// Known when restored, then deleted: VS Code's history no longer lists it
		const listed = observableValue<readonly IRecentSessionWorkspace[]>('listed', [host]);
		// As VS Code's history caps and filters what it lists, a listed workspace can go and come back
		const deleted = setupPicker(true, undefined, undefined, listed, storage).picker;
		await deleted.whenWorkspaceRestored(CancellationToken.None);
		const followed: string[] = [];
		store.add(deleted.onDidChangeSelectedWorkspaceFolders(workspace => followed.push(workspace.path)));
		const known = deleted.selectedSessionWorkspace?.name;
		listed.set([], undefined);
		const afterDelete = { folder: deleted.selectedFolderUri?.path, workspace: deleted.selectedSessionWorkspace?.name, unavailable: deleted.isSelectedWorkspaceUnavailable };
		listed.set([host], undefined);
		assert.deepStrictEqual({
			loading, afterHistory,
			known, afterDelete, afterReturn: { workspace: deleted.selectedSessionWorkspace?.name, unavailable: deleted.isSelectedWorkspaceUnavailable }, followed,
		}, {
			loading: { folder: '/agent-host/app', unavailable: false },
			// Selected once listed, also after the history loaded
			afterHistory: { workspace: 'Host', unavailable: false },
			known: 'Host',
			// Its folder alone while not listed, and the workspace again once listed again: each time the draft is replaced keeping its choices
			afterDelete: { folder: '/agent-host/app', workspace: undefined, unavailable: false },
			afterReturn: { workspace: 'Host', unavailable: false },
			followed: ['/ws/host.code-workspace', '/ws/host.code-workspace'],
		});
	});

	test('lists workspaces of the same one folder each with its own file, and picking one creates the session in its own workspace file', async () => {
		const agents: IRecentSessionWorkspace = { uri: URI.file('/ws/agents/Agents.code-workspace'), name: 'Agents', folders: [app], owned: true, icon: 'rocket' };
		const tools: IRecentSessionWorkspace = { uri: URI.file('/ws/tools/Tools.code-workspace'), name: 'Tools', folders: [app], owned: true };
		const { picker, workspaceRows } = setupPicker(true, undefined, undefined, [agents, tools]);
		const picks = [];
		for (const row of workspaceRows()) {
			await picker.dispatchItem(row.item!);
			const config = picker.selectedWorkspaceConfig;
			picks.push({ label: row.label, sessionWorkspaceUri: row.item?.sessionWorkspaceUri?.path, folder: picker.selectedFolderUri?.path, workspace: picker.selectedSessionWorkspace?.name, config: config && { uri: config.uri.path, folders: config.folders.map(folder => folder.path) } });
		}
		assert.deepStrictEqual(picks, [
			{ label: 'Agents (Workspace)', sessionWorkspaceUri: '/ws/agents/Agents.code-workspace', folder: '/work/app', workspace: 'Agents', config: { uri: '/ws/agents/Agents.code-workspace', folders: ['/work/app'] } },
			{ label: 'Tools (Workspace)', sessionWorkspaceUri: '/ws/tools/Tools.code-workspace', folder: '/work/app', workspace: 'Tools', config: { uri: '/ws/tools/Tools.code-workspace', folders: ['/work/app'] } },
		]);
	});

	test('restricted to the default folder of an allowed workspace, such as a multi-root window\'s, selects that folder as the workspace, also once the workspace is known only later, keeping the folders the user added', () => {
		const allowedWorkspace = observableValue<URI | undefined>('allowedWorkspace', undefined);
		const { picker } = setupPicker(true, constObservable([app]), undefined, undefined, undefined, allowedWorkspace);
		const snapshot = () => {
			const config = picker.selectedWorkspaceConfig;
			return { folder: picker.selectedFolderUri?.path, workspace: picker.selectedSessionWorkspace?.name, config: config && config.folders.map(folder => folder.path), added: picker.addedSessionFolderUris.map(folder => folder.path) };
		};
		picker.setSelectedWorkspace(app, { persist: false });
		picker.addSessionFolders([docs, appLib]);
		const unknown = snapshot();
		allowedWorkspace.set(product.uri, undefined);
		const known = snapshot();
		picker.setSelectedWorkspace(app, { persist: false });
		const selectedAgain = snapshot();

		assert.deepStrictEqual({ unknown, known, selectedAgain }, {
			unknown: { folder: '/work/app', workspace: undefined, config: undefined, added: ['/work/docs', '/work/app-lib'] },
			// The folders added besides those of the workspace stay
			known: { folder: '/work/app', workspace: 'Product', config: ['/work/app', '/work/app-lib', '/other/app-lib'], added: ['/work/docs'] },
			selectedAgain: { folder: '/work/app', workspace: 'Product', config: ['/work/app', '/work/app-lib', '/other/app-lib'], added: [] },
		});
	});

	test('a workspace pick that the picker refuses neither selects nor records the workspace for a later pick of its folder', async () => {
		const allowedFolders = observableValue<readonly URI[]>('allowedFolders', [docs]);
		const { picker, touched } = setupPicker(true, allowedFolders);
		await picker.dispatchItem({ folderUri: app, providerId: 'local-agent-host', sessionWorkspaceUri: product.uri });
		allowedFolders.set([app, docs], undefined);
		await picker.dispatchFolder(app, 'local-agent-host');
		assert.deepStrictEqual({ folder: picker.selectedFolderUri?.path, workspace: picker.selectedSessionWorkspace?.name, touched }, { folder: '/work/app', workspace: undefined, touched: [] });
	});

	test('a missing workspace found by typing edits on Enter, and Tab then Enter on its Edit Workspace action edits it', async () => {
		const { picker, commands } = setupPicker();
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.set(IKeybindingService, new MockKeybindingService());
		instantiationService.set(IHoverService, NullHoverService);
		instantiationService.set(IOpenerService, NullOpenerService);
		// As the picker's delegate: a selected row is dispatched
		const items = picker.getItems();
		// The picker's own list, which filters its rows itself here rather than through the action widget service
		const widget = store.add(instantiationService.createInstance(ActionListWidget<IWorkspacePickerItem>, 'workspacePicker', false, items, { onHide: () => { }, onSelect: item => { void picker.dispatchItem(item); } }, undefined, { ...picker.getListOptions(items), onDidChangeFilter: undefined }));
		const pressEnter = (target: Element | null) => {
			for (const type of ['keydown', 'keyup']) {
				target?.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
			}
		};
		const editCommands = () => commands.map(([id, uri]) => `${id} ${(uri as URI).path}`);
		const wrapper = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		wrapper.classList.add('action-widget');
		// As the action widget mounts the list's search above it
		wrapper.append(widget.filterContainer!, widget.domNode);
		store.add({ dispose: () => wrapper.remove() });
		widget.layout(400, 400);
		// As the user opens the picker, which focuses its search, types the workspace's name and presses Enter
		widget.focus();
		const search = wrapper.querySelector<HTMLInputElement>('input.action-list-filter-input')!;
		search.focus();
		search.value = 'Gone';
		search.dispatchEvent(new InputEvent('input', { bubbles: true }));
		const focused = widget.getFocusedElement()?.label;
		// What the action widget's Enter keybinding runs (`acceptSelectedCodeAction`), which keybinding dispatch drives
		widget.acceptSelected();
		await timeout(0);
		const onRow = { selected: picker.selectedSessionWorkspace?.name, commands: editCommands() };
		// What its Down keybinding runs, moving from the search into the list, then Tab into the row's actions
		widget.focusNext();
		mainWindow.document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
		const action = mainWindow.document.activeElement;
		const actionLabel = action?.getAttribute('aria-label');
		pressEnter(action);
		await timeout(0);
		assert.deepStrictEqual({ focused, onRow, actionLabel, onAction: editCommands() }, {
			focused: 'Gone (Workspace)',
			onRow: { selected: undefined, commands: ['sessions.workspaces.edit /ws/gone.code-workspace'] },
			actionLabel: 'Edit Workspace',
			onAction: ['sessions.workspaces.edit /ws/gone.code-workspace', 'sessions.workspaces.edit /ws/gone.code-workspace'],
		});
	});

	test('selecting the folder of a session keeps or restores its workspace, without touching it', async () => {
		const { picker, touched, workspaceRows } = setupPicker();
		const state = () => ({ folder: picker.selectedFolderUri?.path, workspace: picker.selectedSessionWorkspace?.name });
		await picker.dispatchItem(workspaceRows()[0].item!);
		touched.length = 0;
		picker.setSelectedWorkspace(app, { fireEvent: false, origin: WorkspaceSelectionOrigin.SessionSync, sessionWorkspaceUri: product.uri });
		const synced = state();
		// A draft syncs its folder before it has the workspace it was requested in
		picker.setSelectedWorkspace(app, { fireEvent: false, origin: WorkspaceSelectionOrigin.SessionSync });
		const syncedEarly = state();
		picker.setSelectedWorkspace(app, { fireEvent: false, origin: WorkspaceSelectionOrigin.RestoredDraft });
		const restoredWithout = state();
		picker.setSelectedWorkspace(app, { fireEvent: false, origin: WorkspaceSelectionOrigin.RestoredDraft, sessionWorkspaceUri: formerProductUri });
		assert.deepStrictEqual({ synced, syncedEarly, restoredWithout, restoredRenamed: state(), touched }, {
			synced: { folder: '/work/app', workspace: 'Product' },
			syncedEarly: { folder: '/work/app', workspace: 'Product' },
			restoredWithout: { folder: '/work/app', workspace: undefined },
			restoredRenamed: { folder: '/work/app', workspace: 'Product' },
			touched: [],
		});
	});

	test('opens, edits and removes a workspace through the workspace commands', async () => {
		const { commands, workspaceRows } = setupPicker();
		const [openInEditor, edit, remove] = workspaceRows()[0].toolbarActions!;
		await openInEditor.run();
		await edit.run();
		await remove.run();
		assert.deepStrictEqual({
			removeAction: { id: remove.id, class: remove.class },
			commands: commands.map(([id, uri]) => [id, (uri as URI).path]),
		}, {
			removeAction: { id: 'workspacePicker.sessionWorkspace.remove', class: ThemeIcon.asClassName(Codicon.closeSmall) },
			commands: [
				['sessions.workspaces.openInEditor', '/ws/product.code-workspace'],
				['sessions.workspaces.edit', '/ws/product.code-workspace'],
				['sessions.workspaces.remove', '/ws/product.code-workspace'],
			],
		});
	});

	test('offers Open Workspace from File... right under Open Folder..., only while workspaces are on', () => {
		const labels = (enabled: boolean) => setupPicker(enabled).picker.getItems().map(item => item.kind === ActionListItemKind.Separator ? '---' : item.label);
		assert.deepStrictEqual({ on: labels(true), off: labels(false) }, {
			on: ['Product (Workspace)', 'Gone (Workspace)', '---', 'Open Folder...', 'Open Workspace from File...'],
			off: ['Open Folder...'],
		});
	});

	suite('Open Workspace from File...', () => {
		const platform: IRecentSessionWorkspace = { uri: URI.file('/ws/platform.code-workspace'), name: 'Platform', folders: [docs, app], owned: false };

		async function openWorkspaceFile(picked: URI | undefined, open: (file: URI) => IRecentSessionWorkspace) {
			const catalog = observableValue<readonly IRecentSessionWorkspace[]>('catalog', [product]);
			const dialogs: IOpenDialogOptions[] = [];
			const opened: string[] = [];
			const actions: object[] = [];
			const notificationService = new RecordingNotificationService();
			const providersService = store.add(new MockSessionsProvidersService());
			providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
			const picker = createTestPicker(store, providersService, undefined, notificationService, DispatchingWorkspacePicker, { showOpenDialog: async dialog => { dialogs.push(dialog); return picked && [picked]; } }, undefined, undefined, {
				restoreFromSessions: false,
				configuration: { [SESSIONS_WORKSPACES_ENABLED_SETTING]: true },
				telemetryService: new class extends mock<ITelemetryService>() {
					override publicLog2(name: string, data?: object): void {
						if (name === 'agents/sessionWorkspaceAction') {
							const { outcome, source, folderCount } = data as Record<string, unknown>;
							actions.push({ outcome, source, folderCount });
						}
					}
				}(),
				sessionWorkspacesService: {
					workspaces: catalog,
					getWorkspace: uri => catalog.get().find(workspace => extUri.isEqual(workspace.uri, uri)),
					touchWorkspace: () => { },
					openWorkspace: async file => {
						opened.push(file.path);
						const workspace = open(file);
						catalog.set([workspace, ...catalog.get()], undefined);
						return workspace;
					},
				},
			});
			assert.ok(picker instanceof DispatchingWorkspacePicker);
			const item = picker.getItems().find(entry => entry.label === 'Open Workspace from File...')?.item;
			assert.ok(item);
			const selected = await picker.dispatchItem(item);
			const dialog = dialogs[0];
			return {
				selected,
				dialog: dialog && { files: dialog.canSelectFiles, folders: dialog.canSelectFolders, many: dialog.canSelectMany, extensions: dialog.filters?.flatMap(filter => filter.extensions), fileSystems: dialog.availableFileSystems },
				opened,
				folder: picker.selectedFolderUri?.path,
				workspace: picker.selectedSessionWorkspace?.name,
				config: picker.selectedWorkspaceConfig?.folders.map(folder => folder.path),
				errors: notificationService.errors.map(error => String(error)),
				actions,
			};
		}

		test('adds the picked workspace file and selects it in its default folder, as picking its row does', async () => {
			assert.deepStrictEqual(await openWorkspaceFile(platform.uri, () => platform), {
				selected: true,
				dialog: { files: true, folders: false, many: false, extensions: ['code-workspace'], fileSystems: ['file'] },
				opened: ['/ws/platform.code-workspace'],
				folder: '/work/docs',
				workspace: 'Platform',
				config: ['/work/docs', '/work/app'],
				errors: [],
				actions: [{ outcome: 'done', source: 'picker', folderCount: 2 }],
			});
		});

		test('selects nothing when the user cancels or the file cannot be opened, and says why it could not', async () => {
			const nothing = { selected: false, folder: undefined, workspace: undefined, config: undefined };
			const pick = ({ selected, folder, workspace, config, opened, errors, actions }: Awaited<ReturnType<typeof openWorkspaceFile>>) => ({ selected, folder, workspace, config, opened, errors, actions });
			assert.deepStrictEqual({
				cancelled: pick(await openWorkspaceFile(undefined, () => platform)),
				failed: pick(await openWorkspaceFile(platform.uri, () => { throw new Error('The workspace file has no folders.'); })),
			}, {
				cancelled: { ...nothing, opened: [], errors: [], actions: [{ outcome: 'cancelled', source: 'picker', folderCount: 0 }] },
				failed: { ...nothing, opened: ['/ws/platform.code-workspace'], errors: ['Could not open the workspace file \'platform.code-workspace\': The workspace file has no folders.'], actions: [{ outcome: 'failed', source: 'picker', folderCount: 0 }] },
			});
		});
	});

	suite('New Workspace...', () => {
		const platform: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/Platform.code-workspace'), name: 'Platform', folders: [docs, app], owned: true };
		/** Where the window has the Workspace editor, as the command's menus require */
		const editorKeys = { [ChatContextKeys.enabled.key]: true, [SessionWorkspacesEnabledContext.key]: true, [SessionWorkspaceEditorAvailableContext.key]: true };

		/** @param created The workspace the Workspace editor creates, or `undefined` when the user cancels it. */
		function setup(created: IRecentSessionWorkspace | undefined, contextKeys: Record<string, boolean> = editorKeys) {
			const catalog = observableValue<readonly IRecentSessionWorkspace[]>('catalog', [product]);
			const commands: [string, unknown][] = [];
			const providersService = store.add(new MockSessionsProvidersService());
			providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
			const picker = createTestPicker(store, providersService, undefined, undefined, DispatchingWorkspacePicker, undefined, undefined, undefined, {
				restoreFromSessions: false,
				configuration: { [SESSIONS_WORKSPACES_ENABLED_SETTING]: true },
				contextKeys,
				commandService: {
					executeCommand: async <T>(id: string, arg: unknown) => {
						commands.push([id, arg]);
						if (created) {
							catalog.set([created, ...catalog.get()], undefined);
						}
						return created as T;
					},
				},
				sessionWorkspacesService: {
					workspaces: catalog,
					getWorkspace: uri => catalog.get().find(workspace => extUri.isEqual(workspace.uri, uri)),
					touchWorkspace: () => { },
				},
			});
			assert.ok(picker instanceof DispatchingWorkspacePicker);
			return { picker, commands };
		}

		test('is offered under Open Workspace from File..., only where the window has the Workspace editor', () => {
			const labels = (contextKeys: Record<string, boolean>) => setup(undefined, contextKeys).picker.getItems().map(item => item.kind === ActionListItemKind.Separator ? '---' : item.label);
			assert.deepStrictEqual({ editor: labels(editorKeys), noEditor: labels({ ...editorKeys, [SessionWorkspaceEditorAvailableContext.key]: false }) }, {
				editor: ['Product (Workspace)', '---', 'Open Folder...', 'Open Workspace from File...', 'New Workspace...'],
				noEditor: ['Product (Workspace)', '---', 'Open Folder...', 'Open Workspace from File...'],
			});
		});

		test('selects the workspace it creates in its default folder, as picking its row does, without a new session starting elsewhere, and nothing when the user cancels', async () => {
			const run = async (created: IRecentSessionWorkspace | undefined) => {
				const { picker, commands } = setup(created);
				const item = picker.getItems().find(entry => entry.label === 'New Workspace...')?.item;
				assert.ok(item);
				const selected = await picker.dispatchItem(item);
				return {
					selected,
					commands,
					folder: picker.selectedFolderUri?.path,
					workspace: picker.selectedSessionWorkspace?.name,
					config: picker.selectedWorkspaceConfig?.folders.map(folder => folder.path),
				};
			};
			const command: [string, unknown] = [NEW_SESSION_WORKSPACE_COMMAND_ID, { source: 'picker', openNewSession: false }];

			assert.deepStrictEqual({ created: await run(platform), cancelled: await run(undefined) }, {
				created: { selected: true, commands: [command], folder: '/work/docs', workspace: 'Platform', config: ['/work/docs', '/work/app'] },
				cancelled: { selected: false, commands: [command], folder: undefined, workspace: undefined, config: undefined },
			});
		});
	});
});

suite('WorkspacePicker - session folders', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	// Folders the mock local agent host resolves
	const app = URI.file('/agent-host/app');
	const lib = URI.file('/agent-host/lib');
	const docs = URI.file('/agent-host/docs');
	const product: IRecentSessionWorkspace = { uri: URI.file('/ws/product.code-workspace'), name: 'Product', folders: [app, docs], owned: true };

	/**
	 * @param options.registered Whether the local agent host is registered as the picker is created; else as `register` is called, as after a restart.
	 * @param options.supportUnknown Whether it is not known yet whether the session can work in more folders, as before its draft is created.
	 */
	function setupPicker(options: { supported?: boolean; supportUnknown?: boolean; picked?: URI[]; storage?: IStorageService; workspaces?: boolean; fileService?: IFileService; catalog?: IObservable<readonly IRecentSessionWorkspace[]>; registered?: boolean } = {}) {
		const providersService = store.add(new MockSessionsProvidersService());
		const register = () => providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
		if (options.registered !== false) {
			register();
		}
		const supported = observableValue<boolean | undefined>('supported', options.supportUnknown ? undefined : options.supported ?? true);
		const dialogs: IOpenDialogOptions[] = [];
		const catalog = options.catalog ?? constObservable([product]);
		const picker = createTestPicker(store, providersService, options.storage, undefined, DispatchingWorkspacePicker, { showOpenDialog: async dialog => { dialogs.push(dialog); return options.picked; } }, undefined, undefined, {
			restoreFromSessions: false,
			supportsSessionFolders: supported,
			configuration: { [SESSIONS_WORKSPACES_ENABLED_SETTING]: options.workspaces ?? true },
			sessionWorkspacesService: {
				workspaces: catalog,
				getWorkspace: uri => catalog.get().find(workspace => extUri.isEqual(workspace.uri, uri)),
				touchWorkspace: () => { },
			},
		}, options.fileService);
		assert.ok(picker instanceof DispatchingWorkspacePicker);
		const state = () => ({ folders: picker.sessionFolderUris?.map(folder => folder.path), added: picker.addedSessionFolderUris.map(folder => folder.path) });
		return { picker, supported, state, dialogs, register };
	}

	test('describes the selected workspace for its hover, and nothing before a pick or for No Workspace', async () => {
		const { picker } = setupPicker();
		const describe = () => picker.getSelectedLocationDescription();
		const nothingPicked = describe();
		await picker.dispatchItem({ folderUri: app, providerId: 'local-agent-host', sessionWorkspaceUri: product.uri });
		const workspace = describe();
		picker.selectNoWorkspace();
		assert.deepStrictEqual({ nothingPicked, workspace, noWorkspace: describe() }, {
			nothingPicked: undefined,
			workspace: 'Workspace Product: /agent-host/app, /agent-host/docs',
			noWorkspace: undefined,
		});
	});

	test('labels the folder dialog\'s button Add, with its mnemonic for the platform', async () => {
		const { picker, dialogs } = setupPicker({ picked: undefined });
		await picker.dispatchFolder(app, 'local-agent-host');
		await picker.promptForSessionFolders();
		const label = dialogs[0]?.openLabel;
		assert.strictEqual(typeof label === 'string' ? label : label?.withoutMnemonic, 'Add');
	});

	test('adds picked folders to the session of the selected folder or workspace once each, and removes and resets them', async () => {
		const { picker, state } = setupPicker({ picked: [lib, app, lib] });
		await picker.dispatchFolder(app, 'local-agent-host');
		const added = await picker.promptForSessionFolders();
		const toFolder = state();
		// The session already works in the folders picked again
		const addedAgain = await picker.promptForSessionFolders();
		picker.removeSessionFolder(lib);
		const removed = state();
		await picker.dispatchItem({ folderUri: app, providerId: 'local-agent-host', sessionWorkspaceUri: product.uri });
		picker.addSessionFolders([lib, docs]);
		const toWorkspace = state();
		picker.resetSessionFolders();
		assert.deepStrictEqual({ added, addedAgain, toFolder, removed, toWorkspace, reset: state() }, {
			added: true,
			addedAgain: false,
			toFolder: { folders: ['/agent-host/app', '/agent-host/lib'], added: ['/agent-host/lib'] },
			removed: { folders: undefined, added: [] },
			toWorkspace: { folders: ['/agent-host/app', '/agent-host/docs', '/agent-host/lib'], added: ['/agent-host/lib'] },
			reset: { folders: undefined, added: [] },
		});
	});

	test('moves its selection revision with each change of the selection: the user\'s pick, its session\'s folders, another window handing its workspace over, removing it from the recents, and none', async () => {
		const providersService = store.add(new MockSessionsProvidersService());
		providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
		const workspacesService = { getRecentlyOpened: async () => ({ workspaces: [], files: [] }), onDidChangeRecentlyOpened: Event.None, removeRecentlyOpened: async () => { } } as unknown as IWorkspacesService;
		const picker = createTestPicker(store, providersService, undefined, undefined, DispatchingWorkspacePicker, undefined, workspacesService, undefined, { restoreFromSessions: false });
		assert.ok(picker instanceof DispatchingWorkspacePicker);
		const revisions = [picker.selectionRevision];
		await picker.dispatchItem({ folderUri: app, providerId: 'local-agent-host' });
		revisions.push(picker.selectionRevision);
		picker.addSessionFolders([lib]);
		revisions.push(picker.selectionRevision);
		picker.setSelectedWorkspace(docs, { providerId: 'local-agent-host', origin: WorkspaceSelectionOrigin.WindowOpen });
		revisions.push(picker.selectionRevision);
		(picker as unknown as { _removeRecentWorkspace(folderUri: URI): void })._removeRecentWorkspace(docs);
		const removed = picker.selectedFolderUri;
		revisions.push(picker.selectionRevision);
		picker.selectNoWorkspace();
		revisions.push(picker.selectionRevision);

		assert.deepStrictEqual({ removed, distinct: new Set(revisions).size }, { removed: undefined, distinct: revisions.length });
	});

	test('never moves its selection revision to one that another picker had, so that a selection read from one new chat is never taken for another\'s', () => {
		const providersService = store.add(new MockSessionsProvidersService());
		providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
		const createPicker = () => createTestPicker(store, providersService, undefined, undefined, undefined, undefined, undefined, undefined, { restoreFromSessions: false });
		const first = createPicker();
		const revisions = [first.selectionRevision];
		first.setSelectedWorkspace(app, { providerId: 'local-agent-host' });
		revisions.push(first.selectionRevision);
		// The picker of a new chat made later in the same view, such as after the view showed a session
		const second = createPicker();
		revisions.push(second.selectionRevision);
		second.setSelectedWorkspace(app, { providerId: 'local-agent-host' });
		revisions.push(second.selectionRevision);

		assert.deepStrictEqual({ revisions: revisions.length, distinct: new Set(revisions).size }, { revisions: 4, distinct: 4 });
	});

	test('a session that syncs the selection it has already, as its configuration arrives, changes nothing and says nothing; one that syncs another Dev Container mode changes the selection', () => {
		const providersService = store.add(new MockSessionsProvidersService());
		providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
		const picker = createTestPicker(store, providersService, undefined, undefined, undefined, undefined, undefined, undefined, { restoreFromSessions: false });
		picker.setSelectedWorkspace(app, { providerId: 'local-agent-host', origin: WorkspaceSelectionOrigin.CheckedWorkspace });
		let changes = 0;
		store.add(picker.onDidChangeSelection(() => changes++));
		const sync = (preferDevContainer: boolean) => {
			const before = { revision: picker.selectionRevision, id: picker.selectionId };
			changes = 0;
			picker.setSelectedWorkspace(app, { fireEvent: false, providerId: 'local-agent-host', persist: false, preferDevContainer, origin: WorkspaceSelectionOrigin.SessionSync });
			return { revisionMoved: picker.selectionRevision !== before.revision, idMoved: picker.selectionId !== before.id, changes, origin: picker.selectionSnapshot.origin };
		};

		assert.deepStrictEqual({ same: sync(false), devContainer: sync(true) }, {
			same: { revisionMoved: false, idMoved: false, changes: 0, origin: WorkspaceSelectionOrigin.CheckedWorkspace },
			devContainer: { revisionMoved: true, idMoved: true, changes: 1, origin: WorkspaceSelectionOrigin.CheckedWorkspace },
		});
	});

	test('says when the selected workspace\'s folders change, as its file is edited, and not for other workspaces or the same folders', async () => {
		const providersService = store.add(new MockSessionsProvidersService());
		providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
		const other: IRecentSessionWorkspace = { uri: URI.file('/ws/other.code-workspace'), name: 'Other', folders: [docs], owned: true };
		const workspaces = observableValue<readonly IRecentSessionWorkspace[]>('workspaces', [product, other]);
		let userSelections = 0;
		const picker = createTestPicker(store, providersService, undefined, undefined, DispatchingWorkspacePicker, undefined, undefined, undefined, {
			restoreFromSessions: false,
			onUserSelection: () => userSelections++,
			configuration: { [SESSIONS_WORKSPACES_ENABLED_SETTING]: true },
			sessionWorkspacesService: {
				workspaces,
				getWorkspace: uri => workspaces.get().find(workspace => extUri.isEqual(workspace.uri, uri)),
				touchWorkspace: () => { },
			},
		});
		assert.ok(picker instanceof DispatchingWorkspacePicker);
		const changed: string[] = [];
		store.add(picker.onDidChangeSelectedWorkspaceFolders(workspace => changed.push(`${workspace.path} in ${picker.selectedFolderUri?.path}`)));
		await picker.dispatchItem({ folderUri: app, providerId: 'local-agent-host', sessionWorkspaceUri: product.uri });
		const userSelectionsBeforeEdits = userSelections;
		const generationBeforeEdits = picker.selectionId;
		const edit = (workspace: IRecentSessionWorkspace, folders: URI[]) => workspaces.set(workspaces.get().map(candidate => candidate === workspace || extUri.isEqual(candidate.uri, workspace.uri) ? { ...candidate, folders } : candidate), undefined);
		// Another workspace, and the selected one with the same folders
		edit(other, [docs, lib]);
		edit(product, [app, docs]);
		const unchanged = [...changed];
		// A folder removed from the selected workspace, then one added
		edit(product, [app]);
		edit(product, [app, lib]);
		const added = picker.selectedWorkspaceConfig?.folders.map(folder => folder.path);
		// Its first folder removed, then replaced: the workspace stays selected, in the folder it starts with now
		edit(product, [lib, docs]);
		const firstRemoved = picker.selectedWorkspaceConfig?.folders.map(folder => folder.path);
		edit(product, [app, docs]);
		const replaced = picker.selectedWorkspaceConfig?.folders.map(folder => folder.path);
		const availableBefore = !picker.isSelectedWorkspaceUnavailable;
		// Its file can no longer be read: it keeps its last known folders, but is no workspace to create a session in
		const generationAfterEdits = picker.selectionId;
		workspaces.set(workspaces.get().map(candidate => extUri.isEqual(candidate.uri, product.uri) ? { ...candidate, missing: true } : candidate), undefined);
		const missingUnavailable = picker.isSelectedWorkspaceUnavailable;
		workspaces.set(workspaces.get().map(candidate => extUri.isEqual(candidate.uri, product.uri) ? { ...candidate, missing: undefined } : candidate), undefined);
		// All its folders removed: it can no longer be the selection's, which says so
		edit(product, []);
		// Following the workspace's file is not the user's choice
		assert.deepStrictEqual({ userSelectionsByEdits: userSelections - userSelectionsBeforeEdits, sameSelection: generationAfterEdits === generationBeforeEdits, missingUnavailable, unchanged, changed, added, firstRemoved, replaced, availableBefore, unavailable: picker.isSelectedWorkspaceUnavailable, folders: picker.selectedWorkspaceConfig?.folders.map(folder => folder.path) }, {
			userSelectionsByEdits: 0,
			sameSelection: true,
			missingUnavailable: true,
			unchanged: [],
			changed: [
				'/ws/product.code-workspace in /agent-host/app',
				'/ws/product.code-workspace in /agent-host/app',
				'/ws/product.code-workspace in /agent-host/lib',
				'/ws/product.code-workspace in /agent-host/app',
				'/ws/product.code-workspace in /agent-host/app',
			],
			added: ['/agent-host/app', '/agent-host/lib'],
			firstRemoved: ['/agent-host/lib', '/agent-host/docs'],
			replaced: ['/agent-host/app', '/agent-host/docs'],
			availableBefore: true,
			unavailable: true,
			folders: undefined,
		});
	});

	test('the selected workspace that is no longer listed, as while its file is read again or with fewer than two folders, is unavailable, and says when it is listed again with other folders', async () => {
		const providersService = store.add(new MockSessionsProvidersService());
		providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
		const workspaces = observableValue<readonly IRecentSessionWorkspace[]>('workspaces', [product]);
		const picker = createTestPicker(store, providersService, undefined, undefined, DispatchingWorkspacePicker, undefined, undefined, undefined, {
			restoreFromSessions: false,
			configuration: { [SESSIONS_WORKSPACES_ENABLED_SETTING]: true },
			sessionWorkspacesService: {
				workspaces,
				getWorkspace: uri => workspaces.get().find(workspace => extUri.isEqual(workspace.uri, uri)),
				touchWorkspace: () => { },
			},
		});
		assert.ok(picker instanceof DispatchingWorkspacePicker);
		const changed: string[] = [];
		store.add(picker.onDidChangeSelectedWorkspaceFolders(workspace => changed.push(`${workspace.path} in ${picker.selectedFolderUri?.path}`)));
		await picker.dispatchItem({ folderUri: app, providerId: 'local-agent-host', sessionWorkspaceUri: product.uri });
		const states: { unavailable: boolean; changed: number }[] = [];
		const listed = (folders?: URI[]) => {
			workspaces.set(folders ? [{ ...product, folders }] : [], undefined);
			states.push({ unavailable: picker.isSelectedWorkspaceUnavailable, changed: changed.length });
		};
		// Not listed, then listed again with the same folders
		listed();
		listed([app, docs]);
		// Not listed, as an edit left it with one folder, then listed again starting with another folder
		listed();
		listed([lib, docs]);
		assert.deepStrictEqual({ states, changed }, {
			states: [
				{ unavailable: true, changed: 0 },
				{ unavailable: false, changed: 0 },
				{ unavailable: true, changed: 0 },
				{ unavailable: false, changed: 1 },
			],
			changed: ['/ws/product.code-workspace in /agent-host/lib'],
		});
	});

	test('watches the file of the selected workspace, however far back in the history it is, until another selection', async () => {
		const providersService = store.add(new MockSessionsProvidersService());
		providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
		const other: IRecentSessionWorkspace = { uri: URI.file('/ws/other.code-workspace'), name: 'Other', folders: [docs, lib], owned: false };
		const workspaces = observableValue<readonly IRecentSessionWorkspace[]>('workspaces', [product, other]);
		const storage = store.add(new TestStorageService());
		const workspacesService = upcastPartial<IWorkspacesService>({ getRecentlyOpened: async () => ({ workspaces: [], files: [] }), onDidChangeRecentlyOpened: Event.None });
		const recents = await createResolvedRecentWorkspacesService(store, storage, providersService, workspacesService);
		const watched: string[] = [];
		recents.watchWorkspaceFile = uri => {
			watched.push(`watch ${uri.path}`);
			return toDisposable(() => watched.push(`release ${uri.path}`));
		};
		const picker = createTestPicker(store, providersService, storage, undefined, DispatchingWorkspacePicker, undefined, workspacesService, recents, {
			restoreFromSessions: false,
			configuration: { [SESSIONS_WORKSPACES_ENABLED_SETTING]: true },
			sessionWorkspacesService: {
				workspaces,
				getWorkspace: uri => workspaces.get().find(workspace => extUri.isEqual(workspace.uri, uri)),
				touchWorkspace: () => { },
			},
		});
		assert.ok(picker instanceof DispatchingWorkspacePicker);
		await picker.dispatchItem({ folderUri: app, providerId: 'local-agent-host', sessionWorkspaceUri: product.uri });
		await picker.dispatchItem({ folderUri: app, providerId: 'local-agent-host', sessionWorkspaceUri: product.uri });
		await picker.dispatchItem({ folderUri: docs, providerId: 'local-agent-host', sessionWorkspaceUri: other.uri });
		// Its file is edited to start with another folder, which the selection follows in the same workspace
		workspaces.set([product, { ...other, folders: [lib, docs] }], undefined);
		const followed = picker.selectedFolderUri?.path;
		await picker.dispatchFolder(lib, 'local-agent-host');
		await picker.dispatchItem({ folderUri: app, providerId: 'local-agent-host', sessionWorkspaceUri: product.uri });
		picker.dispose();
		assert.deepStrictEqual({ followed, watched }, {
			followed: '/agent-host/lib',
			watched: [
				// The next one is watched before the former one is released, so that no edit falls in between
				'watch /ws/product.code-workspace', 'watch /ws/other.code-workspace', 'release /ws/product.code-workspace',
				'release /ws/other.code-workspace',
				// Released as the picker is disposed with its composer
				'watch /ws/product.code-workspace', 'release /ws/product.code-workspace',
			],
		});
	});

	test('follows the selected workspace into its new file as it is renamed, and then as its folders and its default folder change', async () => {
		const providersService = store.add(new MockSessionsProvidersService());
		providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
		const workspaces = observableValue<readonly IRecentSessionWorkspace[]>('workspaces', [product]);
		const storage = store.add(new TestStorageService());
		const workspacesService = upcastPartial<IWorkspacesService>({ getRecentlyOpened: async () => ({ workspaces: [], files: [] }), onDidChangeRecentlyOpened: Event.None });
		const recents = await createResolvedRecentWorkspacesService(store, storage, providersService, workspacesService);
		const watched: string[] = [];
		recents.watchWorkspaceFile = uri => {
			watched.push(`watch ${uri.path}`);
			return toDisposable(() => watched.push(`release ${uri.path}`));
		};
		const picker = createTestPicker(store, providersService, storage, undefined, DispatchingWorkspacePicker, undefined, workspacesService, recents, {
			restoreFromSessions: false,
			configuration: { [SESSIONS_WORKSPACES_ENABLED_SETTING]: true },
			sessionWorkspacesService: {
				workspaces,
				// As the service resolves a renamed workspace by its former file too
				getWorkspace: uri => workspaces.get().find(workspace => extUri.isEqual(workspace.uri, uri) || workspace.previousUris?.some(previous => extUri.isEqual(previous, uri))),
				touchWorkspace: () => { },
			},
		});
		assert.ok(picker instanceof DispatchingWorkspacePicker);
		await picker.dispatchItem({ folderUri: app, providerId: 'local-agent-host', sessionWorkspaceUri: product.uri });
		const selectionId = picker.selectionId;
		const changed: string[] = [];
		store.add(picker.onDidChangeSelectedWorkspaceFolders(workspace => changed.push(`${workspace.path} in ${picker.selectedFolderUri?.path}`)));
		const state = () => {
			const config = picker.selectedWorkspaceConfig;
			return {
				changed: changed.splice(0),
				config: config && { uri: config.uri.path, folders: config.folders.map(folder => folder.path) },
				unavailable: picker.isSelectedWorkspaceUnavailable,
				// What a restart restores
				checked: recents.getRecentWorkspaces(false).find(recent => recent.checked)?.sessionWorkspaceUri?.path,
			};
		};
		// Renamed, which moves its file, with the same folders
		const renamed: IRecentSessionWorkspace = { ...product, uri: URI.file('/ws/renamed.code-workspace'), name: 'Renamed', previousUris: [product.uri] };
		workspaces.set([renamed], undefined);
		const afterRename = state();
		workspaces.set([{ ...renamed, folders: [app, docs, lib] }], undefined);
		const afterFolderAdded = state();
		workspaces.set([{ ...renamed, folders: [lib, app, docs] }], undefined);
		const afterDefaultFolderChanged = state();
		const sameSelection = picker.selectionId === selectionId;
		picker.dispose();
		assert.deepStrictEqual({ afterRename, afterFolderAdded, afterDefaultFolderChanged, sameSelection, watched }, {
			afterRename: { changed: ['/ws/renamed.code-workspace in /agent-host/app'], config: { uri: '/ws/renamed.code-workspace', folders: ['/agent-host/app', '/agent-host/docs'] }, unavailable: false, checked: '/ws/renamed.code-workspace' },
			afterFolderAdded: { changed: ['/ws/renamed.code-workspace in /agent-host/app'], config: { uri: '/ws/renamed.code-workspace', folders: ['/agent-host/app', '/agent-host/docs', '/agent-host/lib'] }, unavailable: false, checked: '/ws/renamed.code-workspace' },
			// The composer can still send, in the folder the workspace starts with now
			afterDefaultFolderChanged: { changed: ['/ws/renamed.code-workspace in /agent-host/lib'], config: { uri: '/ws/renamed.code-workspace', folders: ['/agent-host/lib', '/agent-host/app', '/agent-host/docs'] }, unavailable: false, checked: '/ws/renamed.code-workspace' },
			sameSelection: true,
			watched: ['watch /ws/product.code-workspace', 'watch /ws/renamed.code-workspace', 'release /ws/product.code-workspace', 'release /ws/renamed.code-workspace'],
		});
	});

	test('picking a workspace, renaming it or adding folders to its session keeps its default folder\'s recent entry where it was, as no pick of that folder', async () => {
		const providersService = store.add(new MockSessionsProvidersService());
		providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
		const workspaces = observableValue<readonly IRecentSessionWorkspace[]>('workspaces', [product]);
		const storage = store.add(new TestStorageService());
		const workspacesService = upcastPartial<IWorkspacesService>({ getRecentlyOpened: async () => ({ workspaces: [], files: [] }), onDidChangeRecentlyOpened: Event.None });
		const recents = await createResolvedRecentWorkspacesService(store, storage, providersService, workspacesService);
		const picker = createTestPicker(store, providersService, storage, undefined, DispatchingWorkspacePicker, undefined, workspacesService, recents, {
			restoreFromSessions: false,
			supportsSessionFolders: constObservable(true),
			configuration: { [SESSIONS_WORKSPACES_ENABLED_SETTING]: true },
			sessionWorkspacesService: {
				workspaces,
				getWorkspace: uri => workspaces.get().find(workspace => extUri.isEqual(workspace.uri, uri) || workspace.previousUris?.some(previous => extUri.isEqual(previous, uri))),
				touchWorkspace: () => { },
			},
		});
		assert.ok(picker instanceof DispatchingWorkspacePicker);
		// The workspace's default folder was picked before another folder
		await picker.dispatchFolder(app, 'local-agent-host');
		await picker.dispatchFolder(lib, 'local-agent-host');
		storage.store('sessions.recentlyPickedWorkspacesLastUsed', JSON.stringify({ [extUri.getComparisonKey(lib)]: 2000, [extUri.getComparisonKey(app)]: 1000 }), StorageScope.PROFILE, StorageTarget.MACHINE);
		const state = () => {
			const listed = recents.getRecentWorkspaces(false);
			return { order: listed.map(recent => [recent.workspace.uri.path, recent.lastUsed]), checked: listed.find(recent => recent.checked)?.sessionWorkspaceUri?.path };
		};

		await picker.dispatchItem({ folderUri: app, providerId: 'local-agent-host', sessionWorkspaceUri: product.uri });
		const afterPick = state();
		workspaces.set([{ ...product, uri: URI.file('/ws/renamed.code-workspace'), name: 'Renamed', previousUris: [product.uri] }], undefined);
		const afterRename = state();
		picker.addSessionFolders([docs]);
		const afterFoldersAdded = state();

		const lists = (checked: string) => ({ order: [['/agent-host/lib', 2000], ['/agent-host/app', 1000]], checked });
		assert.deepStrictEqual({ afterPick, afterRename, afterFoldersAdded }, {
			afterPick: lists('/ws/product.code-workspace'),
			afterRename: lists('/ws/renamed.code-workspace'),
			afterFoldersAdded: lists('/ws/renamed.code-workspace'),
		});
	});

	test('adds only folders on this computer, also when the window is connected to a remote', async () => {
		const { picker, state, dialogs } = setupPicker({ picked: [lib, URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+box', path: '/remote/lib' })] });
		await picker.dispatchFolder(app, 'local-agent-host');
		await picker.promptForSessionFolders();
		assert.deepStrictEqual({ fileSystems: dialogs.map(dialog => dialog.availableFileSystems), added: state().added }, {
			fileSystems: [[Schemas.file]],
			added: ['/agent-host/lib'],
		});
	});

	test('clearing the selection, or removing it from the recent workspaces, also removes the folders the user added and their pills', async () => {
		const goneAfterAdding = async (clear: (picker: DispatchingWorkspacePicker) => void) => {
			const providersService = store.add(new MockSessionsProvidersService());
			providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
			const workspacesService = upcastPartial<IWorkspacesService>({ getRecentlyOpened: async () => ({ workspaces: [], files: [] }), onDidChangeRecentlyOpened: Event.None, removeRecentlyOpened: async () => { } });
			const picker = createTestPicker(store, providersService, undefined, undefined, DispatchingWorkspacePicker, undefined, workspacesService, undefined, { restoreFromSessions: false, supportsSessionFolders: constObservable(true) });
			assert.ok(picker instanceof DispatchingWorkspacePicker);
			const state = () => ({ folders: picker.sessionFolderUris?.map(folder => folder.path), added: picker.addedSessionFolderUris.map(folder => folder.path) });
			let attachments: IChatRequestVariableEntry[] = [];
			store.add(new SessionFolderPills(picker, {
				onDidChangeAttachments: Event.None,
				onDidRemoveAttachments: Event.None,
				get attachments() { return attachments; },
				removeAttachment: (id: string) => { attachments = attachments.filter(attachment => attachment.id !== id); },
				addAttachments: (...entries: IChatRequestVariableEntry[]) => { attachments = [...attachments, ...entries]; },
			}, extUri, () => { }));
			await picker.dispatchFolder(app, 'local-agent-host');
			picker.addSessionFolders([lib]);
			const pillsBefore = attachments.map(attachment => attachment.name);
			clear(picker);
			return { pillsBefore, pills: attachments.map(attachment => attachment.name), folder: picker.selectedFolderUri?.path, ...state() };
		};
		const gone = { pillsBefore: ['lib'], pills: [], folder: undefined, folders: undefined, added: [] };
		assert.deepStrictEqual({
			cleared: await goneAfterAdding(picker => picker.clearSelection()),
			// As the remove button of its row in the picker
			removedFromRecents: await goneAfterAdding(picker => (picker as unknown as { _removeRecentWorkspace(folderUri: URI): void })._removeRecentWorkspace(app)),
		}, { cleared: gone, removedFromRecents: gone });
	});

	test('removing the only recent workspace, restored after a restart with folders the user added, also removes their pills', async () => {
		const storage = store.add(new TestStorageService());
		const workspacesService = upcastPartial<IWorkspacesService>({ getRecentlyOpened: async () => ({ workspaces: [], files: [] }), onDidChangeRecentlyOpened: Event.None, removeRecentlyOpened: async () => { } });
		const createPicker = () => {
			const providersService = store.add(new MockSessionsProvidersService());
			providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
			const picker = createTestPicker(store, providersService, storage, undefined, DispatchingWorkspacePicker, undefined, workspacesService, undefined, { restoreFromSessions: false, supportsSessionFolders: constObservable(true) });
			assert.ok(picker instanceof DispatchingWorkspacePicker);
			return picker;
		};
		const picker = createPicker();
		await picker.dispatchFolder(app, 'local-agent-host');
		picker.addSessionFolders([lib]);
		// After a restart: the picker restores the selection, which nobody picked, and the composer shows its pills
		const restarted = createPicker();
		let attachments: IChatRequestVariableEntry[] = [];
		store.add(new SessionFolderPills(restarted, {
			onDidChangeAttachments: Event.None,
			onDidRemoveAttachments: Event.None,
			get attachments() { return attachments; },
			removeAttachment: (id: string) => { attachments = attachments.filter(attachment => attachment.id !== id); },
			addAttachments: (...entries: IChatRequestVariableEntry[]) => { attachments = [...attachments, ...entries]; },
		}, extUri, () => { }));
		const restored = { folder: restarted.selectedFolderUri?.path, pills: attachments.map(attachment => attachment.name) };
		(restarted as unknown as { _removeRecentWorkspace(folderUri: URI): void })._removeRecentWorkspace(app);
		assert.deepStrictEqual({ restored, folder: restarted.selectedFolderUri?.path, added: restarted.addedSessionFolderUris.map(folder => folder.path), pills: attachments.map(attachment => attachment.name) }, {
			restored: { folder: '/agent-host/app', pills: ['lib'] },
			folder: undefined,
			added: [],
			pills: [],
		});
	});

	test('a restored recent workspace found missing is forgotten without counting as the user\'s choice, so a recent workspace added later is still restored', async () => {
		const storage = store.add(new TestStorageService());
		const workspacesService = upcastPartial<IWorkspacesService>({ getRecentlyOpened: async () => ({ workspaces: [], files: [] }), onDidChangeRecentlyOpened: Event.None, removeRecentlyOpened: async () => { } });
		const createPicker = async (fileService?: IFileService) => {
			const providersService = store.add(new MockSessionsProvidersService());
			providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
			const recents = await createResolvedRecentWorkspacesService(store, storage, providersService, workspacesService);
			const picker = createTestPicker(store, providersService, storage, undefined, DispatchingWorkspacePicker, undefined, workspacesService, recents, { restoreFromSessions: false, supportsSessionFolders: constObservable(true) }, fileService);
			assert.ok(picker instanceof DispatchingWorkspacePicker);
			return { picker, recents };
		};
		const { picker } = await createPicker();
		await picker.dispatchFolder(app, 'local-agent-host');
		picker.addSessionFolders([lib]);
		// After a restart, the restored folder, the only recent one, is gone
		const { picker: restarted, recents } = await createPicker(upcastPartial<IFileService>({
			onDidFilesChange: Event.None,
			onDidChangeFileSystemProviderRegistrations: Event.None,
			hasProvider: () => true,
			...statFolders(folder => extUri.isEqual(folder, app) ? notFoundError() : undefined),
		}));
		const restored = restarted.selectedFolderUri?.path;
		const selectionId = restarted.selectionId;
		await (restarted as unknown as { _removeMissingLocalWorkspaces(): Promise<void> })._removeMissingLocalWorkspaces();
		const removed = { folder: restarted.selectedFolderUri?.path, added: restarted.addedSessionFolderUris.map(folder => folder.path), restoring: restarted.isRestoringSelection, sameSelection: restarted.selectionId === selectionId };
		// As another window checks a recent workspace: not the user's choice here, so the picker restores it
		recents.addRecentWorkspace(docs, 'local-agent-host', true);
		assert.deepStrictEqual({ restored, removed, folder: restarted.selectedFolderUri?.path }, {
			restored: '/agent-host/app',
			removed: { folder: undefined, added: [], restoring: true, sameSelection: true },
			folder: '/agent-host/docs',
		});
	});

	test('offers adding folders only while the session can work in more folders, and forgets them for another selection', async () => {
		const { picker, supported, state } = setupPicker({ picked: [lib] });
		const beforeSelection = picker.canAddSessionFolders;
		await picker.dispatchFolder(app, 'local-agent-host');
		const selected = picker.canAddSessionFolders;
		supported.set(false, undefined);
		const unsupported = picker.canAddSessionFolders;
		await picker.promptForSessionFolders();
		const notAdded = state();
		supported.set(true, undefined);
		picker.addSessionFolders([lib]);
		await picker.dispatchFolder(docs, 'local-agent-host');
		assert.deepStrictEqual({ beforeSelection, selected, unsupported, notAdded, otherFolder: state() }, {
			beforeSelection: false,
			selected: true,
			unsupported: false,
			notAdded: { folders: undefined, added: [] },
			otherFolder: { folders: undefined, added: [] },
		});
	});

	test('the composer\'s folder pills stay through a same-folder sync of its draft, which re-selects the folder', async () => {
		const { picker } = setupPicker();
		let attachments: IChatRequestVariableEntry[] = [];
		const pillsAtEvents: string[][] = [];
		// As the composer syncs its pills on each selection change
		store.add(new SessionFolderPills(picker, {
			onDidChangeAttachments: Event.None,
			onDidRemoveAttachments: Event.None,
			get attachments() { return attachments; },
			removeAttachment: (id: string) => { attachments = attachments.filter(attachment => attachment.id !== id); },
			addAttachments: (...entries: IChatRequestVariableEntry[]) => { attachments = [...attachments, ...entries]; },
		}, extUri, () => { }));
		store.add(picker.onDidChangeSelection(() => {
			pillsAtEvents.push(attachments.map(attachment => attachment.name));
		}));
		await picker.dispatchFolder(app, 'local-agent-host');
		picker.addSessionFolders([lib]);
		pillsAtEvents.length = 0;
		// As the composer re-selects its draft's folder when the draft's configuration changes, such as its Dev Container mode
		picker.setSelectedWorkspace(app, { fireEvent: false, origin: WorkspaceSelectionOrigin.SessionSync, sessionFolders: [app], preferDevContainer: true });
		assert.deepStrictEqual({ events: pillsAtEvents.length > 0, pillsAtEvents, pills: attachments.map(attachment => attachment.name), folders: picker.sessionFolderUris?.map(folder => folder.path) }, {
			events: true,
			pillsAtEvents: pillsAtEvents.map(() => ['lib']),
			pills: ['lib'],
			folders: ['/agent-host/app', '/agent-host/lib'],
		});
	});

	test('keeps the added folders as its draft syncs its folder, and restores them with a restored draft', async () => {
		const { picker, state } = setupPicker();
		await picker.dispatchFolder(app, 'local-agent-host');
		picker.addSessionFolders([lib]);
		picker.setSelectedWorkspace(app, { fireEvent: false, origin: WorkspaceSelectionOrigin.SessionSync });
		const synced = state();
		picker.setSelectedWorkspace(app, { fireEvent: false, origin: WorkspaceSelectionOrigin.RestoredDraft });
		const restoredWithout = state();
		picker.setSelectedWorkspace(app, { fireEvent: false, origin: WorkspaceSelectionOrigin.RestoredDraft, sessionWorkspaceUri: product.uri, sessionFolders: [app, docs, lib] });
		assert.deepStrictEqual({ synced, restoredWithout, restored: state() }, {
			synced: { folders: ['/agent-host/app', '/agent-host/lib'], added: ['/agent-host/lib'] },
			restoredWithout: { folders: undefined, added: [] },
			restored: { folders: ['/agent-host/app', '/agent-host/docs', '/agent-host/lib'], added: ['/agent-host/lib'] },
		});
	});

	test('a restart restores the folders added to the selected folder or workspace, also with workspaces off', async () => {
		const restart = async (pick: IWorkspacePickerItem, workspaces: boolean, workspacesAfterRestart = workspaces, syncedByDraft = false) => {
			const storage = store.add(new TestStorageService());
			const { picker } = setupPicker({ storage, workspaces });
			await picker.dispatchItem(pick);
			// As the composer syncs the folder of its draft, without persisting it, each time the draft's configuration changes
			const sync = (sessionFolders: URI[]) => picker.setSelectedWorkspace(app, { fireEvent: false, persist: false, origin: WorkspaceSelectionOrigin.SessionSync, sessionFolders });
			if (syncedByDraft) {
				sync([app]);
			}
			picker.addSessionFolders([lib]);
			if (syncedByDraft) {
				sync([app, lib]);
			}
			return setupPicker({ storage, workspaces: workspacesAfterRestart }).state();
		};
		const inFolder: IWorkspacePickerItem = { folderUri: app, providerId: 'local-agent-host' };
		const inWorkspace: IWorkspacePickerItem = { ...inFolder, sessionWorkspaceUri: product.uri };
		assert.deepStrictEqual({
			folder: await restart(inFolder, true),
			workspace: await restart(inWorkspace, true),
			folderWithWorkspacesOff: await restart(inFolder, false),
			workspaceTurnedOff: await restart(inWorkspace, true, false),
			folderSyncedByItsDraft: await restart(inFolder, true, true, true),
		}, {
			folder: { folders: ['/agent-host/app', '/agent-host/lib'], added: ['/agent-host/lib'] },
			workspace: { folders: ['/agent-host/app', '/agent-host/docs', '/agent-host/lib'], added: ['/agent-host/lib'] },
			folderWithWorkspacesOff: { folders: ['/agent-host/app', '/agent-host/lib'], added: ['/agent-host/lib'] },
			// Without workspaces, the workspace's folder is selected alone, with the folders the user added
			workspaceTurnedOff: { folders: ['/agent-host/app', '/agent-host/lib'], added: ['/agent-host/lib'] },
			folderSyncedByItsDraft: { folders: ['/agent-host/app', '/agent-host/lib'], added: ['/agent-host/lib'] },
		});
	});

	test('after a restart, the composer keeps the restored pill of a folder added to the selection', async () => {
		const storage = store.add(new TestStorageService());
		const { picker } = setupPicker({ storage });
		await picker.dispatchFolder(app, 'local-agent-host');
		picker.addSessionFolders([lib]);
		const restored = setupPicker({ storage }).picker;
		// As the composer's backup restores the pill with the text
		let attachments: IChatRequestVariableEntry[] = [{ kind: 'directory', id: `session-folder:${lib.toString()}`, name: 'lib', fullName: lib.fsPath, value: lib }];
		store.add(new SessionFolderPills(restored, {
			onDidChangeAttachments: Event.None,
			onDidRemoveAttachments: Event.None,
			get attachments() { return attachments; },
			removeAttachment: (id: string) => { attachments = attachments.filter(attachment => attachment.id !== id); },
			addAttachments: (...entries: IChatRequestVariableEntry[]) => { attachments = [...attachments, ...entries]; },
		}, extUri, () => { }));
		assert.deepStrictEqual(attachments.map(attachment => attachment.id), [`session-folder:${lib.toString()}`]);
	});

	test('after a restart, the composer leaves the restored pill where it is until the local agent host registers and the picker restores its folders', async () => {
		const storage = store.add(new TestStorageService());
		const { picker } = setupPicker({ storage });
		await picker.dispatchFolder(app, 'local-agent-host');
		picker.addSessionFolders([lib]);
		// The picker after a restart, before the local agent host registers: it cannot restore its selection yet
		const restarted = setupPicker({ storage, registered: false });
		// As the composer's backup restores the pill with the text. A pill removed and added again moves to the cursor.
		let attachments: IChatRequestVariableEntry[] = [{ kind: 'directory', id: `session-folder:${lib.toString()}`, name: 'lib', fullName: lib.fsPath, value: lib }];
		const edits: string[] = [];
		// As the composer shows its pills, from when it is created, and as the selection changes
		const showPills = () => store.add(new SessionFolderPills(restarted.picker, {
			onDidChangeAttachments: Event.None,
			onDidRemoveAttachments: Event.None,
			get attachments() { return attachments; },
			removeAttachment: (id: string) => { edits.push(`remove ${id}`); attachments = attachments.filter(attachment => attachment.id !== id); },
			addAttachments: (...entries: IChatRequestVariableEntry[]) => { edits.push(...entries.map(entry => `add ${entry.id}`)); attachments = [...attachments, ...entries]; },
		}, extUri, () => { }));
		showPills();
		const beforeRegistered = { selected: restarted.picker.selectedFolderUri?.path, ...restarted.state() };
		restarted.register();
		assert.deepStrictEqual({ beforeRegistered, restored: restarted.state(), edits, pills: attachments.map(attachment => attachment.name) }, {
			beforeRegistered: { selected: undefined, folders: undefined, added: [] },
			restored: { folders: ['/agent-host/app', '/agent-host/lib'], added: ['/agent-host/lib'] },
			edits: [],
			pills: ['lib'],
		});
	});

	test('after a restart, a pill the user removes before the picker restores its folders stays removed, also after another restart', async () => {
		const storage = store.add(new TestStorageService());
		const { picker } = setupPicker({ storage });
		await picker.dispatchFolder(app, 'local-agent-host');
		picker.addSessionFolders([lib, docs]);
		const restarted = setupPicker({ storage, registered: false });
		// As the composer's backup restores the pills with the text, and the user removes the pill of lib
		let attachments: IChatRequestVariableEntry[] = [lib, docs].map(folder => ({ kind: 'directory', id: `session-folder:${folder.toString()}`, name: basename(folder), fullName: folder.fsPath, value: folder }));
		const edits: string[] = [];
		// As the composer shows its pills, from when it is created, and as the selection changes
		const showPills = () => store.add(new SessionFolderPills(restarted.picker, {
			onDidChangeAttachments: Event.None,
			onDidRemoveAttachments: Event.None,
			get attachments() { return attachments; },
			removeAttachment: (id: string) => { edits.push(`remove ${id}`); attachments = attachments.filter(attachment => attachment.id !== id); },
			addAttachments: (...entries: IChatRequestVariableEntry[]) => { edits.push(...entries.map(entry => `add ${entry.id}`)); attachments = [...attachments, ...entries]; },
		}, extUri, () => { }));
		attachments = attachments.filter(attachment => !URI.isUri(attachment.value) || !extUri.isEqual(attachment.value, lib));
		restarted.picker.removeSessionFolder(lib);
		showPills();
		restarted.register();
		assert.deepStrictEqual({ restored: restarted.state(), edits, pills: attachments.map(attachment => attachment.name), afterAnotherRestart: setupPicker({ storage }).state() }, {
			restored: { folders: ['/agent-host/app', '/agent-host/docs'], added: ['/agent-host/docs'] },
			edits: [],
			pills: ['docs'],
			afterAnotherRestart: { folders: ['/agent-host/app', '/agent-host/docs'], added: ['/agent-host/docs'] },
		});
	});

	test('after a restart, offers adding more folders to a selection with added folders before its draft says whether its agent can', async () => {
		const storage = store.add(new TestStorageService());
		const { picker } = setupPicker({ storage });
		await picker.dispatchFolder(app, 'local-agent-host');
		picker.addSessionFolders([lib]);
		// No draft yet, as before the local agent host lists its agents: whether its agent works in more folders is not known
		const restarted = setupPicker({ storage, supportUnknown: true });
		const beforeDraft = restarted.picker.canAddSessionFolders;
		restarted.supported.set(false, undefined);
		const draftCannot = restarted.picker.canAddSessionFolders;
		restarted.supported.set(true, undefined);
		const draftCan = restarted.picker.canAddSessionFolders;
		restarted.supported.set(undefined, undefined);
		restarted.picker.removeSessionFolder(lib);
		assert.deepStrictEqual({ beforeDraft, draftCannot, draftCan, beforeDraftWithoutAddedFolders: restarted.picker.canAddSessionFolders }, {
			beforeDraft: true,
			draftCannot: false,
			draftCan: true,
			beforeDraftWithoutAddedFolders: false,
		});
	});

	test('after a restart, folders the user adds make the restored selection the user\'s, so that its draft asks to trust them', async () => {
		const storage = store.add(new TestStorageService());
		const { picker } = setupPicker({ storage });
		await picker.dispatchFolder(app, 'local-agent-host');
		const origin = async (picked: URI[], change: (restarted: DispatchingWorkspacePicker) => unknown) => {
			const restarted = setupPicker({ storage, picked }).picker;
			await change(restarted);
			return restarted.selectionSnapshot.origin;
		};
		assert.deepStrictEqual({
			restored: await origin([], () => { }),
			addedByAnother: await origin([], restarted => restarted.addSessionFolders([lib])),
			pickedNoneToAdd: await origin([app], restarted => restarted.promptForSessionFolders()),
			addedByUser: await origin([docs], restarted => restarted.promptForSessionFolders()),
		}, {
			restored: WorkspaceSelectionOrigin.CheckedWorkspace,
			addedByAnother: WorkspaceSelectionOrigin.CheckedWorkspace,
			pickedNoneToAdd: WorkspaceSelectionOrigin.CheckedWorkspace,
			addedByUser: WorkspaceSelectionOrigin.User,
		});
	});

	test('a restart restores the added folders as last changed, but none after another pick, a send or No Workspace, nor those of a restored draft', async () => {
		const restartAfter = async (change: (picker: DispatchingWorkspacePicker) => unknown) => {
			const storage = store.add(new TestStorageService());
			const { picker } = setupPicker({ storage });
			await picker.dispatchFolder(app, 'local-agent-host');
			picker.addSessionFolders([lib, docs]);
			await change(picker);
			const restored = setupPicker({ storage });
			return { folder: restored.picker.selectedFolderUri?.path, added: restored.state().added };
		};
		assert.deepStrictEqual({
			removed: await restartAfter(picker => picker.removeSessionFolder(lib)),
			otherFolder: await restartAfter(picker => picker.dispatchFolder(lib, 'local-agent-host')),
			// As the composer resets them once a sent session took them
			sent: await restartAfter(picker => picker.resetSessionFolders()),
			noWorkspace: await restartAfter(picker => picker.selectNoWorkspace()),
			// The composer restores a saved draft without remembering its selection, so a change of its folders is not remembered either
			restoredDraft: await restartAfter(picker => {
				picker.setSelectedWorkspace(app, { fireEvent: false, persist: false, origin: WorkspaceSelectionOrigin.RestoredDraft, sessionFolders: [app, docs] });
				picker.removeSessionFolder(docs);
			}),
		}, {
			removed: { folder: '/agent-host/app', added: ['/agent-host/docs'] },
			otherFolder: { folder: '/agent-host/lib', added: [] },
			sent: { folder: '/agent-host/app', added: [] },
			noWorkspace: { folder: '/agent-host/app', added: [] },
			restoredDraft: { folder: '/agent-host/app', added: ['/agent-host/lib', '/agent-host/docs'] },
		});
	});

	test('a send that ends after its composer is gone still leaves the added folders out of the next session, but not those another composer saved meanwhile', async () => {
		const sendEndsAfterComposerIsGone = async (meanwhile?: (next: DispatchingWorkspacePicker) => void) => {
			const storage = store.add(new TestStorageService());
			const { picker } = setupPicker({ storage });
			await picker.dispatchFolder(app, 'local-agent-host');
			picker.addSessionFolders([lib]);
			let inputDisposed = false;
			const pills = new SessionFolderPills(picker, {
				onDidChangeAttachments: Event.None,
				onDidRemoveAttachments: Event.None,
				get attachments(): IChatRequestVariableEntry[] {
					if (inputDisposed) {
						throw new TypeError(`Cannot read properties of undefined (reading 'attachmentModel')`);
					}
					return [];
				},
				removeAttachment: () => { },
				addAttachments: () => { },
			}, extUri, () => { });
			pills.willSend();
			// As the session the send started replaced the composer, and with it the picker, before the send ended
			pills.dispose();
			picker.dispose();
			inputDisposed = true;
			// As another New Session for the same folder while the send is pending, which restores the saved folders
			meanwhile?.(setupPicker({ storage }).picker);
			pills.didSend(true);
			return setupPicker({ storage }).state().added;
		};
		assert.deepStrictEqual({
			alone: await sendEndsAfterComposerIsGone(),
			nextOnlyRestored: await sendEndsAfterComposerIsGone(() => { }),
			nextAddedFolder: await sendEndsAfterComposerIsGone(next => next.addSessionFolders([docs])),
		}, {
			alone: [],
			nextOnlyRestored: [],
			// The other composer's folders are its own, which it shows and a restart restores
			nextAddedFolder: ['/agent-host/lib', '/agent-host/docs'],
		});
	});

	test('a restart drops a restored added folder that is gone, but keeps one that cannot be read for now', async () => {
		const storage = store.add(new TestStorageService());
		const { picker } = setupPicker({ storage });
		await picker.dispatchFolder(app, 'local-agent-host');
		picker.addSessionFolders([lib, docs]);
		const fileService = upcastPartial<IFileService>({
			onDidFilesChange: Event.None,
			onDidChangeFileSystemProviderRegistrations: Event.None,
			hasProvider: () => true,
			...statFolders(folder => extUri.isEqual(folder, lib) ? notFoundError() : extUri.isEqual(folder, docs) ? createFileSystemProviderError('offline', FileSystemProviderErrorCode.Unavailable) : undefined),
		});
		const restored = setupPicker({ storage, fileService });
		const announced: (string | undefined)[] = [];
		store.add(restored.picker.onDidSelectWorkspace(folder => announced.push(folder?.path)));
		await timeout(0);
		assert.deepStrictEqual({ restored: restored.state(), announced, afterAnotherRestart: setupPicker({ storage, fileService }).state().added }, {
			restored: { folders: ['/agent-host/app', '/agent-host/docs'], added: ['/agent-host/docs'] },
			// The draft is replaced without the folder that is gone
			announced: ['/agent-host/app'],
			afterAnotherRestart: ['/agent-host/docs'],
		});
	});

	test('a restart keeps a restored added folder found gone once the added folders changed while it was checked', async () => {
		const storage = store.add(new TestStorageService());
		const { picker } = setupPicker({ storage });
		await picker.dispatchFolder(app, 'local-agent-host');
		picker.addSessionFolders([lib]);
		const stat = new DeferredPromise<Error | undefined>();
		const fileService = upcastPartial<IFileService>({
			onDidFilesChange: Event.None,
			onDidChangeFileSystemProviderRegistrations: Event.None,
			hasProvider: () => true,
			...statFolders(folder => extUri.isEqual(folder, lib) ? stat.p : undefined),
		});
		const restored = setupPicker({ storage, fileService });
		// While the restored folder is checked, the user picks another folder and adds the folder again, as it is recreated
		await restored.picker.dispatchFolder(docs, 'local-agent-host');
		restored.picker.addSessionFolders([lib]);
		await stat.complete(notFoundError());
		await timeout(0);
		assert.deepStrictEqual(restored.state(), { folders: ['/agent-host/docs', '/agent-host/lib'], added: ['/agent-host/lib'] });
	});

	test('restored added folders that the workspace lists by the time it loads, or once its file is edited, are the workspace\'s own', async () => {
		const withLib: IRecentSessionWorkspace = { ...product, folders: [app, docs, lib] };
		const restart = async (catalog: IObservable<readonly IRecentSessionWorkspace[]>) => {
			const storage = store.add(new TestStorageService());
			const { picker } = setupPicker({ storage });
			await picker.dispatchItem({ folderUri: app, providerId: 'local-agent-host', sessionWorkspaceUri: product.uri });
			picker.addSessionFolders([lib]);
			return setupPicker({ storage, catalog });
		};
		// As VS Code's recent workspace files load after startup, the workspace's file edited before the restart
		const loading = observableValue<readonly IRecentSessionWorkspace[]>('loading', []);
		const loaded = await restart(loading);
		loading.set([withLib], undefined);
		const editing = observableValue<readonly IRecentSessionWorkspace[]>('editing', [product]);
		const edited = await restart(editing);
		editing.set([withLib], undefined);
		assert.deepStrictEqual({ loaded: loaded.state(), edited: edited.state() }, {
			loaded: { folders: undefined, added: [] },
			edited: { folders: undefined, added: [] },
		});
	});

	test('a restart restores the added folders as last changed after the selected workspace\'s default folder changed', async () => {
		const storage = store.add(new TestStorageService());
		const catalog = observableValue<readonly IRecentSessionWorkspace[]>('catalog', [product]);
		const { picker } = setupPicker({ storage, catalog });
		await picker.dispatchItem({ folderUri: app, providerId: 'local-agent-host', sessionWorkspaceUri: product.uri });
		picker.addSessionFolders([lib]);
		// As its default folder is set to docs in the Workspace editor
		catalog.set([{ ...product, folders: [docs, app] }], undefined);
		const followed = picker.selectedFolderUri?.path;
		// As the composer resets them once a sent session took them
		picker.resetSessionFolders();
		const restored = setupPicker({ storage, catalog }).picker;
		assert.deepStrictEqual({ followed, restored: { folder: restored.selectedFolderUri?.path, workspace: restored.selectedSessionWorkspace?.name, added: restored.addedSessionFolderUris.map(folder => folder.path) } }, {
			followed: '/agent-host/docs',
			restored: { folder: '/agent-host/docs', workspace: 'Product', added: [] },
		});
	});

	test('a restored added folder reaches the trust check of the draft the composer creates for the restored selection, which falls back to a quick chat while the folder is not trusted', async () => {
		const storage = store.add(new TestStorageService());
		const { picker } = setupPicker({ storage });
		await picker.dispatchFolder(app, 'local-agent-host');
		picker.addSessionFolders([lib]);
		const restored = setupPicker({ storage }).picker;
		const requests: { folders: string[] | undefined; promptForTrust: boolean | undefined }[] = [];
		const noWorkspaceCalls: unknown[] = [];
		const harness = {
			_store: { isDisposed: false },
			_inEditorWindowHost: false,
			_composesForAllSessions: constObservable(false),
			_draftHost: undefined,
			_preserveCustomView: false,
			_createdSessionId: undefined as string | undefined,
			_preferredDevContainerFolderUri: undefined as URI | undefined,
			_pendingWorkspaceCreation: undefined,
			_pendingPreferredUpgrade: store.add(new MutableDisposable()),
			_newSessionCreation: store.add(new MutableDisposable()),
			_environment: constObservable(undefined),
			_session: constObservable(undefined),
			_newChatInput: {
				sessionTypePicker: { getPreferredSessionType: () => undefined, getUserPickedSessionType: () => undefined },
				preparePromptOptionsRefresh: () => false,
			},
			_workspaceOptOutEnabled: constObservable(false),
			_workspaceOptOutTarget: constObservable(undefined),
			_workspacePicker: restored,
			uriIdentityService: { extUri },
			sessionsManagementService: { onDidChangeSessionTypes: Event.None, isQuickChatTargetAvailable: () => true },
			sessionsService: {
				// As the trust gate: an untrusted folder needs trust, which an automatic selection does not prompt for
				openNewSession: async (options: { folders?: readonly URI[]; promptForTrust?: boolean }) => {
					requests.push({ folders: options.folders?.map(folder => folder.path), promptForTrust: options.promptForTrust });
					return options.folders?.some(folder => extUri.isEqual(folder, lib))
						? { session: undefined, trustDeclined: false, trustRequired: options.promptForTrust === false || undefined }
						: { session: undefined, trustDeclined: false };
				},
			},
			logService: { trace: () => { }, error: () => assert.fail('unexpected creation error') },
			_isPreferredServable: () => true,
			_requestsDevContainer: () => false,
			_applyPreferredDevContainer: () => { },
			_scheduleRecreateOnProviderChange: () => { },
			selectNoWorkspace: (_options: unknown, selectionOptions: unknown) => {
				noWorkspaceCalls.push(selectionOptions);
				return upcastPartial<ISession>({ sessionId: 'quick-chat' });
			},
		};
		const widget: NewChatWidget = Object.assign(Object.create(NewChatWidget.prototype), harness);
		await (Reflect.get(NewChatWidget.prototype, '_onWorkspaceSelected') as (folderUri: URI) => Promise<unknown>).call(widget, app);
		assert.deepStrictEqual({ requests, noWorkspaceCalls }, {
			requests: [{ folders: ['/agent-host/app', '/agent-host/lib'], promptForTrust: false }],
			noWorkspaceCalls: [{ userSelection: false, preserveNavigation: true, persist: false, automaticFallback: true }],
		});
	});

	/** A picker with the Workspaces group of `workspaces`, which resolves a renamed workspace by its former file too, and its recents in `storage`. */
	async function setupWorkspacePicker(storage: IStorageService, workspaces: IObservable<readonly IRecentSessionWorkspace[]>) {
		const providersService = store.add(new MockSessionsProvidersService());
		providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }), supportsLocalWorkspaces: true }]);
		const workspacesService = upcastPartial<IWorkspacesService>({ getRecentlyOpened: async () => ({ workspaces: [], files: [] }), onDidChangeRecentlyOpened: Event.None });
		const recents = await createResolvedRecentWorkspacesService(store, storage, providersService, workspacesService);
		recents.watchWorkspaceFile = () => Disposable.None;
		const picker = createTestPicker(store, providersService, storage, undefined, DispatchingWorkspacePicker, undefined, workspacesService, recents, {
			restoreFromSessions: false,
			supportsSessionFolders: constObservable(true),
			configuration: { [SESSIONS_WORKSPACES_ENABLED_SETTING]: true },
			sessionWorkspacesService: {
				workspaces,
				getWorkspace: uri => workspaces.get().find(workspace => extUri.isEqual(workspace.uri, uri) || workspace.previousUris?.some(previous => extUri.isEqual(previous, uri))),
				touchWorkspace: () => { },
			},
		});
		assert.ok(picker instanceof DispatchingWorkspacePicker);
		const events: string[] = [];
		store.add(picker.onDidChangeSelection(() => events.push('selection')));
		store.add(picker.onDidSelectWorkspace(folder => events.push(`select ${folder?.path ?? 'none'}`)));
		store.add(picker.onDidChangeSelectedWorkspaceFolders(workspace => events.push(`folders ${workspace.path} in ${picker.selectedFolderUri?.path}`)));
		const state = () => ({
			events: events.splice(0),
			folder: picker.selectedFolderUri?.path,
			workspace: picker.selectedSessionWorkspace?.uri.path,
			config: picker.selectedWorkspaceConfig?.folders.map(folder => folder.path),
			folders: picker.sessionFolderUris?.map(folder => folder.path),
			added: picker.addedSessionFolderUris.map(folder => folder.path),
			canAdd: picker.canAddSessionFolders,
			origin: picker.selectionSnapshot.origin,
		});
		return { picker, state };
	}

	test('pins the selection\'s events and state as the user picks a workspace and adds folders, it is renamed and its default folder changes, and what a restart restores', async () => {
		const tests = URI.file('/agent-host/tests');
		const storage = store.add(new TestStorageService());
		const workspaces = observableValue<readonly IRecentSessionWorkspace[]>('workspaces', [product]);
		const { picker, state } = await setupWorkspacePicker(storage, workspaces);
		await picker.dispatchItem({ folderUri: app, providerId: 'local-agent-host', sessionWorkspaceUri: product.uri });
		const picked = state();
		const selectionId = picker.selectionId;
		picker.addSessionFolders([tests, lib]);
		const added = state();
		const renamed: IRecentSessionWorkspace = { ...product, uri: URI.file('/ws/renamed.code-workspace'), name: 'Renamed', previousUris: [product.uri] };
		workspaces.set([renamed], undefined);
		const afterRename = state();
		workspaces.set([{ ...renamed, folders: [docs, app] }], undefined);
		const afterDefaultFolderChanged = state();
		const sameSelection = picker.selectionId === selectionId;
		const restarted = (await setupWorkspacePicker(storage, workspaces)).state();
		picker.removeSessionFolder(tests);
		const removed = state();
		picker.clearSelection();
		assert.deepStrictEqual({ picked, added, afterRename, afterDefaultFolderChanged, sameSelection, restarted, removed, cleared: state() }, {
			picked: { events: ['selection', 'select /agent-host/app'], folder: '/agent-host/app', workspace: '/ws/product.code-workspace', config: ['/agent-host/app', '/agent-host/docs'], folders: undefined, added: [], canAdd: true, origin: WorkspaceSelectionOrigin.User },
			added: { events: ['selection', 'select /agent-host/app'], folder: '/agent-host/app', workspace: '/ws/product.code-workspace', config: ['/agent-host/app', '/agent-host/docs'], folders: ['/agent-host/app', '/agent-host/docs', '/agent-host/tests', '/agent-host/lib'], added: ['/agent-host/tests', '/agent-host/lib'], canAdd: true, origin: WorkspaceSelectionOrigin.User },
			afterRename: { events: ['selection', 'folders /ws/renamed.code-workspace in /agent-host/app'], folder: '/agent-host/app', workspace: '/ws/renamed.code-workspace', config: ['/agent-host/app', '/agent-host/docs'], folders: ['/agent-host/app', '/agent-host/docs', '/agent-host/tests', '/agent-host/lib'], added: ['/agent-host/tests', '/agent-host/lib'], canAdd: true, origin: WorkspaceSelectionOrigin.User },
			afterDefaultFolderChanged: { events: ['selection', 'folders /ws/renamed.code-workspace in /agent-host/docs'], folder: '/agent-host/docs', workspace: '/ws/renamed.code-workspace', config: ['/agent-host/docs', '/agent-host/app'], folders: ['/agent-host/docs', '/agent-host/app', '/agent-host/tests', '/agent-host/lib'], added: ['/agent-host/tests', '/agent-host/lib'], canAdd: true, origin: WorkspaceSelectionOrigin.User },
			sameSelection: true,
			// In the same order, with Folder... still offered
			restarted: { events: [], folder: '/agent-host/docs', workspace: '/ws/renamed.code-workspace', config: ['/agent-host/docs', '/agent-host/app'], folders: ['/agent-host/docs', '/agent-host/app', '/agent-host/tests', '/agent-host/lib'], added: ['/agent-host/tests', '/agent-host/lib'], canAdd: true, origin: WorkspaceSelectionOrigin.CheckedWorkspace },
			removed: { events: ['selection', 'select /agent-host/docs'], folder: '/agent-host/docs', workspace: '/ws/renamed.code-workspace', config: ['/agent-host/docs', '/agent-host/app'], folders: ['/agent-host/docs', '/agent-host/app', '/agent-host/lib'], added: ['/agent-host/lib'], canAdd: true, origin: WorkspaceSelectionOrigin.User },
			cleared: { events: ['selection', 'select none'], folder: undefined, workspace: undefined, config: undefined, folders: undefined, added: [], canAdd: false, origin: WorkspaceSelectionOrigin.None },
		});
	});

	test('a new session from a workspace row or group selects the workspace with its session\'s folders, says so once, and a restart restores them', async () => {
		const storage = store.add(new TestStorageService());
		const workspaces = constObservable([product]);
		const { picker, state } = await setupWorkspacePicker(storage, workspaces);
		await picker.dispatchFolder(lib, 'local-agent-host');
		state();
		// As New Session on a workspace's row, or a group's, does with the workspace and folders of its most recent session
		picker.setSelectedWorkspace(app, { providerId: 'local-agent-host', sessionWorkspaceUri: product.uri, sessionFolders: [app, docs, lib] });
		const selected = state();
		const restarted = (await setupWorkspacePicker(storage, workspaces)).state();
		assert.deepStrictEqual({ selected, restarted }, {
			selected: { events: ['selection', 'select /agent-host/app'], folder: '/agent-host/app', workspace: '/ws/product.code-workspace', config: ['/agent-host/app', '/agent-host/docs'], folders: ['/agent-host/app', '/agent-host/docs', '/agent-host/lib'], added: ['/agent-host/lib'], canAdd: true, origin: WorkspaceSelectionOrigin.Programmatic },
			restarted: { events: [], folder: '/agent-host/app', workspace: '/ws/product.code-workspace', config: ['/agent-host/app', '/agent-host/docs'], folders: ['/agent-host/app', '/agent-host/docs', '/agent-host/lib'], added: ['/agent-host/lib'], canAdd: true, origin: WorkspaceSelectionOrigin.CheckedWorkspace },
		});
	});
});

suite('WorkspacePicker - Dev Container sample telemetry', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setupPicker(options: IWorkspacePickerOptions = {}) {
		const events: { name: string; data: object | undefined }[] = [];
		const telemetryService = new class extends mock<ITelemetryService>() {
			override publicLog2(name: string, data?: object): void {
				events.push({ name, data });
			}
		}();
		const providersService = store.add(new MockSessionsProvidersService());
		const provider = {
			...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }),
			supportsLocalWorkspaces: true,
		};
		providersService.setProviders([provider]);
		const picker = createTestPicker(store, providersService, undefined, undefined, DispatchingWorkspacePicker, undefined, undefined, undefined, {
			restoreFromSessions: false,
			...options,
			telemetryService,
			configuration: {
				[DevContainerSamplesEnabledSettingId]: true,
				[DevContainerAgentHostEnabledSettingId]: true,
			},
		});
		assert.ok(picker instanceof DispatchingWorkspacePicker);
		return { picker, provider, providersService, events, sampleEvents: () => events.filter(event => event.name === 'devContainerSampleSelected') };
	}

	for (const surface of ['submenu', 'filtered results', 'recent workspace'] as const) {
		test(`reports only the catalog ID once per accepted selection from ${surface}`, async () => {
			const { picker, provider, events, sampleEvents } = setupPicker();
			for (const sample of devContainerSamples) {
				const uri = devContainerSampleUri(sample);
				const eventCount = events.length;
				let item: IWorkspacePickerItem | undefined;
				if (surface === 'recent workspace') {
					picker.setSelectedWorkspace(uri, { fireEvent: false, providerId: provider.id });
					item = picker.getItems().find(entry => extUri.isEqual(entry.item?.folderUri, uri))?.item;
				} else {
					const parent = picker.getItems().find(entry => entry.label === 'Dev Container Sample');
					if (surface === 'filtered results') {
						item = parent?.filterItems?.find(entry => entry.label === sample.name)?.item;
					} else {
						const submenu = parent?.submenuActions?.[0];
						assert.ok(submenu instanceof SubmenuAction);
						const action = submenu.actions.find(action => action.label === sample.name);
						assert.ok(action);
						await action.run();
						item = parent?.item;
					}
				}
				assert.strictEqual(events.length, eventCount, 'Rendering, restoring, and invoking a submenu callback must not log an accepted selection');
				assert.ok(item);
				assert.strictEqual(await picker.dispatchItem(item), true);
			}
			assert.deepStrictEqual({
				samples: sampleEvents(),
				pickerEvents: events.filter(event => event.name === 'newChatPickerClosed'),
			}, {
				samples: devContainerSamples.map(sample => ({ name: 'devContainerSampleSelected', data: { sampleId: sample.id } })),
				pickerEvents: devContainerSamples.map(() => ({
					name: 'newChatPickerClosed',
					data: {
						id: 'NewChatWorkspacePicker',
						name: 'NewChatWorkspacePicker',
						selectionChanged: surface !== 'recent workspace',
						optionIdBefore: undefined,
						optionIdAfter: undefined,
						optionLabelBefore: undefined,
						optionLabelAfter: undefined,
						selectionKind: 'devContainer',
					},
				})),
			});
		});
	}

	test('does not report ordinary folders, malformed sample URIs, or programmatic selection', async () => {
		const { picker, provider, sampleEvents } = setupPicker();
		const sampleUri = devContainerSampleUri(devContainerSamples[0]);
		picker.setSelectedWorkspace(sampleUri, { providerId: provider.id });
		for (const uri of [
			URI.file('/agent-host/private-project'),
			URI.file('/agent-host/vscode-remote-try-go'),
			sampleUri.with({ authority: 'private-host' }),
			sampleUri.with({ query: 'private-query' }),
			sampleUri.with({ fragment: 'private-fragment' }),
			sampleUri.with({ path: '/private-project' }),
		]) {
			await picker.dispatchFolder(uri, provider.id);
		}
		assert.deepStrictEqual(sampleEvents(), []);
	});

	for (const decision of ['declined', 'failed', 'superseded'] as const) {
		test(`does not report a ${decision} sample selection`, async () => {
			const acceptance = new DeferredPromise<boolean>();
			const pending = new DeferredPromise<void>();
			const { picker, provider, sampleEvents } = setupPicker({
				canSelectWorkspace: () => {
					pending.complete();
					return acceptance.p;
				},
			});
			const selection = picker.dispatchFolder(devContainerSampleUri(devContainerSamples[0]), provider.id);
			const rejected = decision === 'failed' ? assert.rejects(selection, /Selection failed/) : undefined;
			await pending.p;
			if (decision === 'superseded') {
				picker.clearSelection();
			}
			if (decision === 'failed') {
				acceptance.error(new Error('Selection failed'));
				await rejected;
			} else {
				acceptance.complete(decision === 'superseded');
				assert.strictEqual(await selection, false);
			}
			assert.deepStrictEqual(sampleEvents(), []);
		});
	}

	test('does not report a sample selection from an unavailable provider', async () => {
		const { picker, providersService, sampleEvents } = setupPicker();
		const provider = createMockProvider('agenthost-unavailable', {
			connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.disconnected),
		});
		providersService.setProviders([provider]);
		await picker.dispatchFolder(devContainerSampleUri(devContainerSamples[0]), provider.id);
		assert.deepStrictEqual(sampleEvents(), []);
	});
});

suite('WorkspacePicker - selection kind telemetry', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('reports what kind of choice the user picked, without its folder, workspace or label', async () => {
		const events: { name: string; data: object | undefined }[] = [];
		const telemetryService = new class extends mock<ITelemetryService>() {
			override publicLog2(name: string, data?: object): void {
				events.push({ name, data });
			}
		}();
		const providersService = store.add(new MockSessionsProvidersService());
		// A browse action that picks a repository to work in, and one that only picks an issue to attach as context
		const browseActions = [
			makeBrowseAction('local-agent-host', SESSION_WORKSPACE_GROUP_GITHUB, 'Repository...'),
			{ ...makeBrowseAction('local-agent-host', SESSION_WORKSPACE_GROUP_GITHUB, 'Issue...'), attachesContext: true },
		];
		providersService.setProviders([{ ...createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL, browseActions }), supportsLocalWorkspaces: true }]);
		const workspaces: IRecentSessionWorkspace[] = [
			{ uri: URI.file('/ws/product.code-workspace'), name: 'Product', folders: [URI.file('/agent-host/app')], owned: true },
			{ uri: URI.file('/ws/gone.code-workspace'), name: 'Gone', folders: [URI.file('/agent-host/docs')], owned: true, missing: true },
		];
		const picker = createTestPicker(store, providersService, undefined, undefined, DispatchingWorkspacePicker, { showOpenDialog: async () => undefined }, undefined, undefined, {
			restoreFromSessions: false,
			getNoWorkspaceOption: () => ({ description: 'No workspace', isSelected: false, select: () => { } }),
			telemetryService,
			configuration: { [SESSIONS_WORKSPACES_ENABLED_SETTING]: true },
			sessionWorkspacesService: {
				workspaces: constObservable(workspaces),
				getWorkspace: uri => workspaces.find(workspace => extUri.isEqual(workspace.uri, uri)),
				touchWorkspace: () => { },
			},
		});
		assert.ok(picker instanceof DispatchingWorkspacePicker);
		const pick = (matches: (item: IWorkspacePickerItem, label: string | undefined) => boolean) => {
			const item = picker.getItems().find(entry => entry.item && matches(entry.item, entry.label))?.item;
			assert.ok(item);
			return picker.dispatchItem(item);
		};

		await pick(item => item.sessionWorkspaceUri !== undefined);
		await pick(item => item.id !== undefined && item.id.startsWith('workspacePicker.sessionWorkspace.') && !item.folderUri);
		await picker.dispatchFolder(URI.file('/agent-host/docs'), 'local-agent-host');
		await pick(item => item.id === 'workspacePicker.chat');
		await pick((item, label) => item.browseActionIndex !== undefined && label === 'Repository');
		await pick((item, label) => item.browseActionIndex !== undefined && label === 'Issue');
		await pick(item => item.opensWorkspaceFile === true);

		const closed = (selectionKind: string) => ({
			name: 'newChatPickerClosed',
			data: {
				id: 'NewChatWorkspacePicker',
				name: 'NewChatWorkspacePicker',
				selectionChanged: true,
				optionIdBefore: undefined,
				optionIdAfter: undefined,
				optionLabelBefore: undefined,
				optionLabelAfter: undefined,
				selectionKind,
			},
		});
		assert.deepStrictEqual(events.filter(event => event.name === 'newChatPickerClosed'), [
			closed('workspace'),
			closed('missingWorkspace'),
			closed('folder'),
			closed('noWorkspace'),
			closed('browse'),
			closed('browseAsContext'),
			closed('openWorkspaceFile'),
		]);
	});
});

suite('WorkspacePicker - Environment', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const localEnvironment: ISessionCreationEnvironment = { id: 'local', kind: 'local', label: 'This Computer', icon: Codicon.deviceDesktop, providerIds: ['local-agent-host'] };
	const containerEnvironment: ISessionCreationEnvironment = { ...localEnvironment, id: 'container:local', kind: 'container', label: 'Dev Container' };

	for (const environment of [undefined, localEnvironment]) {
		test(`separates workspace browse actions from container choices ${environment ? 'with' : 'before'} environment selection`, () => {
			const providers = disposables.add(new MockSessionsProvidersService());
			providers.setProviders([
				{
					...createMockProvider('local-agent-host', {
						group: SESSION_WORKSPACE_GROUP_LOCAL,
						browseActions: [
							makeBrowseAction('local-agent-host', SESSION_WORKSPACE_GROUP_REMOTE, 'Dev Container Folders'),
							makeBrowseAction('local-agent-host', SESSION_WORKSPACE_GROUP_GITHUB, 'Work in Repository...'),
						],
					}),
					supportsLocalWorkspaces: true,
				},
				createMockProvider('agenthost-remote-1', {
					group: SESSION_WORKSPACE_GROUP_REMOTE,
					connectionStatus: observableValue('connection', RemoteAgentHostConnectionStatus.connected),
				}),
			]);
			const enabled = observableValue('environmentPickerEnabled', true);
			const picker = createTestPicker(disposables, providers, undefined, undefined, DispatchingWorkspacePicker, undefined, undefined, undefined, {
				environment: constObservable(environment),
				environmentPickerEnabled: enabled,
				restoreFromSessions: false,
				configuration: {
					[DevContainerSamplesEnabledSettingId]: true,
					[DevContainerAgentHostEnabledSettingId]: true,
				},
			});
			assert.ok(picker instanceof DispatchingWorkspacePicker);
			assert.deepStrictEqual(picker.getItems().map(item => item.kind === ActionListItemKind.Separator ? 'separator' : item.label), [
				'Open Folder...',
				'Open Workspace from File...',
				'Work in Repository',
				'separator',
				'Dev Container Folders',
				'Dev Container Sample',
			]);
			if (!environment) {
				enabled.set(false, undefined);
				assert.deepStrictEqual(picker.getItems().map(item => item.kind === ActionListItemKind.Separator ? 'separator' : item.label), [
					'Open Folder...',
					'Open Workspace from File...',
					'Dev Container Folders',
					'Work in Repository',
					'Dev Container Sample',
					'separator',
					'Remote',
				]);
			}
		});
	}

	for (const remote of [false, true]) {
		test(`uses the same folder browse label, icon and ordering for ${remote ? 'remote' : 'local'} environments`, async () => {
			const providerId = remote ? 'agenthost-remote-1' : 'local-agent-host';
			const group = remote ? SESSION_WORKSPACE_GROUP_REMOTE : SESSION_WORKSPACE_GROUP_LOCAL;
			const folderUri = remote ? URI.parse('vscode-agent-host://benbox1/remote/project') : URI.file('/agent-host/project');
			const calls: string[] = [];
			const providers = disposables.add(new MockSessionsProvidersService());
			const base = createMockProvider(providerId, {
				group,
				connectionStatus: remote ? observableValue('connection', RemoteAgentHostConnectionStatus.connected) : undefined,
				browseActions: remote ? [{
					...makeBrowseAction(providerId, group, 'Folders'),
					icon: Codicon.remote,
					run: async () => { calls.push('folder'); return undefined; },
				}] : [],
			});
			providers.setProviders([
				{
					...createMockProvider('default-copilot', {
						browseActions: [{
							...makeBrowseAction('default-copilot', SESSION_WORKSPACE_GROUP_GITHUB, 'Work in Repository...'),
							run: async () => { calls.push('repository'); return undefined; },
						}],
					}),
					supportsLocalWorkspaces: true,
				},
				{
					...base,
					supportsLocalWorkspaces: !remote,
					resolveWorkspace: uri => {
						const workspace = base.resolveWorkspace(uri);
						return workspace && { ...workspace, icon: remote ? Codicon.remote : Codicon.folder };
					},
				},
			]);
			const storage = disposables.add(new TestStorageService());
			seedStorage(storage, [{ uri: folderUri, providerId, checked: false }]);
			const picker = createTestPicker(disposables, providers, storage, undefined, DispatchingWorkspacePicker, {
				showOpenDialog: async () => { calls.push('folder'); return undefined; },
			}, undefined, undefined, {
				environment: constObservable({
					id: remote ? providerId : 'local', kind: remote ? 'remote' : 'local',
					label: remote ? 'benbox1' : 'This Computer', icon: Codicon.remote, providerIds: [providerId],
				}),
				restoreFromSessions: false,
				configuration: {},
			});
			assert.ok(picker instanceof DispatchingWorkspacePicker);
			const items = picker.getItems();
			for (const item of items) {
				if (item.item?.browseActionIndex !== undefined) {
					await picker.dispatchItem(item.item);
				}
			}
			assert.deepStrictEqual({
				items: items.map(item => item.kind === ActionListItemKind.Separator ? 'separator' : { label: item.label, icon: item.group?.icon?.id }),
				calls,
			}, {
				items: [
					{ label: remote ? 'remote/project' : 'agent-host/project', icon: 'folder' },
					'separator',
					{ label: 'Open Folder...', icon: 'folder' },
					// A workspace file is opened only on this computer
					...(remote ? [] : [{ label: 'Open Workspace from File...', icon: 'project' }]),
					{ label: 'Work in Repository', icon: 'folder' },
				],
				calls: ['folder', 'repository'],
			});
		});
	}

	function createEnvironmentPicker(environment: ISessionCreationEnvironment, availability?: (uri: URI) => Promise<boolean>, environmentFirst = constObservable(true)) {
		const providers = disposables.add(new MockSessionsProvidersService());
		providers.setProviders([
			createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL, isDevContainerWorkspaceAvailable: availability }),
			createMockProvider('agenthost-remote-1', { group: SESSION_WORKSPACE_GROUP_REMOTE, connectionStatus: observableValue('connection', RemoteAgentHostConnectionStatus.connected) }),
		]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/agent-host/supported'), providerId: 'local-agent-host', checked: false },
			{ uri: URI.file('/agent-host/unsupported'), providerId: 'local-agent-host', checked: false },
			{ uri: URI.file('/remote/project'), providerId: 'agenthost-remote-1', checked: false },
		]);
		const picker = createTestPicker(disposables, providers, storage, undefined, DispatchingWorkspacePicker, {}, undefined, undefined, {
			environment: derived(reader => environmentFirst.read(reader) ? environment : undefined),
			configuration: {},
		});
		assert.ok(picker instanceof DispatchingWorkspacePicker);
		return picker;
	}

	test('scopes recent folders to the chosen host and removes relocated host and container submenus', () => {
		const picker = createEnvironmentPicker(localEnvironment);
		const items = picker.getItems();
		assert.deepStrictEqual({
			folders: items.flatMap(item => item.item?.folderUri ? [item.item.folderUri.path] : []),
			remote: items.some(item => item.label === 'Remote'),
			submenus: items.filter(item => item.item?.folderUri && item.submenuActions?.length).length,
		}, { folders: ['/agent-host/supported', '/agent-host/unsupported'], remote: false, submenus: 0 });
	});

	test('workspace-first shows all folders and reacts when the picker order changes', () => {
		const environmentFirst = observableValue('environmentFirst', false);
		const picker = createEnvironmentPicker(localEnvironment, undefined, environmentFirst);
		const folders = () => picker.getItems().flatMap(item => item.item?.folderUri ? [item.item.folderUri.path] : []);
		const workspaceFirst = folders();
		environmentFirst.set(true, undefined);
		const environmentFirstFolders = folders();
		environmentFirst.set(false, undefined);
		assert.deepStrictEqual({ workspaceFirst, environmentFirstFolders, restored: folders() }, {
			workspaceFirst: ['/agent-host/supported', '/agent-host/unsupported', '/remote/project'],
			environmentFirstFolders: ['/agent-host/supported', '/agent-host/unsupported'],
			restored: workspaceFirst,
		});
	});

	test('keeps local-capable repository actions when any environment comes first', async () => {
		const environment = observableValue<ISessionCreationEnvironment | undefined>('environment', undefined);
		const remoteEnvironment: ISessionCreationEnvironment = {
			id: 'remote', kind: 'remote', label: 'Remote', icon: Codicon.remote, providerIds: ['agenthost-remote-1'],
		};
		const providers = disposables.add(new MockSessionsProvidersService());
		const localUri = URI.file('/agent-host/project');
		const localBaseProvider = createMockProvider('local-agent-host');
		const localProvider: ISessionsProvider = {
			...localBaseProvider,
			supportsLocalWorkspaces: true,
			resolveWorkspace: uri => {
				const workspace = localBaseProvider.resolveWorkspace(uri);
				return workspace ? {
					...workspace,
					group: SESSION_WORKSPACE_GROUP_LOCAL,
					folders: workspace.folders.map(folder => ({
						...folder,
						gitRepository: {
							uri,
							workTreeUri: uri,
							baseBranchName: 'main',
							gitHubInfo: constObservable({ owner: 'microsoft', repo: 'vscode' }),
						},
					})),
				} : undefined;
			},
		};
		const repositoryUri = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/microsoft/vscode/HEAD' });
		const repositoryWorkspace: ISessionWorkspace = {
			uri: URI.parse('https://github.com/microsoft/vscode'),
			label: 'microsoft/vscode',
			icon: Codicon.repo,
			group: SESSION_WORKSPACE_GROUP_GITHUB,
			folders: [{
				root: repositoryUri,
				workingDirectory: repositoryUri,
				name: 'vscode',
				description: undefined,
				gitRepository: undefined,
			}],
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: true,
		};
		providers.setProviders([
			localProvider,
			{
				...createMockProvider('default-copilot', {
					browseActions: [{
						...makeBrowseAction('default-copilot', SESSION_WORKSPACE_GROUP_GITHUB, 'Work in Repository...'),
						run: async () => repositoryWorkspace,
					}],
				}),
				supportsLocalWorkspaces: true,
			},
			createMockProvider('agenthost-remote-1', {
				browseActions: [makeBrowseAction('agenthost-remote-1', SESSION_WORKSPACE_GROUP_REMOTE, 'Selected Remote Folder...')],
			}),
			createMockProvider('agenthost-remote-2', {
				browseActions: [makeBrowseAction('agenthost-remote-2', SESSION_WORKSPACE_GROUP_REMOTE, 'Other Remote Folder...')],
			}),
		]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: localUri, providerId: localProvider.id, checked: false }]);
		const commands: string[] = [];
		const picker = createTestPicker(disposables, providers, storage, undefined, DispatchingWorkspacePicker, {}, undefined, undefined, {
			environment,
			restoreFromSessions: false,
			configuration: {},
			commandService: { executeCommand: async id => { commands.push(id); return undefined; } },
		});
		assert.ok(picker instanceof DispatchingWorkspacePicker);
		const actions = () => picker.getItems().filter(item => item.item?.browseActionIndex !== undefined).map(item => item.label);
		const workspaceFirst = actions();
		environment.set(localEnvironment, undefined);
		const local = actions();
		const repositoryItem = picker.getItems().find(item => item.label === 'Work in Repository')?.item;
		assert.ok(repositoryItem);
		const repositorySelected = await picker.dispatchItem(repositoryItem);
		environment.set(remoteEnvironment, undefined);
		const remote = actions();
		environment.set(containerEnvironment, undefined);
		const container = actions();

		assert.deepStrictEqual({
			workspaceFirst, local, remote, container, repositorySelected,
			selectedFolder: picker.selectedFolderUri?.toString(),
			selectedProvider: picker.selectedResolved?.providerId,
			commands,
		}, {
			workspaceFirst: ['Open Folder...', 'Work in Repository', 'Selected Remote Folder', 'Other Remote Folder'],
			local: ['Open Folder...', 'Work in Repository'],
			remote: ['Open Folder...', 'Work in Repository'],
			container: ['Open Folder...', 'Work in Repository'],
			repositorySelected: true,
			selectedFolder: localUri.toString(),
			selectedProvider: localProvider.id,
			commands: [],
		});
	});

	test('omits redundant environment labels in folder rows and triggers only for the selected environment', () => {
		const providers = disposables.add(new MockSessionsProvidersService());
		const base = createMockProvider('agenthost-remote-1', { group: SESSION_WORKSPACE_GROUP_REMOTE });
		providers.setProviders([{
			...base,
			resolveWorkspace: uri => {
				const workspace = base.resolveWorkspace(uri);
				return workspace && {
					...workspace, label: 'workday [benbox1]', icon: Codicon.remote,
					folders: workspace.folders.map(folder => ({ ...folder, name: 'workday' })),
				};
			},
		}]);
		const remoteEnvironment: ISessionCreationEnvironment = {
			id: base.id, kind: 'remote', label: 'benbox1', icon: Codicon.remote, providerIds: [base.id],
		};
		const environment = observableValue<ISessionCreationEnvironment | undefined>('environment', undefined);
		const folderUri = URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'benbox1', path: '/remote/workday' });
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: folderUri, providerId: base.id, checked: false }]);
		const picker = createTestPicker(disposables, providers, storage, undefined, DispatchingWorkspacePicker, {}, undefined, undefined, {
			environment, restoreFromSessions: false,
			configuration: {},
		});
		assert.ok(picker instanceof DispatchingWorkspacePicker);
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{
			label: 'Workspace', ariaLabel: 'Choose a workspace', reflectsWorkspace: true, icon: Codicon.project,
		}]);
		picker.setSelectedWorkspace(folderUri, { fireEvent: false, providerId: base.id });
		const snapshot = () => ({
			items: picker.getItems().filter(item => item.item?.folderUri).map(item => item.label),
			label: container.querySelector('.sessions-chat-dropdown-label')?.textContent,
			ariaLabel: container.querySelector('.action-label')?.getAttribute('aria-label'),
			icon: container.querySelector('.codicon-folder') ? 'folder' : 'remote',
		});
		const workspaceFirst = snapshot();
		environment.set(remoteEnvironment, undefined);
		const scoped = snapshot();
		environment.set(undefined, undefined);
		const unscoped = snapshot();
		environment.set(localEnvironment, undefined);
		assert.deepStrictEqual({ workspaceFirst, scoped, unscoped, otherEnvironment: snapshot() }, {
			workspaceFirst: { items: ['workday [benbox1]'], label: 'workday [benbox1]', ariaLabel: 'Workspace: workday [benbox1]', icon: 'remote' },
			scoped: { items: ['workday'], label: 'workday', ariaLabel: 'Workspace: workday', icon: 'folder' },
			unscoped: { items: ['workday [benbox1]'], label: 'workday [benbox1]', ariaLabel: 'Workspace: workday [benbox1]', icon: 'remote' },
			otherEnvironment: { items: [], label: 'workday [benbox1]', ariaLabel: 'Workspace: workday [benbox1]', icon: 'remote' },
		});
	});

	test('omits redundant browse environment descriptions while preserving status and other descriptions', () => {
		const states = [];
		for (const scoped of [false, true]) {
			for (const hostDescription of [undefined, 'Online']) {
				const providerId = 'agenthost-remote-1';
				const providers = disposables.add(new MockSessionsProvidersService());
				providers.setProviders([{
					...createMockProvider(providerId, {
						group: SESSION_WORKSPACE_GROUP_REMOTE,
						connectionStatus: observableValue('connection', RemoteAgentHostConnectionStatus.connected),
						hostDescription: hostDescription === undefined ? undefined : constObservable(hostDescription),
						browseActions: [
							{ ...makeBrowseAction(providerId, SESSION_WORKSPACE_GROUP_REMOTE, 'Folders'), description: 'benbox1' },
							{ ...makeBrowseAction(providerId, SESSION_WORKSPACE_GROUP_REMOTE, 'Other'), description: 'Useful description' },
						],
					}),
					label: 'benbox1',
				}]);
				const picker = createTestPicker(disposables, providers, undefined, undefined, DispatchingWorkspacePicker, {}, undefined, undefined, {
					environment: constObservable(scoped ? { id: providerId, kind: 'remote', label: 'benbox1', icon: Codicon.remote, providerIds: [providerId] } : undefined),
					restoreFromSessions: false,
					configuration: {},
				});
				assert.ok(picker instanceof DispatchingWorkspacePicker);
				picker.setDirectFilter(SESSION_WORKSPACE_GROUP_REMOTE);
				states.push(picker.getItems().filter(item => item.item?.browseActionIndex !== undefined).map(item => ({
					label: item.label, description: item.description,
				})));
			}
		}
		assert.deepStrictEqual(states, [
			[{ label: 'Folders', description: 'benbox1' }, { label: 'Other', description: 'Useful description' }],
			[{ label: 'Folders', description: 'benbox1 · Online' }, { label: 'Other', description: 'Useful description · Online' }],
			[{ label: 'Open Folder...', description: undefined }, { label: 'Open Folder...', description: 'Useful description' }],
			[{ label: 'Open Folder...', description: 'Online' }, { label: 'Open Folder...', description: 'Useful description · Online' }],
		]);
	});

	test('resolves a directly supported environment workspace only once', () => {
		const providers = disposables.add(new MockSessionsProvidersService());
		const base = createMockProvider('local-agent-host');
		let resolutions = 0;
		providers.setProviders([{
			...base,
			resolveWorkspace: uri => {
				resolutions++;
				return base.resolveWorkspace(uri);
			},
		}]);
		const picker = createTestPicker(disposables, providers, undefined, undefined, WorkspacePicker, {}, undefined, undefined, { restoreFromSessions: false });
		const folderUri = URI.file('/agent-host/project');
		picker.setSelectedWorkspace(folderUri, { fireEvent: false, providerId: base.id });
		resolutions = 0;
		const resolved = picker.getEnvironmentWorkspace(localEnvironment);
		assert.deepStrictEqual({
			resolutions,
			providerId: resolved?.providerId,
			folder: resolved?.workspace.folders[0].root.toString(),
		}, { resolutions: 1, providerId: base.id, folder: folderUri.toString() });
	});

	test('revalidates a remembered environment project before restoring it', () => {
		const providers = disposables.add(new MockSessionsProvidersService());
		providers.setProviders([createMockProvider('local-agent-host')]);
		const picker = createTestPicker(disposables, providers, undefined, undefined, WorkspacePicker, {}, undefined, undefined, { restoreFromSessions: false });
		const remembered = URI.file('/agent-host/remembered');
		const current = URI.file('/agent-host/current');
		const unavailable = URI.file('/remote/unavailable');
		picker.clearSelection();
		const restoredWithoutSelection = picker.getEnvironmentWorkspace(localEnvironment, undefined, remembered)?.workspace.folders[0].root;
		const unavailableWithoutSelection = picker.getEnvironmentWorkspace(localEnvironment, undefined, unavailable);
		const unsupportedContainer = picker.getEnvironmentWorkspace(containerEnvironment, undefined, remembered);
		picker.setSelectedWorkspace(current, { fireEvent: false });
		assert.deepStrictEqual({
			restoredWithoutSelection,
			unavailableWithoutSelection,
			unsupportedContainer,
			preferred: picker.getEnvironmentWorkspace(localEnvironment, undefined, remembered)?.workspace.folders[0].root,
			fallback: picker.getEnvironmentWorkspace(localEnvironment, undefined, unavailable)?.workspace.folders[0].root,
			missingProvider: picker.getEnvironmentWorkspace({ ...localEnvironment, providerIds: ['missing'] }, undefined, remembered),
		}, {
			restoredWithoutSelection: remembered,
			unavailableWithoutSelection: undefined,
			unsupportedContainer: undefined,
			preferred: remembered,
			fallback: current,
			missingProvider: undefined,
		});
	});

	test('finds a matching repository in later roots without selecting unrelated or unavailable roots', () => {
		const providers = disposables.add(new MockSessionsProvidersService());
		const sourceUri = URI.file('/agent-host/source');
		const unrelatedUri = URI.parse('vscode-agent-host://host/remote/unrelated');
		const unavailableUri = URI.parse('vscode-agent-host://host/remote/unavailable');
		const targetUri = URI.parse('vscode-agent-host://host/remote/target');
		const remoteEnvironment: ISessionCreationEnvironment = { id: 'remote', kind: 'remote', label: 'Remote', icon: Codicon.remote, providerIds: ['remote'] };
		const base = createMockProvider('workspace');
		const workspaceForFolder = (uri: URI, repository: string): ISessionWorkspace => {
			const workspace = base.resolveWorkspace(uri)!;
			return {
				...workspace,
				folders: workspace.folders.map(folder => ({
					...folder,
					gitRepository: {
						uri, workTreeUri: undefined, baseBranchName: undefined,
						gitHubInfo: constObservable({ owner: 'microsoft', repo: repository }),
					},
				})),
			};
		};
		const source = workspaceForFolder(sourceUri, 'vscode');
		const target = workspaceForFolder(targetUri, 'vscode');
		providers.setProviders([
			{ ...createMockProvider('local-agent-host'), resolveWorkspace: uri => extUri.isEqual(uri, sourceUri) ? source : undefined },
			{ ...createMockProvider('remote'), resolveWorkspace: uri => extUri.isEqual(uri, targetUri) ? target : undefined },
		]);
		const picker = createTestPicker(disposables, providers, undefined, undefined, TestablePicker, {}, undefined, undefined, { restoreFromSessions: false });
		assert.ok(picker instanceof TestablePicker);
		picker.setSelectedWorkspace(sourceUri, { fireEvent: false, providerId: 'local-agent-host' });
		const candidate: IResolvedFolderWorkspace = {
			providerId: 'remote',
			workspace: {
				...target,
				folders: [
					...workspaceForFolder(unrelatedUri, 'unrelated').folders,
					...workspaceForFolder(unavailableUri, 'vscode').folders,
					...target.folders,
				],
			},
		};
		picker.setRecentWorkspaces([candidate]);
		const resolved = picker.getEnvironmentWorkspace(remoteEnvironment);
		picker.setRecentWorkspaces([{ ...candidate, workspace: { ...candidate.workspace, folders: candidate.workspace.folders.slice(0, 2) } }]);
		assert.deepStrictEqual({
			providerId: resolved?.providerId,
			folder: resolved?.workspace.folders[0].root.toString(),
			withoutSupportedRoot: picker.getEnvironmentWorkspace(remoteEnvironment),
		}, { providerId: 'remote', folder: targetUri.toString(), withoutSupportedRoot: undefined });
	});

	test('clones a repository for This Computer when no local checkout is known', async () => {
		const repositoryUri = URI.parse('github-remote-file://github/microsoft/vscode/HEAD');
		const clonedUri = URI.file('/agent-host/vscode');
		const newerUri = URI.file('/agent-host/newer');
		const cases = [
			{ name: 'cloned', result: clonedUri.fsPath, accepted: true, folder: clonedUri.toString(), errors: [] },
			{ name: 'cancelled', result: undefined, accepted: false, folder: undefined, errors: [] },
			{ name: 'cancelled with a workspace', existing: true, result: undefined, accepted: false, folder: newerUri.toString(), errors: [] },
			{ name: 'cancellation error', error: new CancellationError(), accepted: false, folder: undefined, errors: [] },
			{ name: 'failed', error: new Error('Clone failed'), accepted: false, folder: undefined, errors: ['Clone failed'] },
			{ name: 'workspace file', result: '/agent-host/vscode.code-workspace', accepted: false, folder: undefined, errors: ['The selected clone is a workspace file. Choose the repository again to select a repository folder.'] },
			{ name: 'newer selection', result: clonedUri.fsPath, superseded: true, accepted: false, folder: newerUri.toString(), errors: [] },
			{ name: 'context attachment', attachAsContext: true, accepted: false, folder: undefined, errors: [] },
			{ name: 'cloud', virtual: true, cloud: true, accepted: true, folder: repositoryUri.toString(), errors: [] },
			{ name: 'workspace first', virtual: true, accepted: true, folder: repositoryUri.toString(), errors: [] },
		];
		for (const scenario of cases) {
			const providers = disposables.add(new MockSessionsProvidersService());
			const repositoryWorkspace: ISessionWorkspace = {
				...createMockProvider('github').resolveWorkspace(repositoryUri)!,
				uri: URI.parse('https://github.com/microsoft/vscode'),
				group: SESSION_WORKSPACE_GROUP_GITHUB,
				isVirtualWorkspace: true,
			};
			const action: ISessionWorkspaceBrowseAction = {
				...makeBrowseAction('github', SESSION_WORKSPACE_GROUP_GITHUB, 'Work in Repository...'),
				supportsContextAttachment: true,
				run: async () => repositoryWorkspace,
			};
			providers.setProviders([
				createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL }),
				{
					...createMockProvider('github', { browseActions: [action] }),
					supportsLocalWorkspaces: true,
					getSessionTypes: () => [{ id: 'cloud-agent', label: 'Cloud', icon: Codicon.cloud, authRequirement: SessionTypeAuthRequirement.None }],
				},
			]);
			const notifications = new RecordingNotificationService();
			const calls: { id: string; args: unknown[] }[] = [];
			const picker = createTestPicker(disposables, providers, undefined, notifications, DispatchingWorkspacePicker, {}, undefined, undefined, {
				environment: constObservable(scenario.cloud
					? { ...localEnvironment, id: 'cloud', kind: 'cloud', providerIds: ['github'] }
					: scenario.virtual ? undefined : localEnvironment),
				restoreFromSessions: false,
				configuration: {},
				commandService: {
					executeCommand: async <T>(id: string, ...args: unknown[]) => {
						calls.push({ id, args });
						if (scenario.superseded) {
							picker.setSelectedWorkspace(newerUri, { fireEvent: false });
						}
						if (scenario.error) {
							throw scenario.error;
						}
						return scenario.result as T | undefined;
					},
				},
			});
			assert.ok(picker instanceof DispatchingWorkspacePicker);
			picker.clearSelection();
			if (scenario.existing) {
				picker.setSelectedWorkspace(newerUri, { fireEvent: false });
			}
			const selected: string[] = [];
			disposables.add(picker.onDidSelectWorkspace(uri => {
				if (uri) {
					selected.push(uri.toString());
				}
			}));

			const accepted = await picker.dispatchItem({ browseAction: action, attachAsContext: scenario.attachAsContext });

			assert.deepStrictEqual({
				accepted,
				folder: picker.selectedFolderUri?.toString(),
				providerId: scenario.accepted ? picker.selectedResolved?.providerId : undefined,
				selected,
				calls,
				errors: notifications.errors.map(error => error instanceof Error ? error.message : error),
			}, {
				accepted: scenario.accepted,
				folder: scenario.folder,
				providerId: scenario.accepted ? scenario.virtual ? 'github' : 'local-agent-host' : undefined,
				selected: scenario.accepted ? [scenario.folder] : [],
				calls: scenario.attachAsContext || scenario.virtual ? [] : [{
					id: 'git.clone',
					args: ['https://github.com/microsoft/vscode.git', undefined, { postCloneAction: 'none', returnRepositoryPath: true }],
				}],
				errors: scenario.errors,
			}, scenario.name);
		}
	});

	test('clones repositories in the selected remote environment without changing selection on failure or cancellation', async () => {
		const repositoryUri = URI.parse('github-remote-file://github/microsoft/vscode/HEAD');
		const clonedUri = URI.parse('vscode-agent-host://host/repos/vscode');
		const newerUri = URI.parse('vscode-agent-host://host/repos/newer');
		const environment: ISessionCreationEnvironment = { id: 'remote', kind: 'remote', label: 'GitHub Environment', icon: Codicon.remote, providerIds: ['remote'] };
		for (const scenario of ['cloned', 'failed', 'cancelled', 'superseded', 'unsupported', 'context'] as const) {
			const providers = disposables.add(new MockSessionsProvidersService());
			const remote = createMockProvider('remote', { group: SESSION_WORKSPACE_GROUP_REMOTE });
			const repositoryWorkspace = { ...createMockProvider('github').resolveWorkspace(repositoryUri)!, group: SESSION_WORKSPACE_GROUP_GITHUB };
			const action: ISessionWorkspaceBrowseAction = {
				...makeBrowseAction('github', SESSION_WORKSPACE_GROUP_GITHUB, 'Work in Repository...'),
				supportsContextAttachment: true,
				run: async () => repositoryWorkspace,
			};
			const calls: string[] = [];
			providers.setProviders([
				{ ...createMockProvider('github', { browseActions: [action] }), supportsLocalWorkspaces: true },
				{
					...remote,
					cloneRepository: scenario === 'unsupported' ? undefined : async repository => {
						calls.push(repository.toString());
						if (scenario === 'failed') {
							throw new Error('Clone failed');
						}
						if (scenario === 'cancelled') {
							throw new CancellationError();
						}
						if (scenario === 'superseded') {
							picker.setSelectedWorkspace(newerUri, { fireEvent: false, providerId: 'remote' });
						}
						return remote.resolveWorkspace(clonedUri)!;
					},
				},
			]);
			const notifications = new RecordingNotificationService();
			const picker = createTestPicker(disposables, providers, undefined, notifications, DispatchingWorkspacePicker, {}, undefined, undefined, {
				environment: constObservable(environment),
				restoreFromSessions: false,
			});
			assert.ok(picker instanceof DispatchingWorkspacePicker);
			picker.setSelectedWorkspace(newerUri, { fireEvent: false, providerId: 'remote' });
			const accepted = await picker.dispatchItem({ browseAction: action, attachAsContext: scenario === 'context' });
			assert.deepStrictEqual({
				accepted,
				folder: picker.selectedFolderUri?.toString(),
				providerId: picker.selectedResolved?.providerId,
				calls,
				errors: notifications.errors.map(error => error instanceof Error ? error.message : error),
			}, {
				accepted: scenario === 'cloned' || scenario === 'context',
				folder: scenario === 'cloned' ? clonedUri.toString() : newerUri.toString(),
				providerId: 'remote',
				calls: scenario === 'unsupported' || scenario === 'context' ? [] : ['https://github.com/microsoft/vscode'],
				errors: scenario === 'failed' ? ['Could not clone the repository in GitHub Environment: Clone failed'] : [],
			}, scenario);
		}
	});

	test('resolves environments through matching repository checkouts, not matching folder names', () => {
		const providers = disposables.add(new MockSessionsProvidersService());
		const localFolder = URI.file('/agent-host/project');
		const remoteFolder = URI.parse('vscode-agent-host://host/remote/project');
		const unrelatedFolder = URI.parse('vscode-agent-host://host/remote/other');
		const remoteEnvironment: ISessionCreationEnvironment = { id: 'remote', kind: 'remote', label: 'Remote', icon: Codicon.remote, providerIds: ['remote'] };
		const localGitHubInfo = observableValue<IGitHubInfo | undefined>('localGitHubInfo', undefined);
		function repositoryProvider(id: string, scheme: string): ISessionsProvider {
			const base = createMockProvider(id);
			return {
				...base,
				resolveWorkspace: uri => {
					const workspace = uri.scheme === scheme ? base.resolveWorkspace(uri) : undefined;
					return workspace && {
						...workspace,
						folders: workspace.folders.map(folder => ({
							...folder,
							gitRepository: {
								uri, workTreeUri: undefined, baseBranchName: undefined,
								gitHubInfo: extUri.isEqual(uri, localFolder) ? localGitHubInfo
									: constObservable({ owner: 'microsoft', repo: extUri.isEqual(uri, unrelatedFolder) ? 'other' : 'vscode' }),
							},
						})),
					};
				},
			};
		}
		providers.setProviders([repositoryProvider('local-agent-host', Schemas.file), repositoryProvider('remote', AGENT_HOST_SCHEME)]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: localFolder, providerId: 'local-agent-host', checked: true },
			{ uri: unrelatedFolder, providerId: 'remote', checked: false },
			{ uri: remoteFolder, providerId: 'remote', checked: false },
		]);
		const picker = createTestPicker(disposables, providers, storage);
		const destinations: (string | undefined)[] = [];
		const destination = derived(reader => picker.getEnvironmentWorkspace(remoteEnvironment, reader)?.workspace.folders[0].root.toString());
		disposables.add(autorun(reader => destinations.push(destination.read(reader))));
		localGitHubInfo.set({ owner: 'microsoft', repo: 'vscode' }, undefined);
		const remote = picker.getEnvironmentWorkspace(remoteEnvironment);
		assert.deepStrictEqual({
			destinations,
			local: picker.getEnvironmentWorkspace(localEnvironment)?.workspace.folders[0].root.toString(),
			remote: remote && { providerId: remote.providerId, folder: remote.workspace.folders[0].root.toString() },
			unsupported: picker.getEnvironmentWorkspace({ ...remoteEnvironment, providerIds: ['missing'] }),
		}, {
			destinations: [undefined, remoteFolder.toString()],
			local: localFolder.toString(),
			remote: { providerId: 'remote', folder: remoteFolder.toString() },
			unsupported: undefined,
		});
	});

	test('prompts to choose a workspace only for an empty environment-scoped picker', () => {
		const providers = disposables.add(new MockSessionsProvidersService());
		providers.setProviders([createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL })]);
		const environment = observableValue<ISessionCreationEnvironment | undefined>('environment', localEnvironment);
		let chatSelected = false;
		const picker = createTestPicker(disposables, providers, undefined, undefined, WorkspacePicker, {}, undefined, undefined, {
			environment, restoreFromSessions: false,
			configuration: {},
			getNoWorkspaceOption: () => ({ description: 'Start without a backing workspace', isSelected: chatSelected, select: () => { } }),
		});
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{
			label: 'Workspace', ariaLabel: 'Choose a workspace', reflectsWorkspace: true, icon: Codicon.project,
		}]);
		const trigger = container.querySelector<HTMLElement>('.action-label')!;
		const snapshot = () => ({
			label: trigger.querySelector('.sessions-chat-dropdown-label')?.textContent,
			ariaLabel: trigger.getAttribute('aria-label'),
		});
		const states = [snapshot()];
		picker.setSelectedWorkspace(URI.file('/agent-host/project'), { fireEvent: false });
		states.push(snapshot());
		picker.clearSelection();
		states.push(snapshot());
		chatSelected = true;
		picker.selectNoWorkspace();
		states.push(snapshot());
		chatSelected = false;
		picker.clearSelection();
		environment.set(undefined, undefined);
		states.push(snapshot());
		environment.set(localEnvironment, undefined);
		states.push(snapshot());
		assert.deepStrictEqual(states, [
			{ label: 'Choose Workspace', ariaLabel: 'Choose a workspace' },
			{ label: 'agent-host/project', ariaLabel: 'Workspace: agent-host/project' },
			{ label: 'Choose Workspace', ariaLabel: 'Choose a workspace' },
			{ label: 'Chat', ariaLabel: 'Workspace: Chat' },
			{ label: 'Workspace', ariaLabel: 'Choose a workspace' },
			{ label: 'Choose Workspace', ariaLabel: 'Choose a workspace' },
		]);
	});

	test('keeps container checks pending, then shows only supported folders with container mode', async () => {
		const checking = new DeferredPromise<boolean>();
		const picker = createEnvironmentPicker(containerEnvironment, uri => uri.path.endsWith('/supported') ? checking.p : Promise.resolve(false));
		const before = picker.getItems();
		await checking.complete(true);
		await timeout(0);
		const after = picker.getItems();
		assert.deepStrictEqual({
			pending: before.some(item => item.label === 'Checking Dev Container Folders...'),
			beforeFolders: before.flatMap(item => item.item?.folderUri ? [item.item.folderUri.path] : []),
			afterFolders: after.flatMap(item => item.item?.folderUri ? [{ path: item.item.folderUri.path, container: item.item.preferDevContainer }] : []),
		}, { pending: true, beforeFolders: [], afterFolders: [{ path: '/agent-host/supported', container: true }] });
	});

	test('rejects an unsupported browsed folder without falling back to a host session', async () => {
		const picker = createEnvironmentPicker(containerEnvironment, async () => false);
		const selected: (URI | undefined)[] = [];
		disposables.add(picker.onDidSelectWorkspace(uri => selected.push(uri)));
		const accepted = await picker.dispatchItem({
			browseAction: {
				...makeBrowseAction('local-agent-host', SESSION_WORKSPACE_GROUP_LOCAL, 'Browse'),
				run: async () => createMockProvider('local-agent-host').resolveWorkspace(URI.file('/agent-host/unsupported')),
			},
		});
		assert.deepStrictEqual({ accepted, selected }, { accepted: false, selected: [] });
	});

	for (const environment of [localEnvironment, containerEnvironment]) {
		for (const hasWorkspace of [false, true]) {
			test(`attaches Issue and Pull Request context without changing ${environment.label} execution ${hasWorkspace ? 'with' : 'without'} a workspace`, async () => {
				const providers = disposables.add(new MockSessionsProvidersService());
				const local = createMockProvider('local-agent-host', { group: SESSION_WORKSPACE_GROUP_LOCAL });
				const repositoryRoot = URI.parse('github-remote-file://github/microsoft/vscode/HEAD');
				const contexts = ['Issue', 'Pull Request'].map(label => ({
					...local.resolveWorkspace(URI.file('/agent-host/project'))!,
					uri: URI.parse(`https://github.com/microsoft/vscode/${label === 'Issue' ? 'issues' : 'pull'}/1`),
					label, group: SESSION_WORKSPACE_GROUP_GITHUB,
					folders: [{ root: repositoryRoot, workingDirectory: repositoryRoot, name: 'vscode', description: undefined }],
				}));
				const actions = contexts.map(context => ({
					...makeBrowseAction('github', SESSION_WORKSPACE_GROUP_GITHUB, context.label),
					attachesContext: true,
					run: async () => context,
				}));
				providers.setProviders([local, createMockProvider('github', { group: SESSION_WORKSPACE_GROUP_GITHUB, browseActions: actions })]);
				const warnings: string[] = [];
				const notifications = new class extends TestNotificationService {
					override warn(message: Parameters<TestNotificationService['warn']>[0]) {
						warnings.push(String(message));
						return super.warn(message);
					}
				}();
				const picker = createTestPicker(disposables, providers, undefined, notifications, DispatchingWorkspacePicker, {}, undefined, undefined, {
					environment: constObservable(environment), restoreFromSessions: false,
				});
				assert.ok(picker instanceof DispatchingWorkspacePicker);
				const folder = URI.file('/agent-host/project');
				if (hasWorkspace) {
					picker.setSelectedWorkspace(folder, { fireEvent: false, providerId: local.id });
				}
				const attached: string[] = [];
				const selected: (URI | undefined)[] = [];
				disposables.add(picker.onDidSelectContext(context => attached.push(context.label)));
				disposables.add(picker.onDidSelectWorkspace(uri => selected.push(uri)));
				for (const action of actions) {
					await picker.dispatchItem({ browseAction: action });
				}
				const executionAccepted = await picker.dispatchItem({ browseAction: { ...actions[0], attachesContext: false } });
				assert.deepStrictEqual({ attached, selected, folder: picker.selectedFolderUri, executionAccepted, warnings }, {
					attached: ['Issue', 'Pull Request'], selected: [], folder: hasWorkspace ? folder : undefined,
					executionAccepted: false, warnings: environment.kind === 'local' ? [] : [`Choose a workspace available in ${environment.label}.`],
				});
			});
		}
	}

	for (const remote of [false, true]) {
		test(`keeps repository and context actions available in ${remote ? 'remote' : 'local'} environments when Cloud has no creatable types`, async () => {
			const providers = disposables.add(new MockSessionsProvidersService());
			const execution = createMockProvider(remote ? 'remote' : 'local-agent-host');
			const folder = remote ? URI.parse('vscode-agent-host://host/project') : URI.file('/agent-host/project');
			const environment: ISessionCreationEnvironment = {
				id: execution.id, kind: remote ? 'remote' : 'local', label: remote ? 'Remote' : 'This Computer',
				icon: Codicon.remote, providerIds: [execution.id],
			};
			const repositoryRoot = URI.parse('github-remote-file://github/microsoft/vscode/HEAD');
			const repository = { ...createMockProvider('github').resolveWorkspace(repositoryRoot)!, group: SESSION_WORKSPACE_GROUP_GITHUB };
			const actions = ['Work in Repository...', 'Issue...', 'Pull Request...'].map((label, index) => ({
				...makeBrowseAction('github', SESSION_WORKSPACE_GROUP_GITHUB, label),
				attachesContext: index > 0,
				run: async () => ({ ...repository, label }),
			}));
			providers.setProviders([
				{ ...execution, supportsLocalWorkspaces: !remote, cloneRepository: async () => execution.resolveWorkspace(folder)! },
				{ ...createMockProvider('github', { browseActions: actions }), supportsLocalWorkspaces: true, sessionTypes: [] },
			]);
			const canSelect: (string | undefined)[] = [];
			const picker = createTestPicker(disposables, providers, undefined, undefined, DispatchingWorkspacePicker, {}, undefined, undefined, {
				environment: constObservable(environment), restoreFromSessions: false, configuration: {},
				commandService: { executeCommand: async <T>() => folder.fsPath as T },
				canSelectWorkspace: async (_uri, providerId) => { canSelect.push(providerId); return true; },
			});
			assert.ok(picker instanceof DispatchingWorkspacePicker);
			const browseActions = picker.getItems().filter(item => item.item?.browseActionIndex !== undefined).map(item => item.label);
			const attached: string[] = [];
			disposables.add(picker.onDidSelectContext(context => attached.push(context.label)));
			const accepted: boolean[] = [];
			for (const action of actions) {
				accepted.push(await picker.dispatchItem({ browseAction: action }));
			}
			assert.deepStrictEqual({
				browseActions, accepted, attached, canSelect,
				folder: picker.selectedFolderUri?.toString(),
				provider: picker.selectedResolved?.providerId,
			}, {
				browseActions: [...(remote ? [] : ['Open Folder...']), 'Work in Repository', 'Issue', 'Pull Request'],
				accepted: [true, true, true], attached: ['Issue...', 'Pull Request...'],
				canSelect: [execution.id, 'github', 'github'],
				folder: folder.toString(), provider: execution.id,
			});
		});
	}

	test('offers repositories in a remote environment only when its host offers folders or clones them', () => {
		const environment: ISessionCreationEnvironment = { id: 'remote', kind: 'remote', label: 'Jobs', icon: Codicon.remote, providerIds: ['remote'] };
		const actions = ['Work in Repository...', 'Issue...'].map((label, index) => ({ ...makeBrowseAction('github', SESSION_WORKSPACE_GROUP_GITHUB, label), attachesContext: index > 0 }));
		const offered = (host: Partial<ISessionsProvider>) => {
			const providers = disposables.add(new MockSessionsProvidersService());
			const execution = createMockProvider('remote');
			providers.setProviders([
				{ ...execution, cloneRepository: async () => execution.resolveWorkspace(URI.parse('vscode-agent-host://host/project'))!, ...host },
				{ ...createMockProvider('github', { browseActions: actions }), supportsLocalWorkspaces: true },
			]);
			const picker = createTestPicker(disposables, providers, undefined, undefined, DispatchingWorkspacePicker, {}, undefined, undefined, {
				environment: constObservable(environment), restoreFromSessions: false, configuration: {},
			});
			assert.ok(picker instanceof DispatchingWorkspacePicker);
			return { items: picker.getItems().filter(item => item.item?.browseActionIndex !== undefined).map(item => item.label), offersWorkspaces: picker.offersWorkspaces(environment) };
		};
		assert.deepStrictEqual({
			neither: offered({ canCloneRepository: false }),
			clones: offered({ canCloneRepository: true }),
			folders: offered({ canCloneRepository: false, browseActions: [makeBrowseAction('remote', SESSION_WORKSPACE_GROUP_REMOTE, 'Browse Jobs...')] }),
		}, {
			neither: { items: ['Issue'], offersWorkspaces: false },
			clones: { items: ['Work in Repository', 'Issue'], offersWorkspaces: true },
			folders: { items: ['Open Folder...', 'Work in Repository', 'Issue'], offersWorkspaces: true },
		});
	});

	test('reports failed container checks separately from unsupported folders', async () => {
		const expectedError = new Error('container detection failed');
		const errors: Error[] = [];
		const previousHandler = errorHandler.getUnexpectedErrorHandler();
		errorHandler.setUnexpectedErrorHandler(error => errors.push(error));
		try {
			let shouldFail = true;
			const picker = createEnvironmentPicker(containerEnvironment, async () => {
				if (shouldFail) {
					throw expectedError;
				}
				return true;
			});
			picker.getItems();
			await timeout(0);
			const failed = picker.getItems().some(item => item.label === 'Could Not Check Dev Container Folders');
			const unsupported = picker.getItems().some(item => item.label === 'No Compatible Dev Container Folders');
			shouldFail = false;
			const recovered = await picker.whenDevContainerWorkspaceAvailable(URI.file('/agent-host/supported'), 'local-agent-host');
			assert.deepStrictEqual({
				failed, unsupported, recovered, errors,
			}, { failed: true, unsupported: false, recovered: true, errors: [expectedError, expectedError] });
		} finally {
			errorHandler.setUnexpectedErrorHandler(previousHandler);
		}
	});

	test('accepts a supported browsed container folder without a workspace-mode submenu', async () => {
		const picker = createEnvironmentPicker(containerEnvironment, async () => true);
		const selected: boolean[] = [];
		disposables.add(picker.onDidSelectWorkspaceMode(mode => selected.push(mode.preferDevContainer)));
		const accepted = await picker.dispatchItem({
			browseAction: {
				...makeBrowseAction('local-agent-host', SESSION_WORKSPACE_GROUP_LOCAL, 'Browse'),
				run: async () => createMockProvider('local-agent-host').resolveWorkspace(URI.file('/agent-host/supported')),
			},
		});
		assert.deepStrictEqual({ accepted, selected, folder: picker.selectedFolderUri?.path }, { accepted: true, selected: [true], folder: '/agent-host/supported' });
	});

	test('awaits the actual detector when a local workspace provider has no container capability', async () => {
		const picker = createEnvironmentPicker(containerEnvironment, async () => true);
		const available = await picker.whenDevContainerWorkspaceAvailable(URI.file('/agent-host/supported'), 'another-local-provider');
		assert.strictEqual(available, true);
	});
});

suite('WorkspacePicker - Connection Status', () => {

	const disposables = new DisposableStore();
	let providersService: MockSessionsProvidersService;

	setup(() => {
		providersService = new MockSessionsProvidersService();
		disposables.add(providersService);
	});

	teardown(() => {
		disposables.clear();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	for (const sandboxStatus of [RemoteAgentHostConnectionStatus.connected, RemoteAgentHostConnectionStatus.disconnected]) {
		test(`excludes ${sandboxStatus.kind} GitHub sandbox hosts and workspaces from the unified picker`, async () => {
			const sandboxSessions: ISession[] = [];
			const selectedBrowseProviders: string[] = [];
			const sandbox = createMockProvider('agenthost-sandbox', {
				supportsWorkspaceSelection: false,
				connectionStatus: observableValue('sandboxStatus', sandboxStatus),
				remoteAddress: cloudSandboxAddress('env-1'),
				group: SESSION_WORKSPACE_GROUP_REMOTE,
				browseActions: [makeBrowseAction('agenthost-sandbox', SESSION_WORKSPACE_GROUP_REMOTE, 'Browse Sandbox')],
				getSessions: () => sandboxSessions,
			});
			sandboxSessions.push(upcastPartial<ISession>({
				...createMockSession(sandbox, URI.file('/sandbox/session'), 1000),
				status: constObservable(SessionStatus.Completed),
			}));
			const remote = createMockProvider('agenthost-remote-1', {
				connectionStatus: observableValue('remoteStatus', RemoteAgentHostConnectionStatus.connected),
				remoteAddress: 'ssh:host',
				group: SESSION_WORKSPACE_GROUP_REMOTE,
				browseActions: [{
					...makeBrowseAction('agenthost-remote-1', SESSION_WORKSPACE_GROUP_REMOTE, 'Browse SSH'),
					run: async () => {
						selectedBrowseProviders.push('agenthost-remote-1');
						return undefined;
					},
				}],
			});
			const local = createMockProvider('local-1', { group: SESSION_WORKSPACE_GROUP_LOCAL });
			providersService.setProviders([sandbox, remote, local]);
			const storage = disposables.add(new TestStorageService());
			seedStorage(storage, [
				{ uri: URI.file('/sandbox/recent'), providerId: sandbox.id, checked: true },
				{ uri: URI.file('/remote/project'), providerId: remote.id, checked: false },
				{ uri: URI.file('/local/project'), providerId: local.id, checked: false },
			]);
			const storedRecents = storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE);
			const picker = createTestablePicker(disposables, providersService, true, {}, undefined, storage);
			const items = picker.getItems();
			const remoteItem = items.find(item => item.label === 'Remote');
			const submenu = remoteItem?.submenuActions?.[0];
			await picker.select('Browse SSH');

			assert.deepStrictEqual({
				folderProviders: items.flatMap(item => item.item?.folderUri ? [item.item.providerId] : []),
				browseLabels: items.filter(item => item.item?.browseActionIndex !== undefined).map(item => item.label),
				hostLabels: items.filter(item => item.label?.startsWith('Provider ')).map(item => item.label),
				submenuLabels: submenu instanceof SubmenuAction ? submenu.actions.map(action => action.label) : [],
				filterLabels: remoteItem?.filterItems?.map(item => item.label) ?? [],
				selectedProvider: picker.selectedResolved?.providerId,
				selectedBrowseProviders,
				recentsUnchanged: storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE) === storedRecents,
			}, {
				folderProviders: [remote.id, local.id],
				browseLabels: ['Browse SSH'],
				hostLabels: [],
				submenuLabels: ['Manage Provider agenthost-remote-1'],
				filterLabels: ['Manage Provider agenthost-remote-1'],
				selectedProvider: remote.id,
				selectedBrowseProviders: [remote.id],
				recentsUnchanged: true,
			});
		});
	}

	test('uses the workspace selection capability independently of provider kind or address', () => {
		const hidden = createMockProvider('hidden', {
			supportsWorkspaceSelection: false,
			group: SESSION_WORKSPACE_GROUP_LOCAL,
			browseActions: [makeBrowseAction('hidden', SESSION_WORKSPACE_GROUP_LOCAL, 'Browse Hidden')],
		});
		const supported = createMockProvider('supported', {
			supportsWorkspaceSelection: true,
			group: SESSION_WORKSPACE_GROUP_LOCAL,
			browseActions: [makeBrowseAction('supported', SESSION_WORKSPACE_GROUP_LOCAL, 'Browse Supported')],
		});
		const defaultProvider = createMockProvider('default', {
			group: SESSION_WORKSPACE_GROUP_LOCAL,
			browseActions: [makeBrowseAction('default', SESSION_WORKSPACE_GROUP_LOCAL, 'Browse Default')],
		});
		providersService.setProviders([hidden, supported, defaultProvider]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/hidden'), providerId: hidden.id, checked: true },
			{ uri: URI.file('/supported'), providerId: supported.id, checked: false },
			{ uri: URI.file('/default'), providerId: defaultProvider.id, checked: false },
		]);
		const picker = createTestablePicker(disposables, providersService, true, { restoreFromSessions: false }, undefined, storage);

		assert.deepStrictEqual({
			items: picker.getItemLabels(),
			selectedProvider: picker.selectedResolved?.providerId,
		}, {
			items: ['supported', 'default', 'Browse Supported', 'Browse Default'],
			selectedProvider: supported.id,
		});
	});

	test('hides offline Mission Control workspaces, browse actions and management rows in the unified picker', () => {
		const visibility = observableValue('visibility', false);
		const sessions: ISession[] = [];
		const environment = createMockProvider('agenthost-mission-control', {
			connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.disconnected),
			isVisibleInEnvironmentPicker: visibility,
			hostDescription: constObservable('Online'),
			remoteAddress: cloudSandboxAddress('environment'),
			canConnectOnDemand: true,
			group: SESSION_WORKSPACE_GROUP_REMOTE,
			browseActions: [makeBrowseAction('agenthost-mission-control', SESSION_WORKSPACE_GROUP_REMOTE, 'Browse Environment')],
			getSessions: () => sessions,
		});
		sessions.push(createMockSession(environment, URI.file('/environment/session'), 1000));
		const tunnel = createMockProvider('agenthost-remote-1', {
			connectionStatus: observableValue('tunnelStatus', RemoteAgentHostConnectionStatus.disconnected),
			remoteAddress: 'tunnel+machine',
			canConnectOnDemand: true,
			group: SESSION_WORKSPACE_GROUP_REMOTE,
			browseActions: [makeBrowseAction('agenthost-remote-1', SESSION_WORKSPACE_GROUP_REMOTE, 'Browse Tunnel')],
		});
		providersService.setProviders([environment, tunnel]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/environment/recent'), providerId: environment.id, checked: true },
			{ uri: URI.file('/remote/recent'), providerId: tunnel.id, checked: false },
		]);
		const storedRecents = storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE);
		const picker = createTestablePicker(disposables, providersService, true, { restoreFromSessions: false }, undefined, storage);
		picker.selectTab(SESSION_WORKSPACE_GROUP_REMOTE);
		const snapshot = () => {
			const items = picker.getItems();
			return {
				workspaces: items.flatMap(item => item.item?.folderUri ? [item.item.providerId] : []),
				browse: items.filter(item => item.item?.browseActionIndex !== undefined).map(item => item.label),
				hosts: items.find(item => item.label === 'Remote')?.filterItems?.map(item => item.label) ?? [],
				hostIcons: items.find(item => item.label === 'Remote')?.filterItems?.map(item => item.group?.icon?.id) ?? [],
			};
		};
		const states = [snapshot()];
		visibility.set(true, undefined);
		states.push(snapshot());
		visibility.set(false, undefined);
		states.push(snapshot());
		const offline = {
			workspaces: [tunnel.id], browse: ['Browse Tunnel'],
			hosts: [`Manage ${tunnel.label}`],
			hostIcons: [Codicon.remote.id],
		};
		assert.deepStrictEqual({
			states, retainedSessions: environment.getSessions().length,
			recentsUnchanged: storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE) === storedRecents,
		}, {
			states: [offline, {
				workspaces: [environment.id, tunnel.id], browse: ['Browse Environment', 'Browse Tunnel'],
				hosts: [environment, tunnel].map(provider => `Manage ${provider.label}`),
				hostIcons: [Codicon.remote.id, Codicon.remote.id],
			}, offline],
			retainedSessions: 1, recentsUnchanged: true,
		});
	});

	test('updates an open workspace picker when environment visibility changes without restarting discovery', () => {
		const visibility = observableValue('visibility', true);
		const environment = createMockProvider('agenthost-mission-control', {
			connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.disconnected),
			isVisibleInEnvironmentPicker: visibility,
			remoteAddress: cloudSandboxAddress('environment'),
		});
		providersService.setProviders([environment]);
		let visible = false;
		let shows = 0;
		let discoveries = 0;
		const updates: string[][] = [];
		const picker = createTestablePicker(disposables, providersService, true, { restoreFromSessions: false }, undefined, undefined, {
			get isVisible() { return visible; },
			show: () => { visible = true; shows++; },
			hide: () => { visible = false; },
			updateItems: items => { updates.push(items.flatMap(item => item.filterItems?.flatMap(item => item.label ? [item.label] : []) ?? [])); },
		}, {
			isDiscovering: false,
			rediscover: async () => { discoveries++; return true; },
		});
		picker.showPicker(false, document.createElement('button'));
		visibility.set(false, undefined);
		visibility.set(true, undefined);
		assert.deepStrictEqual({ shows, discoveries, updates }, {
			shows: 1, discoveries: 1, updates: [[], [`Manage ${environment.label}`]],
		});
	});

	test('rejects stale workspace rows and captured browse actions after an environment goes offline', async () => {
		const visibility = observableValue('visibility', true);
		let connects = 0;
		let browses = 0;
		const folderUri = URI.file('/environment/project');
		const action = {
			...makeBrowseAction('agenthost-mission-control', SESSION_WORKSPACE_GROUP_REMOTE, 'Browse Environment'),
			run: async () => { browses++; return undefined; },
		};
		const provider = createMockProvider('agenthost-mission-control', {
			connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.disconnected),
			isVisibleInEnvironmentPicker: visibility,
			canConnectOnDemand: true,
			connect: async () => { connects++; },
			browseActions: [action],
		});
		providersService.setProviders([provider]);
		const picker = createTestPicker(disposables, providersService, undefined, undefined, DispatchingWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false }) as DispatchingWorkspacePicker;
		visibility.set(false, undefined);
		const selected = await picker.dispatchItem({ folderUri, providerId: provider.id });
		const browsed = await picker.dispatchItem({ browseAction: action });
		assert.deepStrictEqual({ selected, browsed, connects, browses, folder: picker.selectedFolderUri }, {
			selected: false, browsed: false, connects: 0, browses: 0, folder: undefined,
		});
	});

	test('rejects a browse result whose environment goes offline while browsing', async () => {
		const visibility = observableValue('visibility', true);
		const pending = new DeferredPromise<ISessionWorkspace | undefined>();
		const started = new DeferredPromise<void>();
		const provider = createMockProvider('agenthost-mission-control', {
			connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.connected),
			isVisibleInEnvironmentPicker: visibility,
		});
		const workspace = provider.resolveWorkspace(URI.file('/environment/project'))!;
		const action = {
			...makeBrowseAction(provider.id, SESSION_WORKSPACE_GROUP_REMOTE, 'Browse Environment'),
			run: async () => { void started.complete(); return pending.p; },
		};
		providersService.setProviders([provider]);
		const picker = createTestPicker(disposables, providersService, undefined, undefined, DispatchingWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false }) as DispatchingWorkspacePicker;
		const selection = picker.dispatchItem({ browseAction: action });
		await started.p;
		visibility.set(false, undefined);
		await pending.complete(workspace);
		assert.deepStrictEqual({ selected: await selection, folder: picker.selectedFolderUri }, { selected: false, folder: undefined });
	});

	test('Mission Control rows distinguish host availability from connection status without redundant text', () => {
		const status = observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.disconnected);
		const availability = observableValue('availability', 'Online');
		const provider = createMockProvider('agenthost-mission-control', {
			connectionStatus: status,
			hostDescription: availability,
			remoteAddress: cloudSandboxAddress('environment'),
			canRemove: false,
		});
		providersService.setProviders([provider]);
		const unified = createTestablePicker(disposables, providersService, true, { restoreFromSessions: false }, undefined, undefined);
		const rows = () => {
			const unifiedItem = unified.getItems().find(item => item.label === 'Remote')?.filterItems?.find(item => item.label === `Manage ${provider.label}`);
			const submenu = unified.getItems().find(item => item.label === 'Remote')?.submenuActions?.[0];
			const submenuAction: (IAction & { onRemove?: () => void }) | undefined = submenu instanceof SubmenuAction ? submenu.actions.find(action => action.label === `Manage ${provider.label}`) : undefined;
			return {
				row: { description: unifiedItem?.description, ariaLabel: unifiedItem?.item?.ariaLabel, onRemove: unifiedItem?.onRemove },
				submenuOnRemove: submenuAction?.onRemove,
			};
		};
		const states = [rows()];
		status.set(RemoteAgentHostConnectionStatus.connecting, undefined);
		states.push(rows());
		status.set(RemoteAgentHostConnectionStatus.connected, undefined);
		states.push(rows());
		status.set(RemoteAgentHostConnectionStatus.reconnecting, undefined);
		states.push(rows());
		status.set(RemoteAgentHostConnectionStatus.disconnected, undefined);
		availability.set('Offline', undefined);
		states.push(rows());
		assert.deepStrictEqual(states, ['Online', 'Online · Connecting', 'Online · Connected', 'Online · Reconnecting', 'Offline'].map(description => ({
			row: { description, ariaLabel: `${provider.label}, ${description}`, onRemove: undefined },
			submenuOnRemove: undefined,
		})));
	});

	test('remote picker hover uses service-owned error metadata independently of provider status', () => {
		const status = observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.connecting);
		providersService.setProviders([createMockProvider('agenthost-remote-1', {
			connectionStatus: status, remoteAddress: 'ssh:host',
		})]);
		const picker = createTestablePicker(disposables, providersService, true, {
			restoreFromSessions: false,
			remoteConnections: [{ address: 'ssh:host', name: 'Host', status: RemoteAgentHostConnectionStatus.connecting, lastConnectionError: 'Connection refused' }],
		}, undefined, undefined);
		const submenu = picker.getItems().find(item => item.label === 'Remote')?.submenuActions?.[0];
		assert.ok(submenu instanceof SubmenuAction);
		const action: (IAction & { readonly hoverContent?: string }) | undefined = submenu.actions.find(action => action.label === 'Manage Provider agenthost-remote-1');
		assert.deepStrictEqual(action?.hoverContent, 'Retrying connection. Last error: Connection refused\n\nAddress: ssh:host');
	});

	test('shows active session counts for remote providers', () => {
		const createSession = (status: SessionStatus, isArchived = false): ISession => upcastPartial<ISession>({
			status: constObservable(status),
			isArchived: constObservable(isArchived),
		});
		const connected = () => observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.connected);
		const tunnelWithOneSession = createMockProvider('agenthost-tunnel-one', {
			connectionStatus: connected(),
			remoteAddress: `${TUNNEL_ADDRESS_PREFIX}one`,
			getSessions: () => [createSession(SessionStatus.InProgress)],
		});
		const tunnelWithTwoSessions = createMockProvider('agenthost-tunnel-two', {
			connectionStatus: connected(),
			remoteAddress: `${TUNNEL_ADDRESS_PREFIX}two`,
			getSessions: () => [
				createSession(SessionStatus.InProgress),
				createSession(SessionStatus.NeedsInput),
				createSession(SessionStatus.Completed),
				createSession(SessionStatus.InProgress, true),
			],
		});
		const tunnelWithoutActiveSessions = createMockProvider('agenthost-tunnel-idle', {
			connectionStatus: connected(),
			remoteAddress: `${TUNNEL_ADDRESS_PREFIX}idle`,
			getSessions: () => [createSession(SessionStatus.Completed)],
		});
		const sshWithActiveSession = createMockProvider('agenthost-ssh', {
			connectionStatus: connected(),
			remoteAddress: 'ssh:host',
			getSessions: () => [createSession(SessionStatus.InProgress)],
		});
		const wslWithActiveSessions = createMockProvider('agenthost-wsl', {
			connectionStatus: connected(),
			remoteAddress: 'wsl:Ubuntu',
			getSessions: () => [
				createSession(SessionStatus.InProgress),
				createSession(SessionStatus.NeedsInput),
			],
		});
		providersService.setProviders([tunnelWithOneSession, tunnelWithTwoSessions, tunnelWithoutActiveSessions, sshWithActiveSession, wslWithActiveSessions]);
		const unifiedPicker = createTestablePicker(disposables, providersService, true, { restoreFromSessions: false }, undefined, undefined);
		const getRemoteItems = (picker: TestablePicker) => picker.getItems()
			.filter(item => item.label?.startsWith('Provider agenthost-'))
			.map(item => ({ label: item.label, description: item.description, ariaLabel: item.item?.ariaLabel }));
		const unifiedRemoteItem = unifiedPicker.getItems().find(item => item.label === 'Remote');
		const unifiedRemoteActions = unifiedRemoteItem?.submenuActions?.[0];

		assert.deepStrictEqual({
			unifiedTopLevel: getRemoteItems(unifiedPicker),
			unifiedListOptions: {
				submenuPointerIntent: unifiedPicker.getListOptions().submenuPointerIntent,
				submenuHoverDelay: unifiedPicker.getListOptions().submenuHoverDelay,
				preserveVerticalPosition: unifiedRemoteItem?.hover?.preserveVerticalPosition,
				alignToAnchorTop: unifiedRemoteItem?.hover?.alignToAnchorTop,
				submenuFilter: unifiedRemoteItem?.submenuOptions?.showFilter,
				submenuFilterPlaceholder: unifiedRemoteItem?.submenuOptions?.filterPlaceholder,
				submenuFocusFilterOnOpen: unifiedRemoteItem?.submenuOptions?.focusFilterOnOpen,
				submenuWidth: {
					min: unifiedRemoteItem?.submenuOptions?.minWidth,
					max: unifiedRemoteItem?.submenuOptions?.maxWidth,
				},
				openSubmenuOnClick: unifiedRemoteItem?.openSubmenuOnClick,
			},
			unifiedFilteredRemoteItems: unifiedRemoteItem?.filterItems?.map(item => ({
				label: item.label,
				ariaLabel: item.item?.ariaLabel,
			})),
			unifiedSubmenu: unifiedRemoteActions instanceof SubmenuAction
				? unifiedRemoteActions.actions.map(action => ({
					label: action.label,
					icon: (action as { icon?: ThemeIcon }).icon?.id,
				}))
				: undefined,
		}, {
			unifiedTopLevel: [],
			unifiedListOptions: {
				submenuPointerIntent: true,
				submenuHoverDelay: 0,
				preserveVerticalPosition: true,
				alignToAnchorTop: true,
				submenuFilter: true,
				submenuFilterPlaceholder: 'Search Remote',
				submenuFocusFilterOnOpen: true,
				submenuWidth: { min: 180, max: undefined },
				openSubmenuOnClick: true,
			},
			unifiedFilteredRemoteItems: [
				{ label: 'Manage Provider agenthost-tunnel-one', ariaLabel: 'Provider agenthost-tunnel-one, Online · 1 active session' },
				{ label: 'Manage Provider agenthost-tunnel-two', ariaLabel: 'Provider agenthost-tunnel-two, Online · 2 active sessions' },
				{ label: 'Manage Provider agenthost-tunnel-idle', ariaLabel: 'Provider agenthost-tunnel-idle, Online' },
				{ label: 'Manage Provider agenthost-ssh', ariaLabel: 'Provider agenthost-ssh, Online · 1 active session' },
				{ label: 'Manage Provider agenthost-wsl', ariaLabel: 'Provider agenthost-wsl, Online · 2 active sessions' },
			],
			unifiedSubmenu: [
				{ label: 'Manage Provider agenthost-tunnel-one', icon: Codicon.remote.id },
				{ label: 'Manage Provider agenthost-tunnel-two', icon: Codicon.remote.id },
				{ label: 'Manage Provider agenthost-tunnel-idle', icon: Codicon.remote.id },
				{ label: 'Manage Provider agenthost-ssh', icon: Codicon.remote.id },
				{ label: 'Manage Provider agenthost-wsl', icon: Codicon.remote.id },
			],
		});
	});

	test('shows cached remote hosts immediately and refreshes once per fresh picker open', async () => {
		const deleted = createMockProvider('agenthost-deleted', {
			connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.disconnected),
			remoteAddress: cloudSandboxAddress('deleted'),
		});
		const remaining = createMockProvider('agenthost-remaining', {
			connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.disconnected),
			remoteAddress: cloudSandboxAddress('remaining'),
		});
		providersService.setProviders([deleted, remaining]);
		const refreshed = new DeferredPromise<boolean>();
		let requests = 0;
		const discoveryReasons: (string | undefined)[] = [];
		let visible = false;
		const picker = createTestablePicker(disposables, providersService, true, { restoreFromSessions: false }, undefined, undefined, {
			get isVisible() { return visible; },
			show: () => { visible = true; },
			hide: () => { visible = false; },
			updateItems: () => { },
		}, {
			isDiscovering: false,
			rediscover: async reason => {
				requests++;
				discoveryReasons.push(reason);
				await refreshed.p;
				providersService.setProviders([remaining]);
				return true;
			},
		});
		const anchor = document.createElement('button');
		const labels = () => picker.getItems().find(item => item.label === 'Remote')?.filterItems?.map(item => item.label);
		picker.showPicker(false, anchor);
		const cached = { labels: labels(), requests };
		picker.showPicker(true, anchor);
		const rebuiltRequests = requests;
		await refreshed.complete(true);
		await timeout(0);
		const updated = { labels: labels(), visible, requests };
		picker.showPicker(false, anchor);
		picker.showPicker(false, anchor);
		await timeout(0);
		assert.deepStrictEqual({ cached, rebuiltRequests, updated, reopenedRequests: requests, discoveryReasons }, {
			cached: { labels: ['Manage Provider agenthost-deleted', 'Manage Provider agenthost-remaining'], requests: 1 },
			rebuiltRequests: 1,
			updated: { labels: ['Manage Provider agenthost-remaining'], visible: true, requests: 1 },
			reopenedRequests: 2,
			discoveryReasons: ['automatic', 'automatic'],
		});
	});

	for (const { name, group, enabled, discovering } of [
		{ name: 'local-only picker', group: SESSION_WORKSPACE_GROUP_LOCAL, enabled: true, discovering: false },
		{ name: 'disabled remote hosts', group: undefined, enabled: false, discovering: false },
		{ name: 'discovery already running', group: SESSION_WORKSPACE_GROUP_REMOTE, enabled: true, discovering: true },
	]) {
		test(`does not start host discovery for ${name}`, () => {
			let requests = 0;
			const picker = createTestablePicker(disposables, providersService, enabled, { restoreFromSessions: false }, undefined, undefined, undefined, {
				isDiscovering: discovering,
				rediscover: async () => { requests++; return true; },
			});
			picker.showPicker(false, document.createElement('button'), group);
			assert.strictEqual(requests, 0);
		});
	}

	test('failed host discovery keeps cached providers and reports the refresh failure', async () => {
		const provider = createMockProvider('agenthost-cached', {
			connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.disconnected),
			remoteAddress: cloudSandboxAddress('cached'),
		});
		providersService.setProviders([provider]);
		const notifications = new class extends TestNotificationService {
			readonly warnings: string[] = [];
			override warn(message: Parameters<TestNotificationService['warn']>[0]) {
				this.warnings.push(String(message));
				return super.warn(message);
			}
		}();
		const picker = createTestPicker(disposables, providersService, undefined, notifications, WorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false, configuration: {} },
			undefined, undefined, undefined, upcastPartial<IAgentHostFilterService>({ isDiscovering: false, rediscover: async () => false }));
		picker.showPicker(false, document.createElement('button'));
		await timeout(0);
		assert.deepStrictEqual({
			providers: providersService.getProviders().map(provider => provider.id),
			warnings: notifications.warnings,
		}, { providers: ['agenthost-cached'], warnings: ['Could not refresh remote hosts. Showing the last known hosts.'] });
	});

	test('keeps the unified remote submenu open when a provider is removed', () => {
		const firstProvider = createMockProvider('agenthost-remote-1', {
			connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.connected),
			remoteAddress: 'ssh:first',
		});
		const secondProvider = createMockProvider('agenthost-remote-2', {
			connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.connected),
			remoteAddress: 'ssh:second',
		});
		providersService.setProviders([firstProvider, secondProvider]);
		let visible = false;
		let showCount = 0;
		let hideCount = 0;
		const updates: Array<readonly IActionListItem<unknown>[]> = [];
		const preserveOpenPanel: boolean[] = [];
		const picker = createTestablePicker(
			disposables, providersService, true, { restoreFromSessions: false }, undefined, undefined, {
			get isVisible() { return visible; },
			show: () => {
				visible = true;
				showCount++;
			},
			hide: () => {
				visible = false;
				hideCount++;
			},
			updateItems: (items, _focusItemId, options) => {
				updates.push(items);
				preserveOpenPanel.push(options?.preserveHover === true);
			},
		},
		);
		picker.showPicker(false, document.createElement('button'));

		providersService.setProviders([secondProvider]);

		const remoteItem = updates[0]?.find(item => item.label === 'Remote');
		const submenu = remoteItem?.submenuActions?.[0];
		assert.deepStrictEqual({
			showCount,
			hideCount,
			updateCount: updates.length,
			preserveOpenPanel,
			remoteActions: submenu instanceof SubmenuAction ? submenu.actions.map(action => action.label) : undefined,
		}, {
			showCount: 1,
			hideCount: 0,
			updateCount: 1,
			preserveOpenPanel: [true],
			remoteActions: ['Manage Provider agenthost-remote-2'],
		});
	});

	test('ignores the retargeted ghost click that follows a touch tap so a single tap does not re-close the picker', () => {
		class ClockPicker extends WorkspacePicker {
			now = 1000;
			protected override _now(): number {
				return this.now;
			}
		}
		providersService.setProviders([createMockProvider('local-1')]);
		let visible = false;
		let showCount = 0;
		let hideCount = 0;
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			undefined,
			ClockPicker,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			upcastPartial<IActionWidgetService>({
				get isVisible() { return visible; },
				show: () => { visible = true; showCount++; },
				hide: () => { visible = false; hideCount++; },
				updateItems: () => { },
			}),
		) as ClockPicker;
		const container = document.createElement('div');
		const popupItem = document.createElement('button');
		const unrelatedButton = document.createElement('button');
		let popupSelectionCount = 0;
		let unrelatedSelectionCount = 0;
		popupItem.addEventListener('click', () => popupSelectionCount++);
		unrelatedButton.addEventListener('click', () => unrelatedSelectionCount++);
		document.body.append(container, popupItem, unrelatedButton);
		disposables.add(toDisposable(() => {
			container.remove();
			popupItem.remove();
			unrelatedButton.remove();
		}));
		picker.renderCategoryTriggers(container, [
			{ label: 'Folder', ariaLabel: 'Choose a folder', icon: Codicon.folder, group: SESSION_WORKSPACE_GROUP_LOCAL },
		]);
		const trigger = container.querySelector<HTMLElement>('.action-label')!;

		// The popup opens before the browser's ghost click, so the click can land on a popup item
		// that replaced the trigger beneath the touch point.
		picker.now = 1000;
		trigger.dispatchEvent(Object.assign(new CustomEvent(touch.EventType.Tap, { bubbles: true, cancelable: true }), { pageX: 100, pageY: 100 }));
		picker.now = 1100;
		unrelatedButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 200, clientY: 200, detail: 1 }));
		picker.now = 1200;
		popupItem.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 100, clientY: 100, detail: 1 }));
		const afterTapAndGhostClick = { visible, showCount, hideCount, popupSelectionCount, unrelatedSelectionCount };

		// A deliberate mouse click (no preceding tap) after the guard window still toggles it closed.
		picker.now = 5000;
		trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		const afterDeliberateClick = { visible, showCount, hideCount };

		assert.deepStrictEqual({ afterTapAndGhostClick, afterDeliberateClick }, {
			afterTapAndGhostClick: { visible: true, showCount: 1, hideCount: 0, popupSelectionCount: 0, unrelatedSelectionCount: 1 },
			afterDeliberateClick: { visible: false, showCount: 1, hideCount: 1 },
		});
	});

	test('keeps the unified remote submenu open when session types change while open', () => {
		const onDidChangeSessionTypes = disposables.add(new Emitter<void>());
		const provider = createMockProvider('agenthost-remote-1', {
			connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.connected),
			remoteAddress: 'ssh:host',
			onDidChangeSessionTypes: onDidChangeSessionTypes.event,
		});
		providersService.setProviders([provider]);
		let visible = false;
		let showCount = 0;
		let hideCount = 0;
		const updates: Array<readonly IActionListItem<unknown>[]> = [];
		const preserveOpenPanel: boolean[] = [];
		const picker = createTestablePicker(
			disposables, providersService, true, { restoreFromSessions: false }, undefined, undefined, {
			get isVisible() { return visible; },
			show: () => {
				visible = true;
				showCount++;
			},
			hide: () => {
				visible = false;
				hideCount++;
			},
			updateItems: (items, _focusItemId, options) => {
				updates.push(items);
				preserveOpenPanel.push(options?.preserveHover === true);
			},
		},
		);
		picker.showPicker(false, document.createElement('button'));

		onDidChangeSessionTypes.fire();

		const remoteItem = updates[0]?.find(item => item.label === 'Remote');
		assert.deepStrictEqual({
			showCount,
			hideCount,
			updateCount: updates.length,
			preserveOpenPanel,
			hasRemoteSubmenu: !!remoteItem?.submenuActions?.length,
		}, {
			showCount: 1,
			hideCount: 0,
			updateCount: 1,
			preserveOpenPanel: [true],
			hasRemoteSubmenu: true,
		});
	});

	test('keeps the unified remote submenu open when dev container availability changes while open', async () => {
		const onDidChangeDevContainerAvailability = disposables.add(new Emitter<void>());
		const provider = createMockProvider('agenthost-remote-1', {
			connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.connected),
			remoteAddress: 'ssh:host',
			onDidChangeDevContainerAvailability: onDidChangeDevContainerAvailability.event,
		});
		providersService.setProviders([provider]);
		let visible = false;
		let showCount = 0;
		let hideCount = 0;
		const updates: Array<readonly IActionListItem<unknown>[]> = [];
		const preserveOpenPanel: boolean[] = [];
		const storage = disposables.add(new TestStorageService());
		const workspacesService = upcastPartial<IWorkspacesService>({
			onDidChangeRecentlyOpened: Event.None,
			getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
		});
		const recentWorkspacesService = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);
		const picker = createTestPicker(
			disposables, providersService, storage, undefined, TestablePicker,
			undefined, workspacesService, recentWorkspacesService, { restoreFromSessions: false }, undefined, upcastPartial<IActionWidgetService>({
				get isVisible() { return visible; },
				show: () => {
					visible = true;
					showCount++;
				},
				hide: () => {
					visible = false;
					hideCount++;
				},
				updateItems: (items, _focusItemId, options) => {
					updates.push(items);
					preserveOpenPanel.push(options?.preserveHover === true);
				},
			}),
		);
		picker.showPicker(false, document.createElement('button'));

		onDidChangeDevContainerAvailability.fire();
		await timeout(80);

		const remoteItem = updates[0]?.find(item => item.label === 'Remote');
		assert.deepStrictEqual({
			showCount,
			hideCount,
			updateCount: updates.length,
			preserveOpenPanel,
			hasRemoteSubmenu: !!remoteItem?.submenuActions?.length,
		}, {
			showCount: 1,
			hideCount: 0,
			updateCount: 1,
			preserveOpenPanel: [true],
			hasRemoteSubmenu: true,
		});
	});

	test('offers six gated samples and selecting one only selects a required-container workspace', async () => {
		let availabilityChecks = 0;
		providersService.setProviders([{
			...createMockProvider('local-agent-host', {
				group: SESSION_WORKSPACE_GROUP_LOCAL,
				isDevContainerWorkspaceAvailable: async () => { availabilityChecks++; return true; },
			}),
			supportsLocalWorkspaces: true,
		}]);
		const create = (enabled: boolean, hidden = false, overrides: Record<string, boolean> = {}) => createTestPicker(
			disposables, providersService, undefined, undefined, TestablePicker, undefined, undefined, undefined,
			{
				restoreFromSessions: false,
				configuration: {
					[DevContainerSamplesEnabledSettingId]: enabled,
					[DevContainerAgentHostEnabledSettingId]: true,
					'chat.disableAIFeatures': hidden,
					...overrides,
				},
			},
		) as TestablePicker;
		const label = 'Dev Container Sample';
		const picker = create(true);
		const submenu = picker.getItems().find(item => item.label === label)?.submenuActions?.[0];
		const modes: boolean[] = [];
		disposables.add(picker.onDidSelectWorkspaceMode(event => modes.push(event.preferDevContainer)));
		await picker.selectSubmenu(label, 'Node.js');
		assert.deepStrictEqual({
			disabled: create(false).getItemLabels().includes(label),
			hidden: create(true, true).getItemLabels().includes(label),
			containersDisabled: create(true, false, { [DevContainerAgentHostEnabledSettingId]: false }).getItemLabels().includes(label),
			remoteHostsDisabled: create(true, false, { [RemoteAgentHostsEnabledSettingId]: false }).getItemLabels().includes(label),
			samples: submenu instanceof SubmenuAction ? submenu.actions.map(action => action.label) : [],
			selected: picker.selectedResolved?.workspace.uri.toString(),
			modes,
			availabilityChecks,
		}, {
			disabled: false,
			hidden: false,
			containersDisabled: false,
			remoteHostsDisabled: false,
			samples: ['Go', '.NET', 'Node.js', 'PHP', 'Python', 'Rust'],
			selected: devContainerSampleUri(devContainerSamples[2]).toString(),
			modes: [true],
			availabilityChecks: 0,
		});
	});

	test('offers Dev Container execution from a local folder submenu and updates the trigger label', async () => {
		const folderUri = URI.file('/agent-host/project');
		const unavailableFolderUri = URI.file('/agent-host/without-config');
		const provider = createMockProvider('local-agent-host', {
			group: SESSION_WORKSPACE_GROUP_LOCAL,
			isDevContainerWorkspaceAvailable: async workspaceUri => extUri.isEqual(workspaceUri, folderUri),
		});
		providersService.setProviders([provider]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: folderUri, providerId: provider.id, checked: false },
			{ uri: unavailableFolderUri, providerId: provider.id, checked: false },
		]);
		const recentWorkspacesService = await createResolvedRecentWorkspacesService(disposables, storage, providersService, {
			getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
			onDidChangeRecentlyOpened: Event.None,
		} as unknown as IWorkspacesService);
		const picker = createTestPicker(
			disposables,
			providersService,
			storage,
			undefined,
			TestablePicker,
			undefined,
			undefined,
			recentWorkspacesService,
			{ restoreFromSessions: false },
		) as TestablePicker;
		const container = document.createElement('div');
		picker.render(container);
		const selectedModes: Array<{ readonly folderUri: string; readonly preferDevContainer: boolean }> = [];
		disposables.add(picker.onDidSelectWorkspaceMode(mode => selectedModes.push({
			folderUri: mode.folderUri.toString(),
			preferDevContainer: mode.preferDevContainer,
		})));

		picker.getItems();
		await timeout(0);
		const initialFolderItem = picker.getItems().find(item => item.label === 'agent-host/project');
		const initialSubmenu = initialFolderItem?.submenuActions?.[0];
		await picker.selectSubmenu('agent-host/project', 'Use Dev Container');

		const devContainerFolderItem = picker.getItems().find(item => item.label === 'agent-host/project');
		const devContainerSubmenu = devContainerFolderItem?.submenuActions?.[0];
		const devContainerLabel = container.querySelector('.sessions-chat-dropdown-label')?.textContent;
		const devContainerAriaLabel = container.querySelector('.action-label')?.getAttribute('aria-label');
		await picker.selectSubmenu('agent-host/project', 'Use This Computer');

		assert.deepStrictEqual({
			stableItemIds: [initialFolderItem?.item?.id, devContainerFolderItem?.item?.id],
			initialSubmenu: initialSubmenu instanceof SubmenuAction ? initialSubmenu.actions.map(action => ({
				label: action.label,
				tooltip: action.tooltip,
				checked: action.checked,
			})) : undefined,
			devContainerSubmenu: devContainerSubmenu instanceof SubmenuAction ? devContainerSubmenu.actions.map(action => ({
				label: action.label,
				checked: action.checked,
			})) : undefined,
			unavailableFolderHasSubmenu: picker.getItems().find(item => item.label === 'agent-host/without-config')?.submenuActions !== undefined,
			selectedModes,
			devContainerLabel,
			devContainerAriaLabel,
			triggerLabel: container.querySelector('.sessions-chat-dropdown-label')?.textContent,
			triggerAriaLabel: container.querySelector('.action-label')?.getAttribute('aria-label'),
		}, {
			stableItemIds: [
				'workspacePicker.workspace.0',
				'workspacePicker.workspace.0',
			],
			initialSubmenu: [
				{ label: 'Use This Computer', tooltip: '', checked: true },
				{ label: 'Use Dev Container', tooltip: '', checked: false },
			],
			devContainerSubmenu: [
				{ label: 'Use This Computer', checked: false },
				{ label: 'Use Dev Container', checked: true },
			],
			unavailableFolderHasSubmenu: false,
			selectedModes: [
				{ folderUri: folderUri.toString(), preferDevContainer: true },
				{ folderUri: folderUri.toString(), preferDevContainer: false },
			],
			devContainerLabel: 'agent-host/project - Dev Container',
			devContainerAriaLabel: 'New session in agent-host/project - Dev Container',
			triggerLabel: 'agent-host/project',
			triggerAriaLabel: 'New session in agent-host/project',
		});
	});

	test('offers Dev Container execution through a capable provider when the recent provider differs', async () => {
		const folderUri = URI.file('/agent-host/project');
		const agentHostProvider = createMockProvider('local-agent-host', {
			group: SESSION_WORKSPACE_GROUP_LOCAL,
			isDevContainerWorkspaceAvailable: async workspaceUri => extUri.isEqual(workspaceUri, folderUri),
		});
		const recentProvider = {
			...createMockProvider('default-copilot'),
			resolveWorkspace: (uri: URI) => agentHostProvider.resolveWorkspace(uri),
		};
		providersService.setProviders([recentProvider, agentHostProvider]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: folderUri, providerId: recentProvider.id, checked: false }]);
		const picker = createTestablePicker(disposables, providersService, true, { restoreFromSessions: false }, undefined, storage);

		picker.getItems();
		await timeout(0);
		const folderItem = picker.getItems().find(item => item.label === 'agent-host/project');
		const submenu = folderItem?.submenuActions?.[0];

		assert.deepStrictEqual({
			providerId: folderItem?.item?.providerId,
			submenu: submenu instanceof SubmenuAction ? submenu.actions.map(action => action.label) : undefined,
		}, {
			providerId: recentProvider.id,
			submenu: ['Use This Computer', 'Use Dev Container'],
		});
	});

	for (const address of ['ssh:server', 'tunnel:server', 'wsl:Ubuntu']) {
		test(`offers Dev Container execution on ${address} in the unified picker`, async () => {
			const folderUri = URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/remote/project' });
			const status = observableValue('connectionStatus', RemoteAgentHostConnectionStatus.connected);
			const provider = createMockProvider('agenthost-remote-1', {
				group: SESSION_WORKSPACE_GROUP_REMOTE,
				connectionStatus: status,
				remoteAddress: address,
				browseActions: [makeBrowseAction('agenthost-remote-1', SESSION_WORKSPACE_GROUP_REMOTE)],
				isDevContainerWorkspaceAvailable: async workspaceUri => extUri.isEqual(workspaceUri, folderUri),
			});
			providersService.setProviders([provider]);
			const storage = disposables.add(new TestStorageService());
			seedStorage(storage, [{ uri: folderUri, providerId: provider.id, checked: false }]);
			const picker = createTestablePicker(disposables, providersService, true, { restoreFromSessions: false }, undefined, storage);
			const container = document.createElement('div');
			picker.render(container);
			const selectedModes: boolean[] = [];
			disposables.add(picker.onDidSelectWorkspaceMode(mode => selectedModes.push(mode.preferDevContainer)));
			picker.getItems();
			await timeout(0);

			const selectMode = (label: string) => picker.selectSubmenu('remote/project', label);
			await selectMode('Use Dev Container');
			const selected = {
				providerId: picker.selectedResolved?.providerId,
				label: container.querySelector('.sessions-chat-dropdown-label')?.textContent,
			};
			await selectMode('Use Remote Host');

			assert.deepStrictEqual({
				selected,
				selectedModes,
				label: container.querySelector('.sessions-chat-dropdown-label')?.textContent,
			}, {
				selected: { providerId: provider.id, label: 'remote/project - Dev Container' },
				selectedModes: [true, false],
				label: 'remote/project',
			});
		});
	}

	test('caches Dev Container availability across picker opens and invalidates when connector availability changes', async () => {
		const folderUri = URI.file('/agent-host/project');
		let available = true;
		let availabilityChecks = 0;
		const onDidChangeDevContainerAvailability = disposables.add(new Emitter<void>());
		const provider = createMockProvider('local-agent-host', {
			group: SESSION_WORKSPACE_GROUP_LOCAL,
			onDidChangeDevContainerAvailability: onDidChangeDevContainerAvailability.event,
			isDevContainerWorkspaceAvailable: async () => {
				availabilityChecks++;
				return available;
			},
		});
		providersService.setProviders([provider]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: folderUri, providerId: provider.id, checked: false }]);
		const picker = createTestablePicker(disposables, providersService, true, { restoreFromSessions: false }, undefined, storage);
		const container = document.createElement('div');
		picker.render(container);

		picker.showPicker();
		await timeout(0);
		const initiallyAvailable = picker.getItems().find(item => item.label === 'agent-host/project')?.submenuActions !== undefined;
		available = false;
		picker.showPicker();
		picker.showPicker();
		await timeout(0);
		const availableAfterReopen = picker.getItems().find(item => item.label === 'agent-host/project')?.submenuActions !== undefined;
		onDidChangeDevContainerAvailability.fire();
		picker.getItems();
		await timeout(0);
		const availableAfterConnectorChange = picker.getItems().find(item => item.label === 'agent-host/project')?.submenuActions !== undefined;

		assert.deepStrictEqual({
			availabilityChecks,
			initiallyAvailable,
			availableAfterReopen,
			availableAfterConnectorChange,
		}, {
			availabilityChecks: 2,
			initiallyAvailable: true,
			availableAfterReopen: true,
			availableAfterConnectorChange: false,
		});
	});

	test('limits concurrent Dev Container availability checks', async () => {
		let activeChecks = 0;
		let maximumActiveChecks = 0;
		let availabilityChecks = 0;
		const pendingChecks: Array<() => void> = [];
		const provider = createMockProvider('local-agent-host', {
			group: SESSION_WORKSPACE_GROUP_LOCAL,
			isDevContainerWorkspaceAvailable: async () => {
				availabilityChecks++;
				activeChecks++;
				maximumActiveChecks = Math.max(maximumActiveChecks, activeChecks);
				await new Promise<void>(resolve => pendingChecks.push(resolve));
				activeChecks--;
				return false;
			},
		});
		providersService.setProviders([provider]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, Array.from({ length: 8 }, (_, index) => ({
			uri: URI.file(`/agent-host/project-${index}`),
			providerId: provider.id,
			checked: false,
		})));
		const picker = createTestablePicker(disposables, providersService, true, { restoreFromSessions: false }, undefined, storage);

		picker.getItems();
		const initiallyStarted = availabilityChecks;
		pendingChecks.splice(0).forEach(resolve => resolve());
		await timeout(0);
		const eventuallyStarted = availabilityChecks;
		pendingChecks.splice(0).forEach(resolve => resolve());
		await timeout(0);

		assert.deepStrictEqual({
			initiallyStarted,
			eventuallyStarted,
			maximumActiveChecks,
			activeChecks,
		}, {
			initiallyStarted: 4,
			eventuallyStarted: 8,
			maximumActiveChecks: 4,
			activeChecks: 0,
		});
	});

	test('only checks Dev Container availability for displayed or matching workspaces', async () => {
		const checked: string[] = [];
		const provider = createMockProvider('local-agent-host', {
			group: SESSION_WORKSPACE_GROUP_LOCAL,
			isDevContainerWorkspaceAvailable: async uri => {
				checked.push(uri.path);
				return false;
			},
		});
		providersService.setProviders([provider]);
		const picker = createTestablePicker(disposables, providersService, true, { restoreFromSessions: false });
		picker.setRecentWorkspaces(Array.from({ length: 100 }, (_, index) => ({
			providerId: provider.id,
			workspace: provider.resolveWorkspace(URI.file(`/agent-host/project-${index}`))!,
		})));
		picker.getItems();
		await timeout(0);
		const initial = [...checked];
		picker.getItemsForFilter('project-99');
		await timeout(0);
		assert.deepStrictEqual({ initial, searched: checked.slice(initial.length) }, {
			initial: Array.from({ length: 10 }, (_, index) => `/agent-host/project-${index}`),
			searched: ['/agent-host/project-99'],
		});
	});

	test('restore picks checked entry even when remote is disconnected (before grace period)', () => {
		// Restore is honored synchronously: the picker shows the checked entry
		// while we wait to see if the connection comes up. The grace-period
		// fallback (covered in a separate test) only fires later.
		const remoteStatus = observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.disconnected);
		const remoteProvider = createMockProvider('agenthost-remote-1', { connectionStatus: remoteStatus });
		const localProvider = createMockProvider('local-1');

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/remote/project'), providerId: 'agenthost-remote-1', checked: true },
			{ uri: URI.file('/local/project'), providerId: 'local-1', checked: false },
		]);

		providersService.setProviders([remoteProvider, localProvider]);
		const picker = createTestPicker(disposables, providersService, storage);

		assert.deepStrictEqual({
			providerId: picker.selectedResolved?.providerId,
			source: picker.preselectionSource,
			origin: picker.selectionSnapshot.origin,
		}, {
			providerId: 'agenthost-remote-1',
			source: NewSessionWorkspacePreselectionSource.CheckedWorkspace,
			origin: WorkspaceSelectionOrigin.CheckedWorkspace,
		});
	});

	test('restore prioritizes the sessions\' own history over VS Code\'s global recents', async () => {
		const localProvider = createMockProvider('local-1');
		providersService.setProviders([localProvider]);

		const ownUri = URI.file('/local/own-project');
		const globalUri = URI.file('/local/global-only-project');

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: ownUri, providerId: 'local-1', checked: false }]);

		const workspacesService = { getRecentlyOpened: async () => ({ workspaces: [{ folderUri: globalUri }], files: [] }), onDidChangeRecentlyOpened: Event.None } as unknown as IWorkspacesService;
		const recentWorkspacesService = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);

		// Sanity: the merged (display) list includes both entries...
		assert.deepStrictEqual(
			recentWorkspacesService.getRecentWorkspaces().map(r => r.workspace.uri.toString()),
			[ownUri.toString(), globalUri.toString()],
		);
		// ...but the own-only query used for restoration excludes the global one.
		assert.deepStrictEqual(
			recentWorkspacesService.getRecentWorkspaces(false).map(r => r.workspace.uri.toString()),
			[ownUri.toString()],
		);

		const picker = createTestPicker(disposables, providersService, storage, undefined, undefined, undefined, workspacesService, recentWorkspacesService);

		assert.deepStrictEqual({
			folderUri: picker.selectedFolderUri?.toString(),
			source: picker.preselectionSource,
			origin: picker.selectionSnapshot.origin,
			recentSources: recentWorkspacesService.getRecentWorkspaces().map(recent => recent.source),
		}, {
			folderUri: ownUri.toString(),
			source: NewSessionWorkspacePreselectionSource.RecentWorkspace,
			origin: WorkspaceSelectionOrigin.AgentsRecent,
			recentSources: ['agents', 'vscode'],
		});
	});

	test('appends removable workspaces from eligible sessions after recent workspaces', async () => {
		let sessions: ISession[] = [];
		const provider = createMockProvider('local-1', { getSessions: () => sessions });
		providersService.setProviders([provider]);

		const agentsRecent = URI.file('/local/agents-recent');
		const vscodeRecent = URI.file('/local/vscode-recent');
		const sessionOnlyFirst = URI.file('/local/session-only-first');
		const sessionOnlySecond = URI.file('/local/session-only-second');
		const worktree = URI.file('/local/session-project.worktrees/feature');
		const worktreeProject = URI.file('/local/session-project');
		const archived = observableValue('archived', true);
		sessions = [
			createMockSession(provider, agentsRecent, 5),
			createMockSession(provider, sessionOnlyFirst, 4),
			createMockSession(provider, sessionOnlySecond, 3),
			createMockSession(provider, sessionOnlyFirst, 2),
			createMockSession(provider, worktree, 1, { workTreeUri: worktree, repositoryUri: worktreeProject }),
			...Array.from({ length: 16 }, (_, index) => createMockSession(provider, URI.file('/local/archived'), 30 + index, { isArchived: true })),
			createMockSession(provider, URI.file('/local/external'), 60, { isExternal: true }),
			createMockSession(provider, URI.file('/local/mixed'), 62, { isArchived: true }),
			createMockSession(provider, URI.file('/local/mixed'), 61, { isExternal: true }),
			createMockSession(provider, sessionOnlyFirst, 64, { isArchived: true }),
			createMockSession(provider, sessionOnlySecond, 63, { isExternal: true }),
			{ ...createMockSession(provider, URI.file('/local/changing'), 65), isArchived: archived },
			createMockSession(provider, URI.file('/local/archived-project.worktrees/feature'), 66, {
				isArchived: true, workTreeUri: URI.file('/local/archived-project.worktrees/feature'), repositoryUri: URI.file('/local/archived-project'),
			}),
		];

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: agentsRecent, providerId: provider.id, checked: false }]);
		const workspacesService = {
			getRecentlyOpened: async () => ({ workspaces: [{ folderUri: vscodeRecent }], files: [] }),
			onDidChangeRecentlyOpened: Event.None,
		} as unknown as IWorkspacesService;
		const recentWorkspacesService = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);
		const picker = createTestPicker(
			disposables,
			providersService,
			storage,
			undefined,
			DispatchingWorkspacePicker,
			undefined,
			workspacesService,
			recentWorkspacesService,
		) as DispatchingWorkspacePicker;

		assert.deepStrictEqual(
			picker.getItems()
				.flatMap(entry => entry.item?.folderUri
					? [{ uri: entry.item.folderUri.toString(), removable: !!entry.onRemove }]
					: []),
			[
				{ uri: agentsRecent.toString(), removable: true },
				{ uri: vscodeRecent.toString(), removable: true },
				{ uri: sessionOnlyFirst.toString(), removable: true },
				{ uri: sessionOnlySecond.toString(), removable: true },
				{ uri: worktreeProject.toString(), removable: true },
			],
		);
		archived.set(false, undefined);
		assert.deepStrictEqual(
			picker.getItems().flatMap(entry => entry.item?.folderUri ? [entry.item.folderUri.toString()] : []),
			[agentsRecent, vscodeRecent, URI.file('/local/changing'), sessionOnlyFirst, sessionOnlySecond, worktreeProject].map(uri => uri.toString()),
		);
	});

	test('dismisses provider workspaces across refresh and reload until a new session is sent', async () => {
		let sessions: ISession[] = [];
		const sessionsChanged = disposables.add(new Emitter<ISessionChangeEvent>());
		const provider = createMockProvider('local-1', { getSessions: () => sessions, onDidChangeSessions: sessionsChanged.event });
		providersService.setProviders([provider]);
		const folderUri = URI.file('/local/session-workspace');
		const worktree = URI.file('/local/session-workspace.worktrees/feature');
		sessions = [
			createMockSession(provider, folderUri, 1),
			createMockSession(provider, worktree, 2, { workTreeUri: worktree, repositoryUri: folderUri }),
		];
		const storage = disposables.add(new TestStorageService());
		const workspacesService = upcastPartial<IWorkspacesService>({
			getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
			onDidChangeRecentlyOpened: Event.None,
			removeRecentlyOpened: async () => { },
		});
		const createPicker = async () => {
			const store = disposables.add(new DisposableStore());
			const recents = await createResolvedRecentWorkspacesService(store, storage, providersService, workspacesService);
			const picker = createTestPicker(store, providersService, storage, undefined, DispatchingWorkspacePicker, undefined, workspacesService, recents) as DispatchingWorkspacePicker;
			await picker.whenWorkspaceRestored(CancellationToken.None);
			return { picker, recents, store };
		};
		const workspaceUris = (picker: DispatchingWorkspacePicker) => picker.getItems().flatMap(entry => entry.item?.folderUri ? [entry.item.folderUri.toString()] : []);
		const initial = await createPicker();
		const item = initial.picker.getItems().find(entry => extUri.isEqual(entry.item?.folderUri, folderUri));
		assert.ok(item?.onRemove);
		await item.onRemove();
		sessions = [...sessions, createMockSession(provider, folderUri, 3)];
		sessionsChanged.fire({ added: [sessions[2]], removed: [], changed: [] });
		await timeout(0);
		const afterRefresh = workspaceUris(initial.picker);
		initial.store.dispose();
		const reloaded = await createPicker();
		const afterReload = { uris: workspaceUris(reloaded.picker), selected: reloaded.picker.selectedFolderUri };
		reloaded.picker.setSelectedWorkspace(folderUri);
		const afterBrowse = workspaceUris(reloaded.picker);
		reloaded.recents.restoreDismissedWorkspace(folderUri);
		const afterSend = workspaceUris(reloaded.picker);
		reloaded.store.dispose();
		const restored = await createPicker();
		assert.deepStrictEqual({ afterRefresh, afterReload, afterBrowse, afterSend, afterNextReload: workspaceUris(restored.picker) }, {
			afterRefresh: [],
			afterReload: { uris: [], selected: undefined },
			afterBrowse: [],
			afterSend: [folderUri.toString()],
			afterNextReload: [folderUri.toString()],
		});
	});

	test('automatic selection skips archived and external sessions before limiting recent sessions', async () => {
		let sessions: ISession[] = [];
		const provider = createMockProvider('local-1', { getSessions: () => sessions });
		providersService.setProviders([provider]);
		const folderUri = URI.file('/local/eligible');
		sessions = [
			createMockSession(provider, folderUri, 1),
			...Array.from({ length: 16 }, (_, index) => createMockSession(provider, URI.file('/local/archived'), index + 2, { isArchived: true })),
			...Array.from({ length: 16 }, (_, index) => createMockSession(provider, URI.file('/local/external'), index + 20, { isExternal: true })),
		];
		const picker = createTestPicker(disposables, providersService);
		await picker.whenWorkspaceRestored(CancellationToken.None);
		assert.deepStrictEqual({ folderUri: picker.selectedFolderUri, source: picker.preselectionSource }, {
			folderUri, source: NewSessionWorkspacePreselectionSource.ExistingSessions,
		});
	});

	test('restore selects the most recent VS Code workspace when own history is empty', async () => {
		const localProvider = createMockProvider('local-1');
		providersService.setProviders([localProvider]);

		const mostRecentGlobalUri = URI.file('/local/most-recent-global-project');
		const olderGlobalUri = URI.file('/local/older-global-project');
		const storage = disposables.add(new TestStorageService());

		const workspacesService = {
			getRecentlyOpened: async () => ({
				workspaces: [{ folderUri: mostRecentGlobalUri }, { folderUri: olderGlobalUri }],
				files: [],
			}),
			onDidChangeRecentlyOpened: Event.None,
		} as unknown as IWorkspacesService;
		const recentWorkspacesService = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);

		const picker = createTestPicker(disposables, providersService, storage, undefined, undefined, undefined, workspacesService, recentWorkspacesService);

		assert.deepStrictEqual({
			folderUri: picker.selectedFolderUri?.toString(),
			origin: picker.selectionSnapshot.origin,
		}, {
			folderUri: mostRecentGlobalUri.toString(),
			origin: WorkspaceSelectionOrigin.VSCodeRecent,
		});
	});

	test('restore selects a VS Code recent that finishes loading after picker creation', async () => {
		const localProvider = createMockProvider('local-1');
		providersService.setProviders([localProvider]);

		const globalUri = URI.file('/local/global-project');
		const recentlyOpened = new DeferredPromise<Awaited<ReturnType<IWorkspacesService['getRecentlyOpened']>>>();
		const workspacesService = {
			getRecentlyOpened: () => recentlyOpened.p,
			onDidChangeRecentlyOpened: Event.None,
		} as unknown as IWorkspacesService;
		const picker = createTestPicker(disposables, providersService, undefined, undefined, undefined, undefined, workspacesService);

		const initialSelection = picker.selectionSnapshot;
		await recentlyOpened.complete({ workspaces: [{ folderUri: globalUri }], files: [] });
		await timeout(0);

		assert.deepStrictEqual({
			initial: [initialSelection.folderUri, initialSelection.state, initialSelection.historyState],
			loaded: [picker.selectedFolderUri?.toString(), picker.selectionSnapshot.state, picker.selectionSnapshot.historyState, picker.selectionSnapshot.origin],
		}, {
			initial: [undefined, 'none', 'loading'],
			loaded: [globalUri.toString(), 'selected', 'loaded', WorkspaceSelectionOrigin.VSCodeRecent],
		});
	});

	test('late VS Code recents do not override an explicit workspace selection', async () => {
		const localProvider = createMockProvider('local-1');
		providersService.setProviders([localProvider]);

		const selectedUri = URI.file('/local/selected-project');
		const globalUri = URI.file('/local/global-project');
		const recentlyOpened = new DeferredPromise<Awaited<ReturnType<IWorkspacesService['getRecentlyOpened']>>>();
		const workspacesService = {
			getRecentlyOpened: () => recentlyOpened.p,
			onDidChangeRecentlyOpened: Event.None,
		} as unknown as IWorkspacesService;
		const picker = createTestPicker(disposables, providersService, undefined, undefined, undefined, undefined, workspacesService);
		picker.setSelectedWorkspace(selectedUri, { fireEvent: false, origin: WorkspaceSelectionOrigin.WindowOpen });

		await recentlyOpened.complete({ workspaces: [{ folderUri: globalUri }], files: [] });
		await timeout(0);

		assert.deepStrictEqual({
			folderUri: picker.selectedFolderUri?.toString(),
			origin: picker.selectionSnapshot.origin,
			history: picker.selectionSnapshot.historyState,
		}, {
			folderUri: selectedUri.toString(),
			origin: WorkspaceSelectionOrigin.WindowOpen,
			history: 'loaded',
		});
	});

	for (const hasRecentWorkspace of [false, true]) {
		test(`waits for workspace history before allowing a Chat fallback (has workspace: ${hasRecentWorkspace})`, async () => {
			providersService.setProviders([createMockProvider('local-1')]);
			const folderUri = URI.file('/local/from-history');
			const recentlyOpened = new DeferredPromise<Awaited<ReturnType<IWorkspacesService['getRecentlyOpened']>>>();
			const workspacesService = upcastPartial<IWorkspacesService>({
				getRecentlyOpened: () => recentlyOpened.p,
				onDidChangeRecentlyOpened: Event.None,
			});
			const picker = createTestPicker(disposables, providersService, undefined, undefined, undefined, undefined, workspacesService);
			let settled = false;
			const restoring = picker.whenWorkspaceRestored(CancellationToken.None).then(success => {
				settled = true;
				return success;
			});
			await timeout(0);
			const beforeHistory = settled;

			await recentlyOpened.complete({ workspaces: hasRecentWorkspace ? [{ folderUri }] : [], files: [] });
			const restoredSuccessfully = await restoring;

			assert.deepStrictEqual({
				beforeHistory,
				settled,
				restoredSuccessfully,
				selected: picker.selectedFolderUri?.toString(),
			}, {
				beforeHistory: false,
				settled: true,
				restoredSuccessfully: true,
				selected: hasRecentWorkspace ? folderUri.toString() : undefined,
			});
		});
	}

	test('waits for a replacement session-workspace lookup before allowing a Chat fallback', async () => {
		const sessionsChanged = disposables.add(new Emitter<ISessionChangeEvent>());
		let sessions: ISession[] = [];
		const provider = createMockProvider('local-1', {
			getSessions: () => sessions,
			onDidChangeSessions: sessionsChanged.event,
		});
		const folderUri = URI.file('/local/from-session');
		sessions = [createMockSession(provider, folderUri, 1)];
		providersService.setProviders([provider]);
		const storage = disposables.add(new TestStorageService());
		const workspacesService = upcastPartial<IWorkspacesService>({
			getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
			onDidChangeRecentlyOpened: Event.None,
		});
		const recents = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);
		const firstLookup = new DeferredPromise<boolean>();
		const latestLookup = new DeferredPromise<boolean>();
		let lookups = 0;
		const fileService = upcastPartial<IFileService>({
			hasProvider: () => true,
			exists: () => lookups++ === 0 ? firstLookup.p : latestLookup.p,
		});
		const picker = createTestPicker(disposables, providersService, storage, undefined, undefined, undefined, workspacesService, recents, undefined, fileService);
		let settled = false;
		const restoring = picker.whenWorkspaceRestored(CancellationToken.None).then(success => {
			settled = true;
			return success;
		});
		await timeout(0);

		sessionsChanged.fire({ added: [], removed: [], changed: sessions });
		await timeout(0);
		const afterReplacement = settled;
		await latestLookup.complete(true);
		const restoredSuccessfully = await restoring;
		await firstLookup.complete(false);

		assert.deepStrictEqual({ afterReplacement, settled, restoredSuccessfully, selected: picker.selectedFolderUri?.toString() }, {
			afterReplacement: false,
			settled: true,
			restoredSuccessfully: true,
			selected: folderUri.toString(),
		});
	});

	test('cancels waiting for workspace history', async () => {
		const recentlyOpened = new DeferredPromise<Awaited<ReturnType<IWorkspacesService['getRecentlyOpened']>>>();
		const workspacesService = upcastPartial<IWorkspacesService>({
			getRecentlyOpened: () => recentlyOpened.p,
			onDidChangeRecentlyOpened: Event.None,
		});
		const picker = createTestPicker(disposables, providersService, undefined, undefined, undefined, undefined, workspacesService);
		const cancellation = disposables.add(new CancellationTokenSource());
		const restoring = picker.whenWorkspaceRestored(cancellation.token);
		cancellation.cancel();

		await assert.rejects(restoring, CancellationError);
		await recentlyOpened.complete({ workspaces: [], files: [] });
	});

	test('restore chooses the most frequent workspace among the 15 most recent sessions', async () => {
		let sessions: ISession[] = [];
		const provider = createMockProvider('local-1', { getSessions: () => sessions });
		providersService.setProviders([provider]);

		const mostFrequentRecent = URI.file('/local/recent-a');
		const mostFrequentOverall = URI.file('/local/older-b');
		const recentFolders = [
			mostFrequentRecent,
			mostFrequentOverall,
			mostFrequentRecent,
			URI.file('/local/recent-c'),
			mostFrequentRecent,
			mostFrequentOverall,
			URI.file('/local/recent-d'),
			URI.file('/local/recent-e'),
			URI.file('/local/recent-f'),
			URI.file('/local/recent-g'),
			URI.file('/local/recent-h'),
			URI.file('/local/recent-i'),
			URI.file('/local/recent-j'),
			URI.file('/local/recent-k'),
			URI.file('/local/recent-l'),
		];
		const recentSessions = recentFolders.map((folderUri, index) => createMockSession(provider, folderUri, 100 - index));
		const olderSessions = Array.from({ length: 10 }, (_, index) => createMockSession(provider, mostFrequentOverall, 50 - index));
		sessions = [...olderSessions, ...recentSessions];

		const picker = createTestPicker(disposables, providersService);
		await timeout(0);

		assert.deepStrictEqual({
			folderUri: picker.selectedFolderUri?.toString(),
			source: picker.preselectionSource,
		}, {
			folderUri: mostFrequentRecent.toString(),
			source: NewSessionWorkspacePreselectionSource.ExistingSessions,
		});
	});

	test('restore skips missing session workspaces in frequency order', async () => {
		let sessions: ISession[] = [];
		const provider = createMockProvider('local-1', { getSessions: () => sessions });
		providersService.setProviders([provider]);
		const missing = URI.file('/local/missing');
		const existing = URI.file('/local/existing');
		sessions = [
			createMockSession(provider, missing, 5),
			createMockSession(provider, existing, 4),
			createMockSession(provider, missing, 3),
			createMockSession(provider, existing, 2),
			createMockSession(provider, missing, 1),
		];
		const checked: string[] = [];
		const fileService = upcastPartial<IFileService>({
			onDidChangeFileSystemProviderRegistrations: Event.None,
			createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: Event.None, dispose: () => { } }),
			hasProvider: () => true,
			exists: async resource => {
				checked.push(resource.toString());
				return extUri.isEqual(resource, existing);
			},
		});

		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			fileService,
		);
		await timeout(0);

		assert.deepStrictEqual({
			checked: [...new Set(checked)],
			folderUri: picker.selectedFolderUri?.toString(),
			source: picker.preselectionSource,
		}, {
			checked: [missing.toString(), existing.toString()],
			folderUri: existing.toString(),
			source: NewSessionWorkspacePreselectionSource.ExistingSessions,
		});
	});

	test('restore excludes pending and resolved worktree sessions using session metadata', async () => {
		let sessions: ISession[] = [];
		const provider = createMockProvider('local-1', { getSessions: () => sessions });
		providersService.setProviders([provider]);
		const pendingCheckout = URI.file('/local/pending-checkout');
		const resolvedWorktree = URI.file('/local/feature-checkout');
		const regularWorkspace = URI.file('/local/regular');
		sessions = [
			createMockSession(provider, pendingCheckout, 7, { worktreePending: true }),
			createMockSession(provider, pendingCheckout, 6, { worktreePending: true }),
			createMockSession(provider, pendingCheckout, 5, { worktreePending: true }),
			createMockSession(provider, resolvedWorktree, 4, { workTreeUri: resolvedWorktree }),
			createMockSession(provider, resolvedWorktree, 3, { workTreeUri: resolvedWorktree }),
			createMockSession(provider, resolvedWorktree, 2, { workTreeUri: resolvedWorktree }),
			createMockSession(provider, regularWorkspace, 1),
		];

		const picker = createTestablePicker(disposables, providersService, true, {}, undefined, undefined);
		await timeout(0);

		assert.deepStrictEqual({
			folderUri: picker.selectedFolderUri?.toString(),
			source: picker.preselectionSource,
		}, {
			folderUri: regularWorkspace.toString(),
			source: NewSessionWorkspacePreselectionSource.ExistingSessions,
		});
	});

	test('restore discards a session fallback that completes while restoration is disabled', async () => {
		let sessions: ISession[] = [];
		const provider = createMockProvider('local-1', { getSessions: () => sessions });
		providersService.setProviders([provider]);
		const folderUri = URI.file('/local/project');
		sessions = [createMockSession(provider, folderUri, 1)];
		const firstExists = new DeferredPromise<boolean>();
		let existsCallCount = 0;
		const fileService = upcastPartial<IFileService>({
			onDidChangeFileSystemProviderRegistrations: Event.None,
			createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: Event.None, dispose: () => { } }),
			hasProvider: () => true,
			exists: async () => ++existsCallCount === 1 ? firstExists.p : true,
		});
		let canRestoreWorkspace = true;
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			{ canRestoreWorkspace: () => canRestoreWorkspace },
			fileService,
		);
		canRestoreWorkspace = false;
		await firstExists.complete(true);
		await timeout(0);
		const disabledSelection = picker.selectedFolderUri;

		canRestoreWorkspace = true;
		const completedLookup = picker.selectionSnapshot.sessionFallbackState;
		picker.refreshAutomaticSelection();
		await timeout(0);

		assert.deepStrictEqual({
			disabledSelection,
			completedLookup,
			folderUri: picker.selectedFolderUri?.toString(),
			source: picker.preselectionSource,
		}, {
			disabledSelection: undefined,
			completedLookup: 'completed',
			folderUri: folderUri.toString(),
			source: NewSessionWorkspacePreselectionSource.ExistingSessions,
		});
	});

	test('restore retries when a provider reports sessions after picker creation', async () => {
		const sessionsChanged = disposables.add(new Emitter<ISessionChangeEvent>());
		let sessions: ISession[] = [];
		const provider = createMockProvider('local-1', {
			getSessions: () => sessions,
			onDidChangeSessions: sessionsChanged.event,
		});
		providersService.setProviders([provider]);
		const folderUri = URI.file('/local/late-session');
		const picker = createTestPicker(disposables, providersService);
		await timeout(0);

		sessions = [createMockSession(provider, folderUri, 1)];
		sessionsChanged.fire({ added: sessions, removed: [], changed: [] });
		await timeout(0);

		assert.deepStrictEqual({
			folderUri: picker.selectedFolderUri?.toString(),
			source: picker.preselectionSource,
		}, {
			folderUri: folderUri.toString(),
			source: NewSessionWorkspacePreselectionSource.ExistingSessions,
		});
	});

	test('moves its selection revision as it restores a session\'s workspace late, and as its provider goes away', async () => {
		const sessionsChanged = disposables.add(new Emitter<ISessionChangeEvent>());
		let sessions: ISession[] = [];
		const provider = createMockProvider('local-1', {
			getSessions: () => sessions,
			onDidChangeSessions: sessionsChanged.event,
		});
		providersService.setProviders([provider]);
		const picker = createTestPicker(disposables, providersService);
		await timeout(0);
		const revisions = [picker.selectionRevision];

		sessions = [createMockSession(provider, URI.file('/local/late-session'), 1)];
		sessionsChanged.fire({ added: sessions, removed: [], changed: [] });
		await timeout(0);
		const restored = picker.selectedFolderUri?.path;
		revisions.push(picker.selectionRevision);
		providersService.setProviders([]);
		revisions.push(picker.selectionRevision);

		assert.deepStrictEqual({ restored, cleared: picker.selectedFolderUri, distinct: new Set(revisions).size }, { restored: '/local/late-session', cleared: undefined, distinct: revisions.length });
	});

	test('moves its selection revision as a restored remote that never connects falls back', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const remoteProvider = createMockProvider('agenthost-remote-1', { connectionStatus: observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.disconnected) });
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: URI.file('/remote/project'), providerId: 'agenthost-remote-1', checked: true }]);
		providersService.setProviders([remoteProvider]);
		const picker = createTestPicker(disposables, providersService, storage);
		const revision = picker.selectionRevision;

		await timeout(10_000);

		assert.deepStrictEqual({ cleared: picker.selectedFolderUri, moved: picker.selectionRevision !== revision }, { cleared: undefined, moved: true });
	}));

	test('shows manually picked worktree folders but filters them from VS Code recents', async () => {
		const provider = createMockProvider('provider');
		providersService.setProviders([provider]);

		const ownWorktreeUri = URI.file('/code/owned.worktrees/feature');
		const ownCopilotWorktreeUri = URI.file('/tmp/copilot-worktrees/owned-feature');
		const ownRegularUri = URI.file('/code/owned-feature');
		const globalWorktreeUri = URI.file('/code/vscode.worktrees/feature');
		const globalUppercaseWorktreeUri = URI.file('/code/VSCode.WORKTREES/other-feature');
		const globalCopilotWorktreeUri = URI.file('/tmp/copilot-worktrees/global-feature');
		const globalUppercaseCopilotWorktreeUri = URI.file('/tmp/COPILOT-WORKTREES/other-global-feature');
		const globalSimilarUri = URI.file('/code/vscode.worktrees-backup/feature');
		const globalRegularUri = URI.file('/code/vscode/feature');
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: ownWorktreeUri, providerId: 'provider', checked: false },
			{ uri: ownCopilotWorktreeUri, providerId: 'provider', checked: false },
			{ uri: ownRegularUri, providerId: 'provider', checked: false },
		]);

		const workspacesService = {
			getRecentlyOpened: async () => ({
				workspaces: [
					{ folderUri: globalWorktreeUri },
					{ folderUri: globalUppercaseWorktreeUri },
					{ folderUri: globalCopilotWorktreeUri },
					{ folderUri: globalUppercaseCopilotWorktreeUri },
					{ folderUri: globalSimilarUri },
					{ folderUri: globalRegularUri },
				],
				files: [],
			}),
			onDidChangeRecentlyOpened: Event.None,
		} as unknown as IWorkspacesService;
		const recentWorkspacesService = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);

		assert.deepStrictEqual(
			recentWorkspacesService.getRecentWorkspaces().map(recent => recent.workspace.uri.toString()),
			[ownWorktreeUri, ownCopilotWorktreeUri, ownRegularUri, globalSimilarUri, globalRegularUri].map(uri => uri.toString()),
		);
	});

	test('collapses a worktree recent onto its existing parent repository', async () => {
		const provider = createMockProvider('provider');
		providersService.setProviders([provider]);
		const worktreeUri = URI.file('/code/vscode.worktrees/feature');
		const repositoryUri = URI.file('/code/vscode');
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: worktreeUri, providerId: 'provider', checked: false },
			{ uri: repositoryUri, providerId: 'provider', checked: false },
		]);
		const workspacesService = {
			getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
			onDidChangeRecentlyOpened: Event.None,
		} as unknown as IWorkspacesService;
		const recentWorkspacesService = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);

		assert.deepStrictEqual({
			legacy: recentWorkspacesService.getRecentWorkspaces().map(recent => recent.workspace.uri.toString()),
			unified: recentWorkspacesService.getRecentWorkspaces(true, true).map(recent => recent.workspace.uri.toString()),
		}, {
			legacy: [worktreeUri, repositoryUri].map(uri => uri.toString()),
			unified: [repositoryUri.toString()],
		});
	});

	test('removing a collapsed repository recent also removes its worktree aliases', async () => {
		const provider = createMockProvider('provider');
		providersService.setProviders([provider]);
		const worktreeUri = URI.file('/code/vscode.worktrees/feature');
		const repositoryUri = URI.file('/code/vscode');
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: worktreeUri, providerId: 'provider', checked: false },
			{ uri: repositoryUri, providerId: 'provider', checked: false },
		]);
		const removed: string[] = [];
		const workspacesService = {
			getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
			onDidChangeRecentlyOpened: Event.None,
			removeRecentlyOpened: (uris: URI[]) => removed.push(...uris.map(uri => uri.toString())),
		} as unknown as IWorkspacesService;
		const recentWorkspacesService = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);

		recentWorkspacesService.removeRecentWorkspace(repositoryUri, true);

		assert.deepStrictEqual({
			recents: recentWorkspacesService.getRecentWorkspaces(true, true).map(recent => recent.workspace.uri.toString()),
			removed,
		}, {
			recents: [],
			removed: [repositoryUri.toString()],
		});
	});

	test('restore never preselects a worktree folder', async () => {
		const localProvider = createMockProvider('local-1');
		providersService.setProviders([localProvider]);
		const globalUri = URI.file('/local/global-project');
		const selected: string[] = [];

		for (const excludedUri of [
			URI.file('/local/project.worktrees/feature'),
			URI.file('/local/copilot-worktrees/feature'),
		]) {
			const storage = disposables.add(new TestStorageService());
			seedStorage(storage, [{ uri: excludedUri, providerId: 'local-1', checked: true }]);
			const workspacesService = {
				getRecentlyOpened: async () => ({ workspaces: [{ folderUri: globalUri }], files: [] }),
				onDidChangeRecentlyOpened: Event.None,
			} as unknown as IWorkspacesService;
			const recentWorkspacesService = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);
			const picker = createTestPicker(disposables, providersService, storage, undefined, undefined, undefined, workspacesService, recentWorkspacesService);
			selected.push(picker.selectedFolderUri?.toString() ?? '');
		}

		assert.deepStrictEqual(selected, [globalUri.toString(), globalUri.toString()]);
	});

	test('restored remote that never connects falls back after grace period', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// The provider is registered as Disconnected and never transitions —
		// e.g. SSH host is unreachable and the status was set before the picker
		// could subscribe. The picker should fall back to no selection after
		// the grace period so the view pane drops the stale session.
		const remoteStatus = observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.disconnected);
		const remoteProvider = createMockProvider('agenthost-remote-1', { connectionStatus: remoteStatus });

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/remote/project'), providerId: 'agenthost-remote-1', checked: true },
		]);

		providersService.setProviders([remoteProvider]);
		const picker = createTestPicker(disposables, providersService, storage);

		assertSelectedProvider(picker, 'agenthost-remote-1', 'Selection is restored synchronously');

		const events: Array<URI | undefined> = [];
		disposables.add(picker.onDidSelectWorkspace(e => events.push(e)));

		// Advance past the grace period.
		await timeout(10_000);

		assertSelectedProvider(picker, undefined, 'Selection cleared after grace period');
		assert.deepStrictEqual(events, [undefined], 'onDidSelectWorkspace fired with undefined');
	}));

	test('restored remote that connects within grace period keeps selection', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const remoteStatus = observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.disconnected);
		const remoteProvider = createMockProvider('agenthost-remote-1', { connectionStatus: remoteStatus });

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/remote/project'), providerId: 'agenthost-remote-1', checked: true },
		]);

		providersService.setProviders([remoteProvider]);
		const picker = createTestPicker(disposables, providersService, storage);

		// Connection succeeds quickly.
		await timeout(100);
		remoteStatus.set(RemoteAgentHostConnectionStatus.connecting, undefined);
		await timeout(500);
		remoteStatus.set(RemoteAgentHostConnectionStatus.connected, undefined);

		// Advance past the grace period — should not fall back since we connected.
		await timeout(10_000);

		assertSelectedProvider(picker, 'agenthost-remote-1', 'Selection preserved after successful connect');
	}));

	test('user pick during connect cancels the fallback', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// If the user picks a different workspace while the restore-grace-period
		// timer is running, the timer must not later clear the user's selection.
		const remoteStatus = observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.disconnected);
		const remoteProvider = createMockProvider('agenthost-remote-1', { connectionStatus: remoteStatus });
		const localProvider = createMockProvider('local-1');

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/remote/project'), providerId: 'agenthost-remote-1', checked: true },
		]);

		providersService.setProviders([remoteProvider, localProvider]);
		const picker = createTestPicker(disposables, providersService, storage);

		// User picks a local workspace while the remote is still trying to connect.
		picker.setSelectedWorkspace(URI.file('/local/picked'), { fireEvent: false });

		// Grace period elapses; remote still disconnected — must not affect user pick.
		await timeout(10_000);

		assertSelectedProvider(picker, 'local-1', 'User pick preserved across grace-period elapse');
	}));

	test('restore picks checked entry while remote is connecting (no fallback flicker)', () => {
		// SSH remote: provider registers in Disconnected state and immediately
		// starts connecting. We restore the checked entry immediately rather than
		// falling back to a different workspace and swapping later.
		const remoteStatus = observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.disconnected);
		const remoteProvider = createMockProvider('agenthost-remote-1', { connectionStatus: remoteStatus });
		const localProvider = createMockProvider('local-1');

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/remote/project'), providerId: 'agenthost-remote-1', checked: true },
			{ uri: URI.file('/local/project'), providerId: 'local-1', checked: false },
		]);

		providersService.setProviders([remoteProvider, localProvider]);
		const picker = createTestPicker(disposables, providersService, storage);

		assertSelectedProvider(picker, 'agenthost-remote-1');

		// Connection attempt starts (no fallback while connecting).
		remoteStatus.set(RemoteAgentHostConnectionStatus.connecting, undefined);
		assertSelectedProvider(picker, 'agenthost-remote-1');

		// After connection completes, selection is unchanged.
		remoteStatus.set(RemoteAgentHostConnectionStatus.connected, undefined);
		assertSelectedProvider(picker, 'agenthost-remote-1');
	});

	test('connecting provider that fails falls back to no selection', () => {
		// Real SSH remote lifecycle: starts Disconnected, transitions Connecting,
		// then fails back to Disconnected. The picker must clear the selection
		// and fire onDidSelectWorkspace(undefined) so the view pane calls unsetNewSession().
		const remoteStatus = observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.disconnected);
		const remoteProvider = createMockProvider('agenthost-remote-1', { connectionStatus: remoteStatus });

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/remote/project'), providerId: 'agenthost-remote-1', checked: true },
		]);

		providersService.setProviders([remoteProvider]);
		const picker = createTestPicker(disposables, providersService, storage);

		assertSelectedProvider(picker, 'agenthost-remote-1', 'Selection is restored while connecting');

		const events: Array<URI | undefined> = [];
		disposables.add(picker.onDidSelectWorkspace(e => events.push(e)));

		// SSH tunnel begins.
		remoteStatus.set(RemoteAgentHostConnectionStatus.connecting, undefined);
		assertSelectedProvider(picker, 'agenthost-remote-1', 'Selection preserved while connecting');

		// SSH tunnel fails.
		remoteStatus.set(RemoteAgentHostConnectionStatus.disconnected, undefined);

		assertSelectedProvider(picker, undefined, 'Selection cleared after connection failure');
		assert.deepStrictEqual(events, [undefined], 'onDidSelectWorkspace fired with undefined');
	});

	test('restore picks connected remote provider', () => {
		const remoteStatus = observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.connected);
		const remoteProvider = createMockProvider('agenthost-remote-1', { connectionStatus: remoteStatus });

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/remote/project'), providerId: 'agenthost-remote-1', checked: true },
		]);

		providersService.setProviders([remoteProvider]);
		const picker = createTestPicker(disposables, providersService, storage);

		assertSelectedProvider(picker, 'agenthost-remote-1');
	});

	test('disconnect preserves selection (renders grayed; no auto-clear)', () => {
		const remoteStatus = observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.connected);
		const remoteProvider = createMockProvider('agenthost-remote-1', { connectionStatus: remoteStatus });

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/remote/project'), providerId: 'agenthost-remote-1', checked: true },
		]);

		providersService.setProviders([remoteProvider]);
		const picker = createTestPicker(disposables, providersService, storage);
		assertSelectedProvider(picker, 'agenthost-remote-1');

		// Disconnect — selection is preserved (the user picked it; we keep honoring it).
		remoteStatus.set(RemoteAgentHostConnectionStatus.disconnected, undefined);
		assertSelectedProvider(picker, 'agenthost-remote-1', 'Selection should be preserved on disconnect');
	});

	test('failed on-demand recent connect closes progress notification and reports error', async () => {
		const remoteStatus = observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.disconnected);
		const progress = new Emitter<{ readonly connectionKey: string; readonly message: string }>();
		disposables.add(progress);
		let connectCalls = 0;
		const remoteProvider = createMockProvider('agenthost-remote-1', {
			connectionStatus: remoteStatus,
			canConnectOnDemand: true,
			remoteAddress: 'wsl:Ubuntu-24.04',
			onDidReportConnectProgress: progress.event,
			connect: async () => {
				connectCalls++;
				progress.fire({ connectionKey: 'wsl:Ubuntu-24.04', message: 'Opening WSL...' });
				throw new Error('boom');
			},
		});
		const notifications = new RecordingNotificationService();

		providersService.setProviders([remoteProvider]);
		const picker = createTestPicker(disposables, providersService, undefined, notifications, DispatchingWorkspacePicker) as DispatchingWorkspacePicker;

		await picker.dispatchFolder(URI.file('/remote/project'), 'agenthost-remote-1');

		assert.deepStrictEqual({
			connectCalls,
			progressClosed: notifications.handles[0]?.closed,
			progressMessages: notifications.handles[0]?.messages,
			errors: notifications.errors.map(error => String(error)),
			selectedProvider: picker.selectedResolved?.providerId,
		}, {
			connectCalls: 1,
			progressClosed: true,
			progressMessages: ['Connecting to Provider agenthost-remote-1...', 'Opening WSL...'],
			errors: ['Failed to connect to Provider agenthost-remote-1.'],
			selectedProvider: undefined,
		});
	});

	test('preserves the chosen provider when multiple providers resolve the same URI', async () => {
		const folderUri = URI.file('/shared/project');
		const firstProvider = createMockProvider('first');
		const secondBaseProvider = createMockProvider('second');
		const secondProvider = {
			...secondBaseProvider,
			browseActions: [{
				label: 'Select...',
				group: SESSION_WORKSPACE_GROUP_GITHUB,
				icon: Codicon.folderOpened,
				providerId: 'second',
				run: async () => secondBaseProvider.resolveWorkspace(folderUri),
			}],
		} satisfies ISessionsProvider;
		providersService.setProviders([firstProvider, secondProvider]);
		const picker = createTestPicker(disposables, providersService, undefined, undefined, DispatchingWorkspacePicker) as DispatchingWorkspacePicker;

		await picker.dispatchFolder(folderUri, 'second');
		const directProvider = picker.selectedResolved?.providerId;
		await picker.dispatchItem({ browseActionIndex: 0 });

		assert.deepStrictEqual({
			directProvider,
			browseProvider: picker.selectedResolved?.providerId,
		}, {
			directProvider: 'second',
			browseProvider: 'second',
		});
	});

	test('reconnect keeps the selection (no extra event fires)', () => {
		const remoteStatus = observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.connected);
		const remoteProvider = createMockProvider('agenthost-remote-1', { connectionStatus: remoteStatus });

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/remote/project'), providerId: 'agenthost-remote-1', checked: true },
		]);

		providersService.setProviders([remoteProvider]);
		const picker = createTestPicker(disposables, providersService, storage);
		assertSelectedProvider(picker, 'agenthost-remote-1');

		// Disconnect / reconnect cycle — selection preserved throughout.
		remoteStatus.set(RemoteAgentHostConnectionStatus.disconnected, undefined);
		remoteStatus.set(RemoteAgentHostConnectionStatus.connected, undefined);
		assertSelectedProvider(picker, 'agenthost-remote-1');
		assert.strictEqual(
			picker.selectedResolved?.workspace.folders[0]?.root.path,
			'/remote/project',
		);
	});

	test('checked is globally unique after persist', () => {
		const localProvider = createMockProvider('local-1');
		const remoteStatus = observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.connected);
		const remoteProvider = createMockProvider('agenthost-remote-1', { connectionStatus: remoteStatus });

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/remote/project'), providerId: 'agenthost-remote-1', checked: true },
			{ uri: URI.file('/local/project'), providerId: 'local-1', checked: false },
		]);

		providersService.setProviders([remoteProvider, localProvider]);
		const picker = createTestPicker(disposables, providersService, storage);

		// Select the local workspace
		const resolvedWorkspace = localProvider.resolveWorkspace(URI.file('/local/project'));
		assert.ok(resolvedWorkspace, 'resolveWorkspace should resolve file:// URIs');
		picker.setSelectedWorkspace(URI.file('/local/project'), { fireEvent: false });

		// Verify storage: only the local entry should be checked
		const raw = storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE);
		assert.ok(raw, 'Storage should have recent workspaces');
		const stored = JSON.parse(raw!) as { uri: { path: string }; checked: boolean }[];
		const checkedEntries = stored.filter(e => e.checked);
		assert.strictEqual(checkedEntries.length, 1, 'Only one entry should be checked');
		assert.strictEqual(checkedEntries[0].uri.path, '/local/project', 'The local entry should be checked');
	});

	test('programmatic workspace initialization can avoid persisting recents', () => {
		const localProvider = createMockProvider('local-1');
		const storage = disposables.add(new TestStorageService());
		providersService.setProviders([localProvider]);
		const picker = createTestPicker(disposables, providersService, storage);
		const folder = URI.file('/local/proposed');

		picker.setSelectedWorkspace(folder, { fireEvent: false, persist: false });

		assert.deepStrictEqual({
			selected: picker.selectedFolderUri?.toString(),
			stored: storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE),
		}, {
			selected: folder.toString(),
			stored: undefined,
		});
	});

	test('reloading a checked Cloud workspace retains Cloud when This Computer also resolves the folder', () => {
		const folder = URI.file('/local/project');
		const local = createMockProvider('local-1');
		const cloud = createMockProvider('cloud');
		const storage = disposables.add(new TestStorageService());
		providersService.setProviders([cloud, local]);
		const picker = createTestPicker(disposables, providersService, storage);
		picker.setSelectedWorkspace(folder, { providerId: cloud.id, fireEvent: false });

		const reloaded = createTestPicker(disposables, providersService, storage);
		const environment = getDefaultSessionCreationEnvironment([
			{ id: 'local', kind: 'local', label: 'This Computer', icon: Codicon.deviceDesktop, providerIds: [local.id] },
			{ id: 'cloud', kind: 'cloud', label: 'Cloud', icon: Codicon.cloud, providerIds: [cloud.id] },
		], reloaded.selectedFolderUri, reloaded.selectedResolved?.providerId, false, undefined,
			reloaded.preselectionSource === NewSessionWorkspacePreselectionSource.CheckedWorkspace);
		assert.deepStrictEqual({
			folder: reloaded.selectedFolderUri?.toString(),
			provider: reloaded.selectedResolved?.providerId,
			environment: environment?.id,
		}, { folder: folder.toString(), provider: cloud.id, environment: 'cloud' });
	});

	test('local provider is never treated as unavailable', () => {
		const localProvider = createMockProvider('local-1');

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/local/project'), providerId: 'local-1', checked: true },
		]);

		providersService.setProviders([localProvider]);
		const picker = createTestPicker(disposables, providersService, storage);

		assertSelectedProvider(picker, 'local-1', 'Local provider workspace should always be selectable');
	});

	test('restore picks the stored workspace when its provider registers after another provider', () => {
		// Regression: previously the picker filtered restore through `activeProviderId`,
		// which auto-locked to whichever provider registered first. If the stored
		// workspace belonged to a provider that registered later than another available
		// provider (for example, local-agent-host registering after default-copilot),
		// the stored entry was filtered out and never restored.
		//
		// Realistic shape: storage holds BOTH a (non-checked) recent for the
		// early-registering provider and a (checked) recent for the late-registering
		// provider. The picker may briefly show the early recent as a fallback, but
		// once the checked entry's provider registers, the picker must upgrade to it.
		const copilotProvider = createMockProvider('default-copilot');

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/copilot/old-project'), providerId: 'default-copilot', checked: false },
			{ uri: URI.file('/agent-host/project'), providerId: 'local-agent-host', checked: true },
		]);

		// Construct picker with only the early-registering provider available.
		providersService.setProviders([copilotProvider]);
		const picker = createTestPicker(disposables, providersService, storage);

		// The fallback may be selected initially (early provider's recent),
		// since the user's checked entry's provider isn't ready yet.
		// Now the late provider arrives.
		const agentHostProvider = createMockProvider('local-agent-host');
		providersService.setProviders([copilotProvider, agentHostProvider]);

		assertSelectedProvider(picker, 'local-agent-host', 'Stored workspace should be restored once its provider registers');
	});

	test('late-registering provider does not move selection out from under user', () => {
		// After the user has explicitly picked a workspace, a provider
		// registering later in the session must not switch the selection to its
		// stored "checked" entry. We only do that auto-upgrade during initial
		// startup before the user has acted.
		const copilotProvider = createMockProvider('default-copilot');

		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/agent-host/project'), providerId: 'local-agent-host', checked: true },
		]);

		providersService.setProviders([copilotProvider]);
		const picker = createTestPicker(disposables, providersService, storage);

		// Suppression kicked in: no fallback selection while checked entry is pending.
		assertSelectedProvider(picker, undefined, 'No fallback while checked entry pending');

		// User explicitly picks a Copilot workspace.
		picker.setSelectedWorkspace(URI.file('/copilot/picked'), { fireEvent: false });
		assertSelectedProvider(picker, 'default-copilot', 'User pick is honored');

		// Now the late provider for the (still-stored) checked entry arrives.
		const agentHostProvider = createMockProvider('local-agent-host');
		providersService.setProviders([copilotProvider, agentHostProvider]);

		assertSelectedProvider(picker, 'default-copilot', 'User selection is preserved across late provider registration');
	});
});

suite('WorkspacePicker - Selection diagnostics', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('selects a multi-root history folder with distinct provenance and preserves No workspace', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders([createMockProvider('local-1')]);
		const storage = disposables.add(new TestStorageService());
		const workspacesService = upcastPartial<IWorkspacesService>({
			getRecentlyOpened: async () => ({
				workspaces: [{ workspace: { id: 'multi-root', configPath: URI.file('/workspaces/recent.code-workspace') } }],
				files: [],
			}),
			onDidChangeRecentlyOpened: Event.None,
		});
		const fileService = upcastPartial<IFileService>({
			onDidChangeFileSystemProviderRegistrations: Event.None,
			createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: Event.None, dispose: () => { } }),
			hasProvider: () => true,
			readFile: async () => upcastPartial<IFileContent>({ value: VSBuffer.fromString(JSON.stringify({ folders: [{ uri: URI.file('/local/project').toString() }] })) }),
		});
		const recents = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService, fileService);
		const picker = createTestPicker(disposables, providersService, storage, undefined, undefined, undefined, workspacesService, recents);
		const selected = { folder: picker.selectedFolderUri?.path, origin: picker.selectionSnapshot.origin };
		recents.checkNoWorkspace();
		const noWorkspacePicker = createTestPicker(disposables, providersService, storage, undefined, undefined, undefined, workspacesService, recents, {
			getNoWorkspaceOption: () => ({ description: 'No workspace', isSelected: true, select: () => { } }),
		});
		assert.deepStrictEqual({ selected, noWorkspace: noWorkspacePicker.selectionSnapshot.state }, {
			selected: { folder: '/local/project', origin: WorkspaceSelectionOrigin.VSCodeWorkspace }, noWorkspace: 'noWorkspace',
		});
	});

	test('onboarding observes explicit workspace selections, including reselecting the same workspace', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders([createMockProvider('local-1')]);
		const storage = disposables.add(new TestStorageService());
		const picker = createTestPicker(disposables, providersService, storage);
		const container = document.createElement('div');
		picker.render(container);
		const target = container.querySelector<HTMLElement>('[data-onboarding-id="sessions.newSession.workspacePicker"]')!;
		let selections = 0;
		disposables.add(onDidSelectOnboardingTarget(target)(() => selections++));
		const folderUri = URI.file('/local/project');
		picker.setSelectedWorkspace(folderUri);
		const afterPreselection = selections;
		picker.setSelectedWorkspace(folderUri, { origin: WorkspaceSelectionOrigin.User });
		const afterReselection = selections;
		picker.setSelectedWorkspace(URI.file('/local/another'), { origin: WorkspaceSelectionOrigin.User });
		const afterSelection = selections;
		picker.clearSelection();

		assert.deepStrictEqual({ afterPreselection, afterReselection, afterSelection, afterClear: selections }, {
			afterPreselection: 0,
			afterReselection: 1,
			afterSelection: 2,
			afterClear: 2,
		});
	});

	test('onboarding reads picker preselection and waits for workspace acceptance', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders([createMockProvider('local-1')]);
		const acceptance = new DeferredPromise<boolean>();
		const picker = createTestPicker(disposables, providersService, undefined, undefined, undefined, undefined, undefined, undefined, {
			whenSelectionAccepted: () => acceptance.p,
		});
		const container = document.createElement('div');
		picker.render(container);
		const target = container.querySelector<HTMLElement>('[data-onboarding-id="sessions.newSession.workspacePicker"]')!;
		const initiallySelected = hasOnboardingTargetSelection(target);
		picker.setSelectedWorkspace(URI.file('/local/preselected'));
		const preselected = hasOnboardingTargetSelection(target);
		let selected: Promise<boolean> | undefined;
		disposables.add(onDidSelectOnboardingTarget(target)(result => selected = result));
		picker.setSelectedWorkspace(URI.file('/local/chosen'), { origin: WorkspaceSelectionOrigin.User });
		const waitsForAcceptance = selected === acceptance.p;
		await acceptance.complete(true);
		assert.deepStrictEqual({ initiallySelected, preselected, waitsForAcceptance, accepted: await selected }, {
			initiallySelected: false,
			preselected: true,
			waitsForAcceptance: true,
			accepted: true,
		});
	});

	test('same-folder draft synchronization preserves the origin while updating Dev Container mode', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders([createMockProvider('local-1')]);
		const folderUri = URI.file('/local/recent');
		const storage = disposables.add(new TestStorageService());
		const workspacesService = upcastPartial<IWorkspacesService>({
			getRecentlyOpened: async () => ({ workspaces: [{ folderUri }], files: [] }),
			onDidChangeRecentlyOpened: Event.None,
		});
		const recents = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);
		const picker = createTestPicker(disposables, providersService, storage, undefined, undefined, undefined, workspacesService, recents);
		const container = document.createElement('div');
		picker.render(container);
		const origins = [picker.selectionSnapshot.origin];

		picker.setSelectedWorkspace(folderUri, { fireEvent: false, preferDevContainer: true, origin: WorkspaceSelectionOrigin.RestoredDraft });
		origins.push(picker.selectionSnapshot.origin);
		const devContainerLabel = container.querySelector('.sessions-chat-dropdown-label')?.textContent;
		picker.setSelectedWorkspace(folderUri, { fireEvent: false, origin: WorkspaceSelectionOrigin.SessionSync });
		origins.push(picker.selectionSnapshot.origin);
		const localLabel = container.querySelector('.sessions-chat-dropdown-label')?.textContent;
		picker.setSelectedWorkspace(URI.file('/local/restored'), { fireEvent: false, origin: WorkspaceSelectionOrigin.RestoredDraft });
		origins.push(picker.selectionSnapshot.origin);

		assert.deepStrictEqual({
			origins,
			devContainerLabel,
			localLabel,
			legacySource: picker.preselectionSource,
			selected: picker.selectedFolderUri?.path,
		}, {
			origins: [WorkspaceSelectionOrigin.VSCodeRecent, WorkspaceSelectionOrigin.VSCodeRecent, WorkspaceSelectionOrigin.VSCodeRecent, WorkspaceSelectionOrigin.RestoredDraft],
			devContainerLabel: 'local/recent - Dev Container',
			localLabel: 'local/recent',
			legacySource: NewSessionWorkspacePreselectionSource.ProvidedWorkspace,
			selected: '/local/restored',
		});
	});

	test('window handoff, user selection and clearing retain distinct origins', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders([createMockProvider('local-1')]);
		let userSelections = 0;
		const picker = createTestPicker(disposables, providersService, undefined, undefined, DispatchingWorkspacePicker, undefined, undefined, undefined, {
			onUserSelection: () => userSelections++,
		}) as DispatchingWorkspacePicker;
		const handedOff = URI.file('/local/from-window');
		const userPicked = URI.file('/local/user-picked');

		picker.setSelectedWorkspace(handedOff, { fireEvent: false, origin: WorkspaceSelectionOrigin.WindowOpen });
		const handoff = picker.selectionSnapshot;
		await picker.dispatchFolder(userPicked, 'local-1');
		const user = picker.selectionSnapshot;
		picker.setSelectedWorkspace(userPicked, { fireEvent: false, origin: WorkspaceSelectionOrigin.SessionSync });
		const synchronized = picker.selectionSnapshot;
		const userSelectionsAfterSync = userSelections;
		picker.clearSelection();

		assert.deepStrictEqual({
			origins: [handoff.origin, user.origin, synchronized.origin, picker.selectionSnapshot.origin],
			state: picker.selectionSnapshot.state,
			folderUri: picker.selectedFolderUri,
			userSelectionsAfterSync,
			userSelections,
		}, {
			origins: [WorkspaceSelectionOrigin.WindowOpen, WorkspaceSelectionOrigin.User, WorkspaceSelectionOrigin.User, WorkspaceSelectionOrigin.None],
			state: 'none',
			folderUri: undefined,
			userSelectionsAfterSync: 1,
			userSelections: 2,
		});
	});

	test('reports a pending existing-session lookup and its completion', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const folderUri = URI.file('/local/from-session');
		let sessions: ISession[] = [];
		const provider = createMockProvider('local-1', { getSessions: () => sessions });
		sessions = [createMockSession(provider, folderUri, 1)];
		providersService.setProviders([provider]);
		const storage = disposables.add(new TestStorageService());
		const workspacesService = upcastPartial<IWorkspacesService>({
			getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
			onDidChangeRecentlyOpened: Event.None,
		});
		const recents = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);
		const exists = new DeferredPromise<boolean>();
		const fileService = upcastPartial<IFileService>({ hasProvider: () => true, exists: () => exists.p });
		const picker = createTestPicker(disposables, providersService, storage, undefined, undefined, undefined, workspacesService, recents, undefined, fileService);
		const pending = picker.selectionSnapshot;

		await exists.complete(true);
		await timeout(0);
		const completed = picker.selectionSnapshot;

		assert.deepStrictEqual({
			pending: [pending.state, pending.historyState, pending.sessionFallbackState, pending.registeredProviderCount],
			completed: [completed.state, completed.origin, completed.sessionFallbackState, completed.folderUri?.toString()],
		}, {
			pending: ['none', 'loaded', 'pending', 1],
			completed: ['selected', WorkspaceSelectionOrigin.ExistingSessions, 'completed', folderUri.toString()],
		});
	});

	test('superseded lookups neither overwrite a selection nor remain pending', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		let sessions: ISession[] = [];
		const provider = createMockProvider('local-1', { getSessions: () => sessions });
		sessions = [createMockSession(provider, URI.file('/local/from-session'), 1)];
		providersService.setProviders([provider]);
		const exists = new DeferredPromise<boolean>();
		const picker = createTestPicker(
			disposables, providersService, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
			upcastPartial<IFileService>({ onDidChangeFileSystemProviderRegistrations: Event.None, hasProvider: () => true, exists: () => exists.p }),
		);
		picker.setSelectedWorkspace(URI.file('/local/from-window'), { fireEvent: false, origin: WorkspaceSelectionOrigin.WindowOpen });
		await exists.complete(true);
		await timeout(0);

		assert.deepStrictEqual({
			origin: picker.selectionSnapshot.origin,
			fallback: picker.selectionSnapshot.sessionFallbackState,
			folder: picker.selectedFolderUri?.path,
		}, {
			origin: WorkspaceSelectionOrigin.WindowOpen,
			fallback: 'idle',
			folder: '/local/from-window',
		});
	});

	test('distinguishes no registered providers, unresolved selection and explicit no workspace', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const picker = createTestPicker(disposables, providersService, undefined, undefined, undefined, undefined, undefined, undefined, {
			getNoWorkspaceOption: () => ({ description: 'No workspace', isSelected: false, select: () => { } }),
		});
		await timeout(0);
		const noProviders = picker.selectionSnapshot;
		picker.setSelectedWorkspace(URI.file('/local/unresolved'), { fireEvent: false });
		const unresolved = picker.selectionSnapshot;
		picker.selectNoWorkspace();

		assert.deepStrictEqual({
			noProviders: [noProviders.state, noProviders.historyState, noProviders.sessionFallbackState, noProviders.registeredProviderCount],
			unresolved: [unresolved.state, unresolved.origin],
			noWorkspace: [picker.selectionSnapshot.state, picker.selectionSnapshot.origin],
		}, {
			noProviders: ['none', 'loaded', 'completed', 0],
			unresolved: ['unresolved', WorkspaceSelectionOrigin.Programmatic],
			noWorkspace: ['noWorkspace', WorkspaceSelectionOrigin.None],
		});
	});

	test('reports history lookup errors instead of an empty successful history', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const expectedError = new Error('history lookup failed');
		const errors: Error[] = [];
		const previousHandler = errorHandler.getUnexpectedErrorHandler();
		errorHandler.setUnexpectedErrorHandler(error => errors.push(error));
		try {
			const workspacesService = upcastPartial<IWorkspacesService>({
				getRecentlyOpened: async () => { throw expectedError; },
				onDidChangeRecentlyOpened: Event.None,
			});
			const picker = createTestPicker(disposables, providersService, undefined, undefined, undefined, undefined, workspacesService);
			const restoredSuccessfully = await picker.whenWorkspaceRestored(CancellationToken.None);

			assert.deepStrictEqual({
				history: picker.selectionSnapshot.historyState,
				state: picker.selectionSnapshot.state,
				restoredSuccessfully,
				errors,
			}, {
				history: 'error',
				state: 'none',
				restoredSuccessfully: false,
				errors: [expectedError],
			});
		} finally {
			errorHandler.setUnexpectedErrorHandler(previousHandler);
		}
	});

	test('reports existing-session lookup errors instead of no matching workspace', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const expectedError = new Error('session lookup failed');
		providersService.setProviders([createMockProvider('local-1', { getSessions: () => { throw expectedError; } })]);
		const storage = disposables.add(new TestStorageService());
		const workspacesService = upcastPartial<IWorkspacesService>({
			getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
			onDidChangeRecentlyOpened: Event.None,
		});
		const recents = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);
		const errors: Error[] = [];
		const previousHandler = errorHandler.getUnexpectedErrorHandler();
		errorHandler.setUnexpectedErrorHandler(error => errors.push(error));
		try {
			const picker = createTestPicker(disposables, providersService, storage, undefined, undefined, undefined, workspacesService, recents);
			const restoredSuccessfully = await picker.whenWorkspaceRestored(CancellationToken.None);

			assert.deepStrictEqual({
				history: picker.selectionSnapshot.historyState,
				fallback: picker.selectionSnapshot.sessionFallbackState,
				state: picker.selectionSnapshot.state,
				restoredSuccessfully,
				errors,
			}, {
				history: 'loaded',
				fallback: 'error',
				state: 'none',
				restoredSuccessfully: false,
				errors: [expectedError],
			});
		} finally {
			errorHandler.setUnexpectedErrorHandler(previousHandler);
		}
	});
});

suite('WorkspacePicker - Path validation', () => {
	const disposables = new DisposableStore();
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('removes missing local history and session-only folders without checking remote or virtual workspaces', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const missingWorktree = URI.file('/local/project.worktrees/deleted');
		const missingSessionFolder = URI.file('/local/deleted-session');
		const existing = URI.file('/local/existing');
		const remote = URI.parse('vscode-remote://ssh-remote+host/project');
		const virtual = URI.parse('github-remote://owner/repository');
		const unavailable = URI.file('/local/unavailable');
		const provider = createMockProvider('provider', {
			getSessions: () => [createMockSession(provider, missingSessionFolder, 1)],
		});
		providersService.setProviders([provider]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [missingWorktree, existing, remote, virtual, unavailable].map(uri => ({ uri, providerId: provider.id, checked: false })));
		const removed: string[] = [];
		const checked: string[] = [];
		const workspacesService = upcastPartial<IWorkspacesService>({
			getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
			onDidChangeRecentlyOpened: Event.None,
			removeRecentlyOpened: async folders => { removed.push(...folders.map(folder => folder.toString())); },
		});
		const recents = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);
		const picker = createTestPicker(
			disposables, providersService, storage, undefined, DispatchingWorkspacePicker, {}, workspacesService, recents,
			undefined,
			upcastPartial<IFileService>({
				onDidChangeFileSystemProviderRegistrations: Event.None,
				createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: Event.None, dispose: () => { } }),
				hasProvider: folder => !extUri.isEqual(folder, unavailable),
				...statFolders(folder => {
					checked.push(folder.toString());
					return extUri.isEqual(folder, existing) ? undefined : notFoundError();
				}),
			}),
		) as DispatchingWorkspacePicker;

		const removedMissingFolders = Event.toPromise(Event.filter(recents.onDidRemoveRecentWorkspaces, () => removed.length === 2));
		picker.showPicker(false, document.createElement('button'));
		await removedMissingFolders;

		assert.deepStrictEqual({
			checked: checked.sort(),
			removed: removed.sort(),
			folders: picker.getItems().flatMap(item => item.item?.folderUri?.toString() ?? []).sort(),
			sessionDismissed: recents.isWorkspaceDismissed(missingSessionFolder),
		}, {
			checked: [missingWorktree, existing, missingSessionFolder].map(uri => uri.toString()).sort(),
			removed: [missingWorktree, missingSessionFolder].map(uri => uri.toString()).sort(),
			folders: [existing, remote, virtual, unavailable].map(uri => uri.toString()).sort(),
			sessionDismissed: true,
		});
	});

	test('rechecks a selected worktree before submission without replacing its draft when deleted', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1');
		providersService.setProviders([provider]);
		const folder = URI.file('/local/project.worktrees/deleted');
		let statError: Error | undefined = undefined;
		const dialogs: string[] = [];
		const picker = createTestPicker(
			disposables, providersService, undefined, undefined, undefined, {},
			upcastPartial<IWorkspacesService>({
				getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
				onDidChangeRecentlyOpened: Event.None,
				removeRecentlyOpened: async () => { },
			}),
			undefined, { restoreFromSessions: false },
			upcastPartial<IFileService>({
				onDidChangeFileSystemProviderRegistrations: Event.None,
				createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: Event.None, dispose: () => { } }),
				hasProvider: () => true,
				...statFolders(() => statError),
			}),
			undefined,
			upcastPartial<IDialogService>({ info: async message => { dialogs.push(message); } }),
		);
		picker.setSelectedWorkspace(folder);
		let selectionChanges = 0;
		disposables.add(picker.onDidSelectWorkspace(() => selectionChanges++));
		const beforeDeletion = await picker.validateSelectedWorkspace();
		statError = notFoundError();
		const afterDeletion = await picker.validateSelectedWorkspace();

		assert.deepStrictEqual({ beforeDeletion, afterDeletion, selected: picker.selectedFolderUri, selectionChanges, dialogs }, {
			beforeDeletion: true,
			afterDeletion: false,
			selected: folder,
			selectionChanges: 0,
			dialogs: ['Path does not exist'],
		});
	});

	for (const alreadySelected of [false, true]) {
		test(`rejects and removes a missing local directory ${alreadySelected ? 'that is already selected' : 'before changing selection'}`, async () => {
			const providersService = disposables.add(new MockSessionsProvidersService());
			const provider = createMockProvider('local-1');
			providersService.setProviders([provider]);
			const existingFolder = URI.file('/local/existing');
			const missingFolder = URI.file('/local/missing');
			const storage = disposables.add(new TestStorageService());
			seedStorage(storage, [
				{ uri: existingFolder, providerId: provider.id, checked: true },
				{ uri: missingFolder, providerId: provider.id, checked: false },
			]);
			const removed: string[] = [];
			const workspacesService = upcastPartial<IWorkspacesService>({
				getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
				onDidChangeRecentlyOpened: Event.None,
				removeRecentlyOpened: async folders => { removed.push(...folders.map(folder => folder.toString())); },
			});
			const recentWorkspacesService = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);
			const dialogs: { message: string; detail?: string }[] = [];
			const trustRequests: string[] = [];
			const picker = createTestPicker(
				disposables, providersService, storage, undefined, DispatchingWorkspacePicker, {}, workspacesService, recentWorkspacesService,
				{ canSelectWorkspace: async folder => { trustRequests.push(folder.toString()); return true; } },
				upcastPartial<IFileService>({
					onDidChangeFileSystemProviderRegistrations: Event.None,
					createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: Event.None, dispose: () => { } }),
					hasProvider: () => true,
					...statFolders(folder => extUri.isEqual(folder, missingFolder) ? notFoundError() : undefined),
				}),
				undefined,
				upcastPartial<IDialogService>({ info: async (message, detail) => { dialogs.push({ message, detail }); } }),
			) as DispatchingWorkspacePicker;
			picker.setSelectedWorkspace(alreadySelected ? missingFolder : existingFolder);

			const selected = await picker.dispatchFolder(missingFolder, provider.id);

			assert.deepStrictEqual({
				selected,
				selectedFolder: picker.selectedFolderUri?.toString(),
				recents: recentWorkspacesService.getRecentWorkspaces().map(recent => recent.workspace.uri.toString()),
				removed,
				dialogs,
				trustRequests,
			}, {
				selected: false,
				selectedFolder: alreadySelected ? undefined : existingFolder.toString(),
				recents: [existingFolder.toString()],
				removed: [missingFolder.toString()],
				dialogs: [{ message: 'Path does not exist', detail: `The path '${missingFolder.fsPath}' does not exist on this computer.` }],
				trustRequests: [],
			});
		});
	}

	test('does not check remote or virtual workspaces against the local filesystem', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('provider');
		providersService.setProviders([provider]);
		const checkedFolders: string[] = [];
		const picker = createTestPicker(
			disposables, providersService, undefined, undefined, DispatchingWorkspacePicker, {}, undefined, undefined,
			{ restoreFromSessions: false },
			upcastPartial<IFileService>({
				onDidChangeFileSystemProviderRegistrations: Event.None,
				createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: Event.None, dispose: () => { } }),
				hasProvider: () => true,
				...statFolders(folder => { checkedFolders.push(folder.toString()); return notFoundError(); }),
			}),
		) as DispatchingWorkspacePicker;
		const folders = [URI.parse('vscode-remote://ssh-remote+host/project'), URI.parse('github-remote://owner/repository')];
		const selections: boolean[] = [];
		for (const folder of folders) {
			selections.push(await picker.dispatchFolder(folder, provider.id));
		}

		assert.deepStrictEqual({ selections, checkedFolders, selectedFolder: picker.selectedFolderUri?.toString() }, {
			selections: [true, true],
			checkedFolders: [],
			selectedFolder: folders[1].toString(),
		});
	});

	test('ignores a missing directory result after a newer workspace selection', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1');
		providersService.setProviders([provider]);
		const missingFolder = URI.file('/local/missing');
		const existingFolder = URI.file('/local/existing');
		const statError = new DeferredPromise<Error | undefined>();
		const checking = new DeferredPromise<void>();
		const dialogs: string[] = [];
		const trustRequests: string[] = [];
		const picker = createTestPicker(
			disposables, providersService, undefined, undefined, DispatchingWorkspacePicker, {}, undefined, undefined,
			{ restoreFromSessions: false, canSelectWorkspace: async folder => { trustRequests.push(folder.toString()); return true; } },
			upcastPartial<IFileService>({
				onDidChangeFileSystemProviderRegistrations: Event.None,
				createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: Event.None, dispose: () => { } }),
				hasProvider: () => true,
				...statFolders(folder => {
					if (extUri.isEqual(folder, missingFolder)) {
						void checking.complete();
						return statError.p;
					}
					return undefined;
				}),
			}),
			undefined,
			upcastPartial<IDialogService>({ info: async message => { dialogs.push(message); } }),
		) as DispatchingWorkspacePicker;

		const staleSelection = picker.dispatchFolder(missingFolder, provider.id);
		await checking.p;
		const selected = await picker.dispatchFolder(existingFolder, provider.id);
		await statError.complete(notFoundError());

		assert.deepStrictEqual({
			staleSelected: await staleSelection,
			selected,
			selectedFolder: picker.selectedFolderUri?.toString(),
			dialogs,
			trustRequests,
		}, {
			staleSelected: false,
			selected: true,
			selectedFolder: existingFolder.toString(),
			dialogs: [],
			trustRequests: [existingFolder.toString()],
		});
	});

	test('keeps a recent folder it cannot read when the picker opens, and removes one that is gone', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1');
		providersService.setProviders([provider]);
		const missing = URI.file('/local/missing');
		const offline = URI.file('/local/offline-share');
		const existing = URI.file('/local/existing');
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [missing, offline, existing].map(uri => ({ uri, providerId: provider.id, checked: false })));
		const removed: string[] = [];
		const workspacesService = upcastPartial<IWorkspacesService>({
			getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
			onDidChangeRecentlyOpened: Event.None,
			removeRecentlyOpened: async folders => { removed.push(...folders.map(folder => folder.toString())); },
		});
		const recents = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);
		const picker = createTestPicker(
			disposables, providersService, storage, undefined, DispatchingWorkspacePicker, {}, workspacesService, recents,
			{ restoreFromSessions: false },
			upcastPartial<IFileService>({
				onDidChangeFileSystemProviderRegistrations: Event.None,
				createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: Event.None, dispose: () => { } }),
				hasProvider: () => true,
				...statFolders(folder => extUri.isEqual(folder, missing) ? notFoundError()
					: extUri.isEqual(folder, offline) ? createFileSystemProviderError('host is down', FileSystemProviderErrorCode.Unavailable)
						: undefined),
			}),
		) as DispatchingWorkspacePicker;

		const removedMissing = Event.toPromise(Event.filter(recents.onDidRemoveRecentWorkspaces, () => removed.length > 0));
		picker.showPicker(false, document.createElement('button'));
		await removedMissing;
		await timeout(0);

		assert.deepStrictEqual({
			removed,
			folders: picker.getItems().flatMap(item => item.item?.folderUri?.toString() ?? []).sort(),
		}, {
			removed: [missing.toString()],
			folders: [offline, existing].map(uri => uri.toString()).sort(),
		});
	});

	test('keeps a recent folder it cannot read and rejects it without saying it does not exist', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1');
		providersService.setProviders([provider]);
		const existingFolder = URI.file('/local/existing');
		const lockedFolder = URI.file('/local/locked');
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: existingFolder, providerId: provider.id, checked: true },
			{ uri: lockedFolder, providerId: provider.id, checked: false },
		]);
		const removed: string[] = [];
		const workspacesService = upcastPartial<IWorkspacesService>({
			getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
			onDidChangeRecentlyOpened: Event.None,
			removeRecentlyOpened: async folders => { removed.push(...folders.map(folder => folder.toString())); },
		});
		const recentWorkspacesService = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);
		const dialogs: { message: string; detail?: string }[] = [];
		const trustRequests: string[] = [];
		const picker = createTestPicker(
			disposables, providersService, storage, undefined, DispatchingWorkspacePicker, {}, workspacesService, recentWorkspacesService,
			{ restoreFromSessions: false, canSelectWorkspace: async folder => { trustRequests.push(folder.toString()); return true; } },
			upcastPartial<IFileService>({
				onDidChangeFileSystemProviderRegistrations: Event.None,
				createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: Event.None, dispose: () => { } }),
				hasProvider: () => true,
				...statFolders(folder => extUri.isEqual(folder, lockedFolder) ? createFileSystemProviderError('permission denied', FileSystemProviderErrorCode.NoPermissions) : undefined),
			}),
			undefined,
			upcastPartial<IDialogService>({ info: async (message, detail) => { dialogs.push({ message, detail }); } }),
		) as DispatchingWorkspacePicker;
		picker.setSelectedWorkspace(existingFolder);

		const selected = await picker.dispatchFolder(lockedFolder, provider.id);
		const selectedFolder = picker.selectedFolderUri?.toString();
		picker.setSelectedWorkspace(lockedFolder);
		const validBeforeSend = await picker.validateSelectedWorkspace();

		assert.deepStrictEqual({
			selected,
			selectedFolder,
			validBeforeSend,
			selectedBeforeSend: picker.selectedFolderUri?.toString(),
			recents: recentWorkspacesService.getRecentWorkspaces().map(recent => recent.workspace.uri.toString()).sort(),
			removed,
			dialogs,
			trustRequests,
		}, {
			selected: false,
			selectedFolder: existingFolder.toString(),
			validBeforeSend: false,
			selectedBeforeSend: lockedFolder.toString(),
			recents: [existingFolder, lockedFolder].map(uri => uri.toString()).sort(),
			removed: [],
			dialogs: [
				{ message: 'Could not access the path', detail: `Could not access '${lockedFolder.fsPath}': permission denied` },
				{ message: 'Could not access the path', detail: `Could not access '${lockedFolder.fsPath}': permission denied` },
			],
			trustRequests: [],
		});
	});
});

suite('WorkspacePicker - Category Triggers', () => {
	const disposables = new DisposableStore();

	teardown(() => disposables.clear());

	ensureNoDisposablesAreLeakedInTestSuite();

	test('renders the selected workspace in its category and hides only configured setup categories', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const baseProvider = createMockProvider('local-1', {
			browseActions: [{
				label: 'GitHub',
				group: SESSION_WORKSPACE_GROUP_GITHUB,
				icon: Codicon.github,
				providerId: 'local-1',
				run: async () => undefined,
			}],
		});
		const provider: ISessionsProvider = {
			...baseProvider,
			resolveWorkspace: uri => {
				const workspace = baseProvider.resolveWorkspace(uri);
				return workspace ? { ...workspace, group: SESSION_WORKSPACE_GROUP_LOCAL } : undefined;
			},
		};
		providersService.setProviders([provider]);
		const folderUri = URI.file('/local/project');
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: folderUri, providerId: provider.id, checked: true }]);
		const picker = createTestPicker(disposables, providersService, storage);
		const container = document.createElement('div');

		picker.renderCategoryTriggers(container, [
			{ label: 'Folder', ariaLabel: 'Choose a folder', icon: Codicon.folder, group: SESSION_WORKSPACE_GROUP_LOCAL },
			{ label: 'Repo, Issue, or PR', ariaLabel: 'Choose a GitHub target', icon: Codicon.github, group: SESSION_WORKSPACE_GROUP_GITHUB },
			{ label: 'Remote Setup', ariaLabel: 'Choose a remote setup', icon: Codicon.radioTower, group: SESSION_WORKSPACE_GROUP_REMOTE, hideWhenWorkspaceSelected: true },
			{ ariaLabel: 'More workspace options', icon: Codicon.ellipsis },
		]);

		assert.deepStrictEqual({
			selectedFolderUri: picker.selectedFolderUri?.toString(),
			triggers: Array.from(container.querySelectorAll<HTMLElement>('.action-label')).map(trigger => ({
				label: trigger.querySelector('.sessions-chat-dropdown-label')?.textContent,
				ariaLabel: trigger.getAttribute('aria-label'),
				hidden: trigger.closest<HTMLElement>('.sessions-chat-picker-slot')?.hidden,
				hasPopup: trigger.getAttribute('aria-haspopup'),
				expanded: trigger.getAttribute('aria-expanded'),
				role: trigger.getAttribute('role'),
				tabIndex: trigger.tabIndex,
				icons: Array.from(trigger.querySelectorAll<HTMLElement>('.codicon'), icon => icon.classList.item(1)),
			})),
		}, {
			selectedFolderUri: folderUri.toString(),
			triggers: [
				{ label: 'local/project', ariaLabel: 'Folder: local/project', hidden: false, hasPopup: 'listbox', expanded: 'false', role: 'button', tabIndex: 0, icons: ['codicon-folder', 'codicon-chevron-down-compact'] },
				{ label: 'Repo, Issue, or PR', ariaLabel: 'Choose a GitHub target', hidden: false, hasPopup: 'listbox', expanded: 'false', role: 'button', tabIndex: 0, icons: ['codicon-github', 'codicon-chevron-down-compact'] },
				{ label: 'Remote Setup', ariaLabel: 'Choose a remote setup', hidden: true, hasPopup: 'listbox', expanded: 'false', role: 'button', tabIndex: 0, icons: ['codicon-radio-tower', 'codicon-chevron-down-compact'] },
				{ label: undefined, ariaLabel: 'More workspace options', hidden: false, hasPopup: 'listbox', expanded: 'false', role: 'button', tabIndex: 0, icons: ['codicon-ellipsis', 'codicon-chevron-down-compact'] },
			],
		});
	});

	for (const activation of ['click', 'Enter', ' '] as const) {
		test(`clears the workspace from the experimental trigger with ${activation}`, () => {
			const providersService = disposables.add(new MockSessionsProvidersService());
			providersService.setProviders([createMockProvider('local-1')]);
			let userSelections = 0;
			const picker = createTestPicker(disposables, providersService, undefined, undefined, undefined, undefined, undefined, undefined, {
				onUserSelection: () => userSelections++,
			});
			const container = document.createElement('div');
			document.body.appendChild(container);
			disposables.add(toDisposable(() => container.remove()));
			picker.renderCategoryTriggers(container, [{
				label: 'Workspace',
				ariaLabel: 'Choose a workspace',
				icon: Codicon.project,
				reflectsWorkspace: true,
				clearable: constObservable(true),
			}]);
			const trigger = container.querySelector<HTMLElement>('.action-label')!;
			const clearButton = container.querySelector<HTMLElement>('.sessions-workspace-clear-button')!;
			const initiallyHidden = clearButton.hidden;
			picker.setSelectedWorkspace(URI.file('/local/project'));
			const shownAfterSelection = !clearButton.hidden;
			const selections: (string | undefined)[] = [];
			disposables.add(picker.onDidSelectWorkspace(uri => selections.push(uri?.toString())));
			clearButton.focus();
			if (activation === 'click') {
				clearButton.click();
			} else {
				clearButton.dispatchEvent(new KeyboardEvent('keydown', {
					key: activation,
					keyCode: activation === 'Enter' ? 13 : 32,
					bubbles: true,
				}));
			}

			assert.deepStrictEqual({
				initiallyHidden,
				shownAfterSelection,
				selectedFolder: picker.selectedFolderUri,
				label: trigger.textContent,
				clearLabel: clearButton.getAttribute('aria-label'),
				clearHidden: clearButton.hidden,
				clearable: trigger.closest('.sessions-chat-picker-slot')?.classList.contains('workspace-clearable'),
				focused: document.activeElement === trigger,
				userSelections,
				selections,
			}, {
				initiallyHidden: true,
				shownAfterSelection: true,
				selectedFolder: undefined,
				label: 'Choose Workspace',
				clearLabel: 'Chat without a workspace',
				clearHidden: true,
				clearable: false,
				focused: true,
				userSelections: 1,
				selections: [undefined],
			});
		});
	}

	test('renders workspace clearing as a plain close icon in all theme types', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders([createMockProvider('local-1')]);
		const picker = createTestPicker(disposables, providersService);
		const container = document.createElement('div');
		container.className = 'monaco-workbench';
		container.style.setProperty('--vscode-icon-foreground', '#aabbcc');
		container.style.setProperty('--vscode-editor-background', '#001122');
		container.style.setProperty('--vscode-codiconFontSize-compact', '12px');
		document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));
		picker.renderCategoryTriggers(container, [{
			label: 'Workspace',
			ariaLabel: 'Choose a workspace',
			icon: Codicon.project,
			reflectsWorkspace: true,
			clearable: constObservable(true),
		}]);
		picker.setSelectedWorkspace(URI.file('/local/project'));
		const button = container.querySelector<HTMLElement>('.sessions-workspace-clear-button')!;
		button.focus();

		const results = ['vs', 'vs-dark', 'hc-black', 'hc-light'].map(theme => {
			container.classList.add(theme);
			const style = getWindow(button).getComputedStyle(button);
			const iconStyle = getWindow(button).getComputedStyle(button, '::before');
			const result = {
				compactCloseIcon: button.classList.contains('codicon-close-compact'),
				background: style.backgroundColor,
				iconBackground: iconStyle.backgroundColor,
				iconColor: iconStyle.color,
				iconSize: iconStyle.fontSize,
				focused: document.activeElement === button,
			};
			container.classList.remove(theme);
			return result;
		});

		assert.deepStrictEqual(results, Array(4).fill({
			compactCloseIcon: true,
			background: 'rgba(0, 0, 0, 0)',
			iconBackground: 'rgba(0, 0, 0, 0)',
			iconColor: 'rgb(170, 187, 204)',
			iconSize: '12px',
			focused: true,
		}));
	});

	suite('Workspace close button styles', () => {
		let container: HTMLElement;
		let trigger: HTMLElement;
		let button: HTMLElement;
		let picker: WorkspacePicker;
		let actionWidgetService: IActionWidgetService;

		setup(() => {
			const providersService = disposables.add(new MockSessionsProvidersService());
			providersService.setProviders([createMockProvider('local-1')]);
			let visible = false;
			let onHide: (() => void) | undefined;
			actionWidgetService = upcastPartial<IActionWidgetService>({
				get isVisible() { return visible; },
				show: (_user, _supportsPreview, _items, delegate) => {
					visible = true;
					onHide = delegate.onHide;
					trigger.blur();
				},
				hide: () => {
					visible = false;
					onHide?.();
					onHide = undefined;
				},
				updateItems: () => { },
			});
			picker = createTestPicker(disposables, providersService, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, actionWidgetService);
			container = document.createElement('div');
			container.className = 'monaco-workbench experimental-new-session-composer';
			container.style.setProperty('--vscode-toolbar-hoverBackground', '#334455');
			container.style.setProperty('--vscode-focusBorder', '#aabbcc');
			container.style.setProperty('--vscode-cornerRadius-small', '4px');
			container.style.setProperty('--vscode-strokeThickness', '1px');
			document.body.appendChild(container);
			disposables.add(toDisposable(() => container.remove()));
			picker.renderCategoryTriggers(container, [{
				label: 'Workspace',
				ariaLabel: 'Choose a workspace',
				icon: Codicon.project,
				reflectsWorkspace: true,
				clearable: constObservable(true),
				group: SESSION_WORKSPACE_GROUP_LOCAL,
			}]);
			picker.setSelectedWorkspace(URI.file('/local/project'));
			trigger = container.querySelector<HTMLElement>('.action-label')!;
			button = container.querySelector<HTMLElement>('.sessions-workspace-clear-button')!;
		});

		for (const state of ['', 'workspace-focus-visible', 'workspace-picker-open']) {
			test(`hides workspace clearing when compact and restores it when expanded with state '${state}'`, () => {
				const slot = button.parentElement!;
				const icon = trigger.querySelector<HTMLElement>('.codicon')!;
				if (state) {
					slot.classList.add(state);
				}
				const presentation = () => ({
					closeVisible: button.checkVisibility(),
					closeOpacity: getWindow(button).getComputedStyle(button).opacity,
					iconOpacity: getWindow(icon).getComputedStyle(icon).opacity,
				});
				const expanded = presentation();
				slot.classList.add('compact-picker');
				const compact = presentation();
				slot.classList.remove('compact-picker');

				assert.deepStrictEqual({ expanded, compact, restored: presentation() }, {
					expanded: { closeVisible: true, closeOpacity: state ? '1' : '0', iconOpacity: state ? '0' : '1' },
					compact: { closeVisible: false, closeOpacity: state ? '1' : '0', iconOpacity: '1' },
					restored: expanded,
				});
			});
		}

		for (const dismissal of ['trigger', 'outside'] as const) {
			test(`keeps the close icon while open and restores the workspace icon after ${dismissal} dismissal`, () => {
				const slot = button.parentElement!;
				const icon = trigger.querySelector<HTMLElement>('.codicon')!;
				const presentation = () => ({
					expanded: trigger.getAttribute('aria-expanded'),
					open: slot.classList.contains('workspace-picker-open'),
					closeOpacity: getWindow(button).getComputedStyle(button).opacity,
					closePointerEvents: getWindow(button).getComputedStyle(button).pointerEvents,
					iconOpacity: getWindow(icon).getComputedStyle(icon).opacity,
				});
				const initial = presentation();
				const matches = sinon.stub(trigger, 'matches').callThrough();
				matches.withArgs(':focus-visible').returns(false);
				disposables.add(toDisposable(() => matches.restore()));
				trigger.focus();
				trigger.click();
				const opened = presentation();
				picker.showPicker(true, trigger, SESSION_WORKSPACE_GROUP_LOCAL);
				const refreshed = presentation();
				if (dismissal === 'trigger') {
					trigger.click();
				} else {
					actionWidgetService.hide();
				}

				assert.deepStrictEqual({ initial, opened, refreshed, closed: presentation(), focused: document.activeElement === trigger }, {
					initial: { expanded: 'false', open: false, closeOpacity: '0', closePointerEvents: 'none', iconOpacity: '1' },
					opened: { expanded: 'true', open: true, closeOpacity: '1', closePointerEvents: 'auto', iconOpacity: '0' },
					refreshed: { expanded: 'true', open: true, closeOpacity: '1', closePointerEvents: 'auto', iconOpacity: '0' },
					closed: { expanded: 'false', open: false, closeOpacity: '0', closePointerEvents: 'none', iconOpacity: '1' },
					focused: true,
				});
			});
		}

		test('reveals the close icon for keyboard focus and hides it after focus leaves', function () {
			if (!document.hasFocus()) {
				this.skip();
			}

			const icon = trigger.querySelector<HTMLElement>('.codicon')!;
			const presentation = () => ({
				closeOpacity: getWindow(button).getComputedStyle(button).opacity,
				iconOpacity: getWindow(icon).getComputedStyle(icon).opacity,
			});
			trigger.focus();
			const triggerFocused = presentation();
			button.focus();
			const buttonFocused = presentation();
			button.blur();

			assert.deepStrictEqual({ triggerFocused, buttonFocused, blurred: presentation() }, {
				triggerFocused: { closeOpacity: '1', iconOpacity: '0' },
				buttonFocused: { closeOpacity: '1', iconOpacity: '0' },
				blurred: { closeOpacity: '0', iconOpacity: '1' },
			});
		});

		test('highlights independently on hover in all theme types', () => {
			const results = ['vs', 'vs-dark', 'hc-black', 'hc-light'].map(theme => {
				container.classList.add(theme);
				const highContrast = theme.startsWith('hc-');
				container.style.setProperty('--vscode-toolbar-hoverOutline', highContrast ? '#ddeeff' : 'initial');
				const restingBackground = getWindow(button).getComputedStyle(button).backgroundColor;
				const triggerBackground = getWindow(trigger).getComputedStyle(trigger).backgroundColor;
				button.classList.add('hovered');
				const style = getWindow(button).getComputedStyle(button);
				const result = {
					backgroundChanged: style.backgroundColor !== restingBackground,
					hoverBackground: style.backgroundColor,
					hoverOutline: style.outlineStyle === 'none' ? undefined : {
						color: style.outlineColor,
						style: style.outlineStyle,
						width: style.outlineWidth,
					},
					borderRadius: style.borderRadius,
					triggerBackgroundUnchanged: getWindow(trigger).getComputedStyle(trigger).backgroundColor === triggerBackground,
				};
				button.classList.remove('hovered');
				const backgroundRestored = getWindow(button).getComputedStyle(button).backgroundColor === restingBackground;
				container.classList.remove(theme);
				return { ...result, backgroundRestored };
			});

			assert.deepStrictEqual(results, [false, false, true, true].map(highContrast => ({
				backgroundChanged: true,
				hoverBackground: 'rgb(51, 68, 85)',
				hoverOutline: highContrast ? {
					color: 'rgb(221, 238, 255)',
					style: 'dashed',
					width: '1px',
				} : undefined,
				borderRadius: '4px',
				triggerBackgroundUnchanged: true,
				backgroundRestored: true,
			})));
		});

		test('preserves the focus outline during hover in all theme types', function () {
			// Hidden Electron windows do not match focus pseudo-classes; run this check in a browser.
			if (!document.hasFocus()) {
				this.skip();
			}

			const results = ['vs', 'vs-dark', 'hc-black', 'hc-light'].map(theme => {
				container.classList.add(theme);
				container.style.setProperty('--vscode-toolbar-hoverOutline', theme.startsWith('hc-') ? '#ddeeff' : 'initial');
				button.focus();
				const focusOutlineOffset = getWindow(button).getComputedStyle(button).outlineOffset;
				button.classList.add('hovered');
				const style = getWindow(button).getComputedStyle(button);
				const result = {
					focusVisible: button.matches(':focus-visible'),
					background: style.backgroundColor,
					outlineColor: style.outlineColor,
					outlineStyle: style.outlineStyle,
					outlineWidth: style.outlineWidth,
					outlineOffsetUnchanged: style.outlineOffset === focusOutlineOffset,
				};
				button.classList.remove('hovered');
				button.blur();
				container.classList.remove(theme);
				return result;
			});

			assert.deepStrictEqual(results, Array(4).fill({
				focusVisible: true,
				background: 'rgb(51, 68, 85)',
				outlineColor: 'rgb(170, 187, 204)',
				outlineStyle: 'solid',
				outlineWidth: '1px',
				outlineOffsetUnchanged: true,
			}));
		});
	});

	test('evaluates workspace tooltip callbacks at hover time with and without a focus command', async () => {
		const setupManagedHover = sinon.spy(getBaseLayerHoverDelegate(), 'setupManagedHover');
		disposables.add(toDisposable(() => setupManagedHover.restore()));
		const results = [];
		for (const focusCommand of [undefined, { id: 'sessions.focusWorkspacePicker', when: ContextKeyExpr.true(), enabled: constObservable(true) }]) {
			const providersService = disposables.add(new MockSessionsProvidersService());
			providersService.setProviders([createMockProvider('local-1')]);
			const picker = createTestPicker(disposables, providersService);
			let label = 'Initial workspace';
			let evaluations = 0;
			const container = document.createElement('div');
			picker.renderCategoryTriggers(container, [{
				label: 'Workspace',
				ariaLabel: 'Choose a workspace',
				tooltip: () => { evaluations++; return label; },
				focusCommand,
			}]);
			const renderEvaluations = evaluations;
			const target = container.querySelector('.action-item');
			const content = setupManagedHover.getCalls().find(call => call.args[1] === target)?.args[2];
			assert.ok(isManagedHoverTooltipMarkdownString(content) && typeof content.markdown === 'function');
			const initial = await content.markdown(CancellationToken.None);
			label = 'Updated workspace';
			results.push([renderEvaluations, initial, await content.markdown(CancellationToken.None), evaluations]);
		}
		assert.deepStrictEqual(results, [
			[0, 'Initial workspace', 'Updated workspace', 2],
			[0, 'Initial workspace', 'Updated workspace', 2],
		]);
	});

	test('uses toolbar and button hovers without an immediate workspace-clearing override', () => {
		const registrations: Parameters<IHoverService['setupManagedHover']>[] = [];
		const shown: Parameters<IHoverService['showInstantHover']>[] = [];
		const hoverService: IHoverService = {
			...NullHoverService,
			setupManagedHover: (...args) => {
				registrations.push(args);
				return NullHoverService.setupManagedHover(...args);
			},
			showInstantHover: (...args) => {
				shown.push(args);
				return undefined;
			},
		};
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders([createMockProvider('local-1')]);
		const picker = createTestPicker(disposables, providersService, undefined, undefined, undefined, undefined, undefined, undefined, { hoverService });
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{
			label: 'Workspace',
			ariaLabel: 'Choose a workspace',
			icon: Codicon.project,
			reflectsWorkspace: true,
			clearable: constObservable(true),
		}]);
		const clearButton = container.querySelector<HTMLElement>('.sessions-workspace-clear-button')!;
		assert.deepStrictEqual({
			customHoverRegistrations: registrations.length,
			hasToolbar: !!container.querySelector('.monaco-toolbar'),
			clearLabel: clearButton.getAttribute('aria-label'),
			shown,
		}, {
			customHoverRegistrations: 0,
			hasToolbar: true,
			clearLabel: 'Chat without a workspace',
			shown: [],
		});
	});

	test('gates workspace clearing on the live layout flag and leaves other triggers unchanged', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders([createMockProvider('local-1')]);
		const picker = createTestPicker(disposables, providersService);
		const clearable = observableValue('clearable', false);
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{
			label: 'Workspace',
			ariaLabel: 'Choose a workspace',
			icon: Codicon.project,
			reflectsWorkspace: true,
			clearable,
		}]);
		const button = container.querySelector<HTMLElement>('.sessions-workspace-clear-button')!;
		const label = () => container.querySelector('.sessions-chat-dropdown-label')?.textContent;
		const legacyEmptyLabel = label();
		clearable.set(true, undefined);
		const experimentalEmptyLabel = label();
		picker.setSelectedWorkspace(URI.file('/local/project'));
		const experimentalSelected = !button.hidden;
		clearable.set(false, undefined);

		assert.deepStrictEqual({
			legacyEmptyLabel,
			experimentalEmptyLabel,
			experimentalSelected,
			legacySelectedHidden: button.hidden,
			selectedLabel: label(),
		}, {
			legacyEmptyLabel: 'Workspace',
			experimentalEmptyLabel: 'Choose Workspace',
			experimentalSelected: true,
			legacySelectedHidden: true,
			selectedLabel: 'local/project',
		});
	});

	test('marks only an empty, optional repository trigger and updates its accessible name', () => {
		const providers = disposables.add(new MockSessionsProvidersService());
		providers.setProviders([createMockProvider('local-1')]);
		const picker = createTestPicker(disposables, providers);
		const optional = observableValue('optional', false);
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{ label: 'Select Repository', ariaLabel: 'Choose a repository', reflectsWorkspace: true, optional }]);
		const trigger = container.querySelector<HTMLElement>('.action-label')!;
		const snapshot = () => [trigger.textContent, trigger.getAttribute('aria-label'), trigger.classList.contains('workspace-optional')];
		const required = snapshot();
		optional.set(true, undefined);
		const empty = snapshot();
		picker.setSelectedWorkspace(URI.file('/local/project'));
		const selected = snapshot();
		picker.clearSelection();
		optional.set(false, undefined);
		assert.deepStrictEqual([required, empty, selected, snapshot()], [
			['Select Repository', 'Choose a repository', false],
			['Select Repository', 'Select Repository (optional)', true],
			['local/project', 'Select Repository: local/project', false],
			['Select Repository', 'Choose a repository', false],
		]);
	});

	test('updates category icon and label nodes in place when a workspace is selected', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const baseProvider = createMockProvider('local-1');
		const gitHubInfo = observableValue<{ owner: string; repo: string } | undefined>('gitHubInfo', undefined);
		providersService.setProviders([{
			...baseProvider,
			supportsLocalWorkspaces: true,
			resolveWorkspace: uri => {
				const workspace = baseProvider.resolveWorkspace(uri);
				return workspace ? {
					...workspace,
					group: SESSION_WORKSPACE_GROUP_LOCAL,
					folders: workspace.folders.map(folder => ({
						...folder,
						gitRepository: {
							uri,
							workTreeUri: uri,
							baseBranchName: 'main',
							gitHubInfo,
						},
					})),
				} : undefined;
			},
		}]);
		const picker = createTestPicker(disposables, providersService);
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [
			{ label: 'Folder', ariaLabel: 'Choose a folder', icon: Codicon.add, group: SESSION_WORKSPACE_GROUP_LOCAL },
			{ label: 'Repository', ariaLabel: 'Choose a repository', icon: Codicon.add, group: SESSION_WORKSPACE_GROUP_GITHUB, attachesContext: false },
			{ label: 'Issue/PR', ariaLabel: 'Choose an issue or pull request', icon: Codicon.add, group: SESSION_WORKSPACE_GROUP_GITHUB, attachesContext: true, hideWhenNoGitHubRepository: true },
			{ label: 'Remote Setup', ariaLabel: 'Choose a remote setup', icon: Codicon.add, group: SESSION_WORKSPACE_GROUP_REMOTE, hideWhenWorkspaceSelected: true },
		]);
		const folderTrigger = container.querySelector<HTMLElement>('[aria-label="Choose a folder"]');
		const repositoryTrigger = container.querySelector<HTMLElement>('[aria-label="Choose a repository"]');
		const iconBefore = folderTrigger?.querySelector('.codicon');
		const labelBefore = folderTrigger?.querySelector('.sessions-chat-dropdown-label');

		picker.setSelectedWorkspace(URI.file('/local/project'), { fireEvent: false, persist: false });
		const repositoryLabelBeforeMetadata = container.querySelector<HTMLElement>('[aria-label="Choose a repository"] .sessions-chat-dropdown-label')?.textContent;
		gitHubInfo.set({ owner: 'microsoft', repo: 'vscode' }, undefined);

		assert.deepStrictEqual({
			sameIconNode: folderTrigger?.querySelector('.codicon') === iconBefore,
			sameLabelNode: folderTrigger?.querySelector('.sessions-chat-dropdown-label') === labelBefore,
			iconClass: iconBefore?.className,
			label: labelBefore?.textContent,
			repositoryLabelBeforeMetadata,
			repositoryLabel: repositoryTrigger?.querySelector<HTMLElement>('.sessions-chat-dropdown-label')?.textContent,
			repositoryAriaLabel: repositoryTrigger?.getAttribute('aria-label'),
			contextLabel: container.querySelector<HTMLElement>('[aria-label="Choose an issue or pull request"] .sessions-chat-dropdown-label')?.textContent,
			contextHidden: container.querySelector<HTMLElement>('[aria-label="Choose an issue or pull request"]')?.closest<HTMLElement>('.sessions-chat-picker-slot')?.hidden,
			remoteHidden: container.querySelector<HTMLElement>('[aria-label="Choose a remote setup"]')?.closest<HTMLElement>('.sessions-chat-picker-slot')?.hidden,
		}, {
			sameIconNode: true,
			sameLabelNode: true,
			iconClass: 'codicon codicon-folder',
			label: 'local/project',
			repositoryLabelBeforeMetadata: 'Repository',
			repositoryLabel: 'microsoft/vscode',
			repositoryAriaLabel: 'Repository: microsoft/vscode',
			contextLabel: 'Issue/PR',
			contextHidden: false,
			remoteHidden: true,
		});
	});

	test('unified workspace trigger reflects the selected local, GitHub, or remote workspace', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const localProvider = createMockProvider('local-1');
		const githubProvider = createMockProvider('github-1');
		const remoteProvider = createMockProvider('remote-1');
		providersService.setProviders([
			{
				...localProvider,
				resolveWorkspace: uri => uri.scheme === 'file'
					? { ...localProvider.resolveWorkspace(uri)!, group: SESSION_WORKSPACE_GROUP_LOCAL, icon: Codicon.folder }
					: undefined,
			},
			{
				...githubProvider,
				resolveWorkspace: uri => uri.scheme === 'vscode-vfs'
					? { ...githubProvider.resolveWorkspace(uri)!, label: 'microsoft/vscode', group: SESSION_WORKSPACE_GROUP_GITHUB, icon: Codicon.remote }
					: undefined,
			},
			{
				...remoteProvider,
				resolveWorkspace: uri => uri.scheme === 'vscode-remote'
					? { ...remoteProvider.resolveWorkspace(uri)!, group: SESSION_WORKSPACE_GROUP_REMOTE, icon: Codicon.remote }
					: undefined,
			},
		]);
		const picker = createTestablePicker(disposables, providersService, true, {}, undefined, undefined);
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{
			label: 'Workspace',
			ariaLabel: 'Choose a workspace',
			icon: Codicon.project,
			reflectsWorkspace: true,
		}]);
		const trigger = container.querySelector<HTMLElement>('.action-label');
		const icon = trigger?.querySelector<HTMLElement>('.codicon');
		const label = trigger?.querySelector<HTMLElement>('.sessions-chat-dropdown-label');

		const snapshots = [{
			icon: icon?.className,
			label: label?.textContent,
			ariaLabel: trigger?.getAttribute('aria-label'),
		}];
		picker.setSelectedWorkspace(URI.file('/local/project'), { fireEvent: false, persist: false });
		snapshots.push({
			icon: icon?.className,
			label: label?.textContent,
			ariaLabel: trigger?.getAttribute('aria-label'),
		});
		picker.setSelectedWorkspace(URI.parse('vscode-vfs://github/microsoft/vscode/HEAD'), { fireEvent: false, persist: false });
		snapshots.push({
			icon: icon?.className,
			label: label?.textContent,
			ariaLabel: trigger?.getAttribute('aria-label'),
		});
		picker.setSelectedWorkspace(URI.parse('vscode-remote://ssh-remote+host/home/project'), { fireEvent: false, persist: false });
		snapshots.push({
			icon: icon?.className,
			label: label?.textContent,
			ariaLabel: trigger?.getAttribute('aria-label'),
		});

		assert.deepStrictEqual(snapshots, [
			{ icon: 'codicon codicon-project', label: 'Workspace', ariaLabel: 'Choose a workspace' },
			{ icon: 'codicon codicon-folder', label: 'local/project', ariaLabel: 'Workspace: local/project' },
			{ icon: 'codicon codicon-repo', label: 'microsoft/vscode', ariaLabel: 'Workspace: microsoft/vscode' },
			{ icon: 'codicon codicon-remote', label: 'home/project', ariaLabel: 'Workspace: home/project' },
		]);
	});

	test('keeps the selected remote workspace visible in the remote trigger', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const baseProvider = createMockProvider('agenthost-remote-1', {
			connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.connected),
		});
		providersService.setProviders([{
			...baseProvider,
			resolveWorkspace: uri => {
				const workspace = baseProvider.resolveWorkspace(uri);
				return workspace ? { ...workspace, group: SESSION_WORKSPACE_GROUP_REMOTE } : undefined;
			},
		}]);
		const picker = createTestPicker(disposables, providersService);
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [
			{ label: 'Folder', ariaLabel: 'Choose a folder', icon: Codicon.folder, group: SESSION_WORKSPACE_GROUP_LOCAL },
			{ label: 'Remote Setup', ariaLabel: 'Choose a remote setup', icon: Codicon.radioTower, group: SESSION_WORKSPACE_GROUP_REMOTE, hideWhenWorkspaceSelected: true },
		]);

		picker.setSelectedWorkspace(URI.file('/remote/project'), { fireEvent: false, persist: false });

		assert.deepStrictEqual(Array.from(container.querySelectorAll<HTMLElement>('.action-label')).map(trigger => ({
			label: trigger.querySelector('.sessions-chat-dropdown-label')?.textContent,
			hidden: trigger.closest<HTMLElement>('.sessions-chat-picker-slot')?.hidden,
		})), [
			{ label: 'Folder', hidden: false },
			{ label: 'remote/project', hidden: false },
		]);
	});

	test('uses repository metadata from another provider for the selected execution folder', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const executionProvider = createMockProvider('local-agent-host');
		const metadataProvider = createMockProvider('metadata-provider');
		const repositoryProvider = createMockProvider('repository-provider', {
			browseActions: [{
				label: 'Repository...',
				group: SESSION_WORKSPACE_GROUP_GITHUB,
				icon: Codicon.repo,
				providerId: 'repository-provider',
				attachesContext: false,
				run: async () => {
					const root = URI.parse('vscode-vfs://github/microsoft/vscode/HEAD');
					return {
						uri: root,
						label: 'microsoft/vscode',
						icon: Codicon.repo,
						group: SESSION_WORKSPACE_GROUP_GITHUB,
						folders: [{
							root,
							workingDirectory: root,
							name: 'vscode',
							description: undefined,
							gitRepository: undefined,
						}],
						requiresWorkspaceTrust: false,
						isVirtualWorkspace: true,
					};
				},
			}],
		});
		const gitHubInfo = observableValue<{ owner: string; repo: string } | undefined>('gitHubInfo', undefined);
		providersService.setProviders([
			{
				...executionProvider,
				resolveWorkspace: uri => {
					const workspace = executionProvider.resolveWorkspace(uri);
					return workspace ? { ...workspace, group: SESSION_WORKSPACE_GROUP_LOCAL } : undefined;
				},
			},
			{
				...metadataProvider,
				resolveWorkspace: uri => {
					const workspace = metadataProvider.resolveWorkspace(uri);
					return workspace ? {
						...workspace,
						group: SESSION_WORKSPACE_GROUP_LOCAL,
						folders: workspace.folders.map(folder => ({
							...folder,
							gitRepository: {
								uri,
								workTreeUri: uri,
								baseBranchName: 'main',
								gitHubInfo,
							},
						})),
					} : undefined;
				},
			},
			repositoryProvider,
		]);
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			new TestNotificationService(),
			DispatchingWorkspacePicker,
		) as DispatchingWorkspacePicker;
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [
			{ label: 'Folder', ariaLabel: 'Choose a folder', icon: Codicon.add, group: SESSION_WORKSPACE_GROUP_LOCAL },
			{ label: 'Repository', ariaLabel: 'Choose a repository', icon: Codicon.add, group: SESSION_WORKSPACE_GROUP_GITHUB, attachesContext: false },
			{ label: 'Issue/PR', ariaLabel: 'Choose an issue or pull request', icon: Codicon.add, group: SESSION_WORKSPACE_GROUP_GITHUB, attachesContext: true, hideWhenNoGitHubRepository: true },
		]);
		const repositoryTrigger = container.querySelector<HTMLElement>('[aria-label="Choose a repository"]');

		picker.setSelectedWorkspace(URI.file('/agent-host/vscode'), { fireEvent: false, providerId: executionProvider.id, persist: false });
		gitHubInfo.set({ owner: 'microsoft', repo: 'vscode' }, undefined);
		picker.setDirectFilter(SESSION_WORKSPACE_GROUP_GITHUB, false);
		await picker.dispatchItem({ browseActionIndex: 0 });
		picker.setDirectFilter(undefined);

		assert.deepStrictEqual({
			selectedFolder: picker.selectedFolderUri?.toString(),
			repositoryLabel: repositoryTrigger?.querySelector<HTMLElement>('.sessions-chat-dropdown-label')?.textContent,
			contextHidden: container.querySelector<HTMLElement>('[aria-label="Choose an issue or pull request"]')?.closest<HTMLElement>('.sessions-chat-picker-slot')?.hidden,
		}, {
			selectedFolder: URI.file('/agent-host/vscode').toString(),
			repositoryLabel: 'microsoft/vscode',
			contextHidden: false,
		});
	});

	test('hides issue and pull request context until a folder with a GitHub remote is selected', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const baseProvider = createMockProvider('local-1');
		providersService.setProviders([{
			...baseProvider,
			supportsLocalWorkspaces: true,
			resolveWorkspace: uri => {
				const workspace = baseProvider.resolveWorkspace(uri);
				return workspace ? { ...workspace, group: SESSION_WORKSPACE_GROUP_LOCAL } : undefined;
			},
		}]);
		const picker = createTestPicker(disposables, providersService);
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{
			label: 'Issue/PR',
			ariaLabel: 'Choose an issue or pull request',
			icon: Codicon.add,
			group: SESSION_WORKSPACE_GROUP_GITHUB,
			attachesContext: true,
			hideWhenNoGitHubRepository: true,
		}]);
		const triggerSlot = container.querySelector<HTMLElement>('[aria-label="Choose an issue or pull request"]')?.closest<HTMLElement>('.sessions-chat-picker-slot');
		const hiddenStates = [triggerSlot?.hidden];

		picker.setSelectedWorkspace(URI.file('/local/project'), { fireEvent: false, persist: false });
		hiddenStates.push(triggerSlot?.hidden);

		assert.deepStrictEqual(hiddenStates, [true, true]);
	});

	test('selects the first browsed folder as the primary workspace without attaching it', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const baseProvider = createMockProvider('local-1');
		providersService.setProviders([{
			...baseProvider,
			supportsLocalWorkspaces: true,
			resolveWorkspace: uri => {
				const workspace = baseProvider.resolveWorkspace(uri);
				return workspace ? { ...workspace, group: SESSION_WORKSPACE_GROUP_LOCAL } : undefined;
			},
		}]);
		const folder = URI.file('/local/project');
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			new TestNotificationService(),
			DispatchingWorkspacePicker,
			{ showOpenDialog: async () => [folder] },
		) as DispatchingWorkspacePicker;
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [
			{ label: 'Folder', ariaLabel: 'Choose a folder', icon: Codicon.add, group: SESSION_WORKSPACE_GROUP_LOCAL },
			{ label: 'Repository', ariaLabel: 'Choose a repository', icon: Codicon.add, group: SESSION_WORKSPACE_GROUP_GITHUB, attachesContext: false },
		]);
		const workspaceSelections: URI[] = [];
		const folderContexts: URI[] = [];
		disposables.add(picker.onDidSelectWorkspace(uri => uri && workspaceSelections.push(uri)));
		disposables.add(picker.onDidSelectFolderContext(uri => folderContexts.push(uri)));

		picker.setDirectFilter(undefined, false);
		picker.selectTab(SESSION_WORKSPACE_GROUP_LOCAL);
		await picker.dispatchItem({ browseActionIndex: 0 });

		assert.deepStrictEqual({
			selectedFolder: picker.selectedFolderUri?.toString(),
			pills: Array.from(container.querySelectorAll<HTMLElement>('.sessions-chat-dropdown-label')).map(element => element.textContent),
			workspaceSelections: workspaceSelections.map(uri => uri.toString()),
			folderContexts: folderContexts.map(uri => uri.toString()),
		}, {
			selectedFolder: folder.toString(),
			pills: ['local/project', 'Repository'],
			workspaceSelections: [folder.toString()],
			folderContexts: [],
		});
	});

	test('keeps the primary folder and counts later folders attached as context', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const baseProvider = createMockProvider('local-1');
		providersService.setProviders([{
			...baseProvider,
			supportsLocalWorkspaces: true,
			resolveWorkspace: uri => {
				const workspace = baseProvider.resolveWorkspace(uri);
				return workspace ? { ...workspace, group: SESSION_WORKSPACE_GROUP_LOCAL } : undefined;
			},
		}]);
		const primaryFolder = URI.file('/local/primary');
		const additionalFolder = URI.file('/local/additional');
		const otherFolder = URI.file('/local/other');
		let folderToAttach = additionalFolder;
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			new TestNotificationService(),
			DispatchingWorkspacePicker,
			{ showOpenDialog: async () => [folderToAttach] },
		) as DispatchingWorkspacePicker;
		picker.setSelectedWorkspace(primaryFolder, { fireEvent: false, persist: false });
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{
			label: 'Workspace',
			ariaLabel: 'Choose a workspace',
			icon: Codicon.project,
			reflectsWorkspace: true,
			attachesContext: false,
		}]);
		const folderContexts: URI[] = [];
		const removedContextIds: string[] = [];
		disposables.add(picker.onDidSelectFolderContext(uri => folderContexts.push(uri)));
		disposables.add(picker.onDidRemoveAttachedContext(id => removedContextIds.push(id)));

		picker.setDirectFilter(undefined, false);
		picker.selectTab(SESSION_WORKSPACE_GROUP_LOCAL);
		await picker.dispatchItem({ browseActionIndex: 0, attachAsContext: true });
		folderToAttach = otherFolder;
		picker.setDirectFilter(undefined, false);
		picker.selectTab(SESSION_WORKSPACE_GROUP_LOCAL);
		await picker.dispatchItem({ browseActionIndex: 0, attachAsContext: true });
		const labelsBeforeRemove = Array.from(container.querySelectorAll<HTMLElement>('.sessions-chat-dropdown-label')).map(element => element.textContent);
		const badgeBeforeRemove = container.querySelector<HTMLElement>('.monaco-count-badge')?.textContent;
		const otherAttachment: IChatRequestVariableEntry = {
			kind: 'directory',
			id: getAdditionalFolderContextId(otherFolder),
			name: 'other',
			value: otherFolder,
		};
		picker.syncAttachedContext([otherAttachment]);
		const badgeAfterRemove = container.querySelector<HTMLElement>('.monaco-count-badge')?.textContent;
		const restoredAttachment: IChatRequestVariableEntry = {
			kind: 'directory',
			id: getAdditionalFolderContextId(additionalFolder),
			name: 'additional',
			value: additionalFolder,
		};
		picker.syncAttachedContext([otherAttachment, restoredAttachment]);
		const badgeAfterRestore = container.querySelector<HTMLElement>('.monaco-count-badge')?.textContent;
		picker.setSelectedWorkspace(additionalFolder, { fireEvent: false, persist: false });

		assert.deepStrictEqual({
			selectedFolder: picker.selectedFolderUri?.toString(),
			labelsBeforeRemove,
			labels: Array.from(container.querySelectorAll<HTMLElement>('.sessions-chat-dropdown-label')).map(element => element.textContent),
			badgeBeforeRemove,
			badgeAfterRemove,
			badgeAfterRestore,
			badgeAfterSelectingAttachedFolder: container.querySelector<HTMLElement>('.monaco-count-badge')?.textContent,
			folderContexts: folderContexts.map(uri => uri.toString()),
			removedContextIds,
		}, {
			selectedFolder: additionalFolder.toString(),
			labelsBeforeRemove: ['local/primary'],
			labels: ['local/additional'],
			badgeBeforeRemove: '2',
			badgeAfterRemove: '1',
			badgeAfterRestore: '2',
			badgeAfterSelectingAttachedFolder: '1',
			folderContexts: [additionalFolder.toString(), otherFolder.toString()],
			removedContextIds: [
				getAdditionalFolderContextId(additionalFolder),
			],
		});
	});

	test('restores additional folder context when its provider registers later', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const picker = createTestPicker(disposables, providersService);
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [
			{ label: 'Folder', ariaLabel: 'Choose a folder', icon: Codicon.add, group: SESSION_WORKSPACE_GROUP_LOCAL },
			{ label: 'Workspace', ariaLabel: 'Choose a workspace', icon: Codicon.project, reflectsWorkspace: true },
		]);
		// The workspace trigger counts the folders attached as context
		const attachedCount = () => container.querySelector<HTMLElement>('.sessions-workspace-picker-trigger .monaco-count-badge')?.textContent;
		const folder = URI.file('/local/delayed');
		picker.syncAttachedContext([{
			kind: 'directory',
			id: getAdditionalFolderContextId(folder),
			name: 'delayed',
			value: folder,
		}]);
		const beforeProvider = attachedCount();
		const baseProvider = createMockProvider('local-1');

		providersService.setProviders([{
			...baseProvider,
			supportsLocalWorkspaces: true,
			resolveWorkspace: uri => {
				const workspace = baseProvider.resolveWorkspace(uri);
				return workspace ? { ...workspace, group: SESSION_WORKSPACE_GROUP_LOCAL } : undefined;
			},
		}]);

		assert.deepStrictEqual({
			beforeProvider,
			afterProvider: attachedCount(),
			pills: Array.from(container.querySelectorAll<HTMLElement>('.sessions-chat-dropdown-label')).map(element => element.textContent),
			badge: container.querySelector<HTMLElement>('.sessions-workspace-category-picker-slot:not(.sessions-workspace-picker-trigger) .monaco-count-badge')?.textContent,
		}, {
			beforeProvider: undefined,
			afterProvider: '1',
			pills: ['Folder', 'Workspace'],
			badge: undefined,
		});
	});

	test('routes each category trigger to its workspace group', () => {
		class CapturingWorkspacePicker extends WorkspacePicker {
			readonly opens: Array<{ anchor: HTMLElement | undefined; preferredGroup: string | undefined; attachesContext: boolean | undefined }> = [];

			override showPicker(_force = false, anchor?: HTMLElement, preferredGroup?: string, attachesContext?: boolean): void {
				this.opens.push({ anchor, preferredGroup, attachesContext });
			}
		}

		const providersService = disposables.add(new MockSessionsProvidersService());
		const localProvider = createMockProvider('local-1');
		providersService.setProviders([{
			...localProvider,
			resolveWorkspace: uri => {
				const workspace = localProvider.resolveWorkspace(uri);
				return workspace ? { ...workspace, group: SESSION_WORKSPACE_GROUP_LOCAL } : undefined;
			},
		}]);
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			new TestNotificationService(),
			CapturingWorkspacePicker,
		) as CapturingWorkspacePicker;
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [
			{ label: 'Folder', ariaLabel: 'Choose a folder', icon: Codicon.folder, group: SESSION_WORKSPACE_GROUP_LOCAL },
			{ label: 'Repository', ariaLabel: 'Choose a GitHub repository', icon: Codicon.github, group: SESSION_WORKSPACE_GROUP_GITHUB, attachesContext: false },
			{ label: 'Issue or PR', ariaLabel: 'Choose a GitHub issue or pull request', icon: Codicon.github, group: SESSION_WORKSPACE_GROUP_GITHUB, attachesContext: true },
			{ label: 'Remote Setup', ariaLabel: 'Choose a remote setup', icon: Codicon.radioTower, group: SESSION_WORKSPACE_GROUP_REMOTE },
			{ ariaLabel: 'More workspace options', icon: Codicon.ellipsis },
		]);
		const triggers = Array.from(container.querySelectorAll<HTMLElement>('.action-label'));

		for (const trigger of triggers) {
			trigger.click();
		}
		picker.setSelectedWorkspace(URI.file('/local/project'), { fireEvent: false, persist: false });
		triggers[0].click();

		assert.deepStrictEqual(picker.opens.map(open => ({
			ariaLabel: open.anchor?.getAttribute('aria-label'),
			preferredGroup: open.preferredGroup,
			attachesContext: open.attachesContext,
		})), [
			{ ariaLabel: 'Folder: local/project', preferredGroup: SESSION_WORKSPACE_GROUP_LOCAL, attachesContext: undefined },
			{ ariaLabel: 'Choose a GitHub repository', preferredGroup: SESSION_WORKSPACE_GROUP_GITHUB, attachesContext: false },
			{ ariaLabel: 'Choose a GitHub issue or pull request', preferredGroup: SESSION_WORKSPACE_GROUP_GITHUB, attachesContext: true },
			{ ariaLabel: 'Choose a remote setup', preferredGroup: SESSION_WORKSPACE_GROUP_REMOTE, attachesContext: undefined },
			{ ariaLabel: 'More workspace options', preferredGroup: undefined, attachesContext: undefined },
			{ ariaLabel: 'Folder: local/project', preferredGroup: SESSION_WORKSPACE_GROUP_LOCAL, attachesContext: undefined },
		]);
	});

	test('opens category menus directly, switches between pills, and toggles the active pill', () => {
		class CapturingActionWidgetService extends mock<IActionWidgetService>() {
			override isVisible = false;
			readonly shownLabels: string[][] = [];
			private onHide: (() => void) | undefined;

			override show<T>(_user: string, _supportsPreview: boolean, items: readonly IActionListItem<T>[], delegate: IActionListDelegate<T>): void {
				this.onHide?.();
				this.onHide = delegate.onHide;
				this.shownLabels.push(items.flatMap(item => item.label ? [item.label] : []));
				this.isVisible = true;
			}

			override hide(): void {
				this.isVisible = false;
				this.onHide?.();
				this.onHide = undefined;
			}

			override updateItems<T>(items: readonly IActionListItem<T>[]): void {
				this.shownLabels.push(items.flatMap(item => item.label ? [item.label] : []));
			}
		}

		const actionWidgetService = new CapturingActionWidgetService();
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders([{
			...createMockProvider('local-1', {
				browseActions: [makeBrowseAction('local-1', SESSION_WORKSPACE_GROUP_GITHUB, 'Select GitHub target')],
			}),
			supportsLocalWorkspaces: true,
		}]);
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			new TestNotificationService(),
			WorkspacePicker,
			{},
			undefined,
			undefined,
			{},
			upcastPartial<IFileService>({
				onDidChangeFileSystemProviderRegistrations: Event.None,
				createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: Event.None, dispose: () => { } }),
				hasProvider: () => true,
				...statFolders(() => undefined),
			}),
			actionWidgetService,
		);
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [
			{ label: 'Folder', ariaLabel: 'Choose a folder', icon: Codicon.folder, group: SESSION_WORKSPACE_GROUP_LOCAL },
			{ label: 'Repo, Issue, or PR', ariaLabel: 'Choose a GitHub target', icon: Codicon.github, group: SESSION_WORKSPACE_GROUP_GITHUB },
			{ ariaLabel: 'More workspace options', icon: Codicon.ellipsis },
		]);
		const [folder, github, more] = Array.from(container.querySelectorAll<HTMLElement>('.action-label'));

		folder.click();
		github.click();
		github.click();
		more.click();
		more.click();

		assert.deepStrictEqual({
			shownLabels: actionWidgetService.shownLabels,
			expanded: [folder, github, more].map(trigger => trigger.getAttribute('aria-expanded')),
			visible: actionWidgetService.isVisible,
		}, {
			shownLabels: [['Open Folder...', 'Open Workspace from File...'], ['Select GitHub target'], ['Open Folder...', 'Open Workspace from File...', 'Select GitHub target']],
			expanded: ['false', 'false', 'false'],
			visible: false,
		});
	});

	test('hides the category menu before opening an issue or pull request picker', async () => {
		class SelectingActionWidgetService extends mock<IActionWidgetService>() {
			override isVisible = false;
			private readonly selections = new Map<string, () => void>();
			private onHide: (() => void) | undefined;

			override show<T>(_user: string, _supportsPreview: boolean, items: readonly IActionListItem<T>[], delegate: IActionListDelegate<T>): void {
				this.selections.clear();
				for (const item of items) {
					const actionItem = item.item;
					if (item.label && actionItem) {
						this.selections.set(item.label, () => delegate.onSelect(actionItem));
					}
				}
				this.onHide = delegate.onHide;
				this.isVisible = true;
			}

			override hide(): void {
				this.isVisible = false;
				this.onHide?.();
				this.onHide = undefined;
			}

			select(label: string): void {
				const select = this.selections.get(label);
				assert.ok(select);
				select();
			}
		}

		const actionWidgetService = new SelectingActionWidgetService();
		const pickerVisibilityWhenBrowseRuns: boolean[] = [];
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders([createMockProvider('p1', {
			browseActions: [{
				...makeBrowseAction('p1', SESSION_WORKSPACE_GROUP_GITHUB, 'Issue...'),
				attachesContext: true,
				run: async () => {
					pickerVisibilityWhenBrowseRuns.push(actionWidgetService.isVisible);
					return undefined;
				},
			}],
		})]);
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			new TestNotificationService(),
			WorkspacePicker,
			{},
			undefined,
			undefined,
			{},
			upcastPartial<IFileService>({
				onDidChangeFileSystemProviderRegistrations: Event.None,
				createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: Event.None, dispose: () => { } }),
				hasProvider: () => true,
				...statFolders(() => undefined),
			}),
			actionWidgetService,
		);
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{
			label: 'Issue/PR',
			ariaLabel: 'Attach an issue or pull request',
			icon: Codicon.add,
			group: SESSION_WORKSPACE_GROUP_GITHUB,
			attachesContext: true,
		}]);

		container.querySelector<HTMLElement>('.action-label')?.click();
		actionWidgetService.select('Issue');
		await Promise.resolve();

		assert.deepStrictEqual({
			pickerVisibilityWhenBrowseRuns,
			categoryMenuVisible: actionWidgetService.isVisible,
		}, {
			pickerVisibilityWhenBrowseRuns: [false],
			categoryMenuVisible: false,
		});
	});

	test('repository trigger respects the GitHub sign-in action before direct browsing', () => {
		class CapturingActionWidgetService extends mock<IActionWidgetService>() {
			override isVisible = false;
			readonly shownLabels: string[][] = [];

			override show<T>(_user: string, _supportsPreview: boolean, items: readonly IActionListItem<T>[]): void {
				this.shownLabels.push(items.flatMap(item => item.label ? [item.label] : []));
				this.isVisible = true;
			}

			override hide(): void {
				this.isVisible = false;
			}

			override updateItems(): void { }
		}

		let browseCalls = 0;
		const actionWidgetService = new CapturingActionWidgetService();
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders([createMockProvider('default-copilot', {
			browseActions: [{
				...makeBrowseAction('default-copilot', SESSION_WORKSPACE_GROUP_GITHUB, 'Repository...'),
				attachesContext: false,
				run: async () => {
					browseCalls++;
					return undefined;
				},
			}],
		})]);
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			new TestNotificationService(),
			WorkspacePicker,
			{},
			undefined,
			undefined,
			{
				getWorkspaceGroupAction: group => group === SESSION_WORKSPACE_GROUP_GITHUB ? {
					label: 'Sign in to GitHub',
					icon: Codicon.signIn,
					commandId: AGENTIC_SIGN_IN_COMMAND_ID,
					hideWorkspaceItems: true,
				} : undefined,
			},
			undefined,
			actionWidgetService,
		);
		const trigger = document.createElement('button');

		picker.showPicker(false, trigger, SESSION_WORKSPACE_GROUP_GITHUB, false);

		assert.deepStrictEqual({
			browseCalls,
			shownLabels: actionWidgetService.shownLabels,
		}, {
			browseCalls: 0,
			shownLabels: [['Sign in to GitHub']],
		});
	});

	test('shows a GitHub loading state and refreshes when its provider registers', () => {
		class CapturingActionWidgetService extends mock<IActionWidgetService>() {
			override isVisible = false;
			readonly shownLabels: string[][] = [];
			private onHide: (() => void) | undefined;

			override show<T>(_user: string, _supportsPreview: boolean, items: readonly IActionListItem<T>[], delegate: IActionListDelegate<T>): void {
				this.onHide = delegate.onHide;
				this.shownLabels.push(items.flatMap(item => item.label ? [item.label] : []));
				this.isVisible = true;
			}

			override hide(): void {
				this.isVisible = false;
				this.onHide?.();
				this.onHide = undefined;
			}

			override updateItems<T>(items: readonly IActionListItem<T>[]): void {
				this.shownLabels.push(items.flatMap(item => item.label ? [item.label] : []));
			}
		}

		const actionWidgetService = new CapturingActionWidgetService();
		const providersService = disposables.add(new MockSessionsProvidersService());
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			new TestNotificationService(),
			WorkspacePicker,
			{},
			undefined,
			undefined,
			{},
			upcastPartial<IFileService>({
				onDidChangeFileSystemProviderRegistrations: Event.None,
				createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: Event.None, dispose: () => { } }),
				hasProvider: () => true,
				...statFolders(() => undefined),
			}),
			actionWidgetService,
		);
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{
			label: 'Repo, Issue, or PR',
			ariaLabel: 'Choose a GitHub target',
			icon: Codicon.github,
			group: SESSION_WORKSPACE_GROUP_GITHUB,
		}]);

		container.querySelector<HTMLElement>('.action-label')?.click();
		providersService.setProviders([
			createMockProvider('local-1', {
				browseActions: [makeBrowseAction('local-1', SESSION_WORKSPACE_GROUP_GITHUB, 'Select GitHub target')],
			}),
		]);

		assert.deepStrictEqual(actionWidgetService.shownLabels, [
			['GitHub repositories are still loading'],
			['Select GitHub target'],
		]);
	});

	test('keeps a folder selected and counts multiple GitHub context attachments', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const localBaseProvider = createMockProvider('local-1');
		const localProvider: ISessionsProvider = {
			...localBaseProvider,
			resolveWorkspace: uri => {
				const workspace = localBaseProvider.resolveWorkspace(uri);
				return workspace ? {
					...workspace,
					group: SESSION_WORKSPACE_GROUP_LOCAL,
					folders: workspace.folders.map(folder => ({
						...folder,
						gitRepository: {
							uri,
							workTreeUri: uri,
							baseBranchName: 'main',
							gitHubInfo: constObservable({ owner: 'microsoft', repo: 'vscode' }),
						},
					})),
				} : undefined;
			},
		};
		let currentWorkspace: ISessionWorkspace | undefined;
		const createGitHubContext = (path: string, label: string, icon: ThemeIcon): ISessionWorkspace => ({
			uri: URI.parse(`https://github.com/microsoft/vscode/${path}`),
			label,
			icon,
			group: SESSION_WORKSPACE_GROUP_GITHUB,
			folders: [{
				root: URI.parse('vscode-vfs://github/microsoft/vscode/HEAD'),
				workingDirectory: URI.parse('vscode-vfs://github/microsoft/vscode/HEAD'),
				name: 'vscode',
				description: undefined,
				gitRepository: undefined,
			}],
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: true,
		});
		const githubProvider = createMockProvider('default-copilot', {
			browseActions: [
				{
					label: 'Repository...',
					group: SESSION_WORKSPACE_GROUP_GITHUB,
					icon: Codicon.repo,
					providerId: 'default-copilot',
					attachesContext: false,
					run: async () => undefined,
				},
				{
					label: 'Issue...',
					group: SESSION_WORKSPACE_GROUP_GITHUB,
					icon: Codicon.issues,
					providerId: 'default-copilot',
					attachesContext: true,
					run: async workspace => {
						currentWorkspace = workspace;
						return createGitHubContext('issues/332805', 'microsoft/vscode#332805', Codicon.issues);
					},
				},
				{
					label: 'Pull Request...',
					group: SESSION_WORKSPACE_GROUP_GITHUB,
					icon: Codicon.gitPullRequest,
					providerId: 'default-copilot',
					attachesContext: true,
					run: async workspace => {
						currentWorkspace = workspace;
						return createGitHubContext('pull/1', 'microsoft/vscode#1', Codicon.gitPullRequest);
					},
				},
			],
		});
		providersService.setProviders([localProvider, githubProvider]);
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			new TestNotificationService(),
			DispatchingWorkspacePicker,
		) as DispatchingWorkspacePicker;
		const contexts: ISessionWorkspace[] = [];
		disposables.add(picker.onDidSelectContext(context => contexts.push(context)));
		picker.setSelectedWorkspace(URI.file('/local/project'), { fireEvent: false, persist: false });
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{
			label: 'Issue/PR',
			ariaLabel: 'Choose an issue or pull request',
			icon: Codicon.add,
			hideIconWhenAttached: true,
			group: SESSION_WORKSPACE_GROUP_GITHUB,
			attachesContext: true,
			hideWhenNoGitHubRepository: true,
		}]);

		picker.setDirectFilter(SESSION_WORKSPACE_GROUP_GITHUB, true);
		const pullRequestSelection = picker.dispatchItem({ browseActionIndex: 1 });
		picker.setDirectFilter(undefined);
		await pullRequestSelection;
		const contextTrigger = container.querySelector<HTMLElement>('.action-label');
		const getContextTriggerSnapshot = () => ({
			label: contextTrigger?.querySelector('.sessions-chat-dropdown-label')?.textContent,
			icon: contextTrigger?.querySelector('.codicon:not(.sessions-chat-dropdown-chevron)')?.className,
			badge: contextTrigger?.querySelector('.monaco-count-badge')?.textContent,
			ariaLabel: contextTrigger?.getAttribute('aria-label'),
		});
		const triggerSnapshots = [getContextTriggerSnapshot()];
		picker.setDirectFilter(SESSION_WORKSPACE_GROUP_GITHUB, true);
		const issueSelection = picker.dispatchItem({ browseActionIndex: 0 });
		picker.setDirectFilter(undefined);
		await issueSelection;
		triggerSnapshots.push(getContextTriggerSnapshot());
		const attachments = contexts
			.filter(context => context.uri.path !== '/microsoft/vscode/pull/1')
			.map(context => toPasteVariableEntry(context.label, `GitHub context: ${context.uri.toString()}`, {
				id: `github-context:${context.uri.toString()}`,
			}));
		picker.syncAttachedContext(attachments);
		triggerSnapshots.push(getContextTriggerSnapshot());
		picker.syncAttachedContext([]);
		triggerSnapshots.push(getContextTriggerSnapshot());

		assert.deepStrictEqual({
			selectedFolder: picker.selectedFolderUri?.path,
			currentWorkspace: currentWorkspace?.folders[0]?.root.path,
			contexts: contexts.map(context => context.uri.toString()),
			triggerSnapshots,
			petPlatforms: picker.getChatPetPlatformElements().map(element => element.getAttribute('aria-label')),
		}, {
			selectedFolder: '/local/project',
			currentWorkspace: '/local/project',
			contexts: [
				'https://github.com/microsoft/vscode/pull/1',
				'https://github.com/microsoft/vscode/issues/332805',
			],
			triggerSnapshots: [
				{ label: 'Issue/PR', icon: undefined, badge: '1', ariaLabel: 'Choose an issue or pull request, 1 attached' },
				{ label: 'Issue/PR', icon: undefined, badge: '2', ariaLabel: 'Choose an issue or pull request, 2 attached' },
				{ label: 'Issue/PR', icon: undefined, badge: '1', ariaLabel: 'Choose an issue or pull request, 1 attached' },
				{ label: 'Issue/PR', icon: 'codicon codicon-add', badge: undefined, ariaLabel: 'Choose an issue or pull request' },
			],
			petPlatforms: ['Choose an issue or pull request'],
		});
	});

	test('updates the issue and pull request trigger when attached context is synchronized directly', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const picker = createTestPicker(disposables, providersService);
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{
			label: 'Issue/PR',
			ariaLabel: 'Choose an issue or pull request',
			icon: Codicon.add,
			hideIconWhenAttached: true,
			group: SESSION_WORKSPACE_GROUP_GITHUB,
			attachesContext: true,
		}]);
		const contextTrigger = container.querySelector<HTMLElement>('.action-label');
		const getContextTriggerSnapshot = () => ({
			icon: contextTrigger?.querySelector('.codicon:not(.sessions-chat-dropdown-chevron)')?.className,
			badge: contextTrigger?.querySelector('.monaco-count-badge')?.textContent,
			ariaLabel: contextTrigger?.getAttribute('aria-label'),
		});
		const triggerSnapshots = [getContextTriggerSnapshot()];

		picker.syncAttachedContext([toPasteVariableEntry('microsoft/vscode#1', 'GitHub context', {
			id: 'github-context:https://github.com/microsoft/vscode/pull/1',
		})]);
		triggerSnapshots.push(getContextTriggerSnapshot());
		picker.syncAttachedContext([]);
		triggerSnapshots.push(getContextTriggerSnapshot());

		assert.deepStrictEqual(triggerSnapshots, [
			{ icon: 'codicon codicon-add', badge: undefined, ariaLabel: 'Choose an issue or pull request' },
			{ icon: undefined, badge: '1', ariaLabel: 'Choose an issue or pull request, 1 attached' },
			{ icon: 'codicon codicon-add', badge: undefined, ariaLabel: 'Choose an issue or pull request' },
		]);
	});

	test('selects the first repository as the primary virtual workspace', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const repositoryUri = URI.parse('vscode-vfs://github/microsoft/vscode/HEAD');
		const repositoryWorkspace: ISessionWorkspace = {
			uri: URI.parse('https://github.com/microsoft/vscode'),
			label: 'microsoft/vscode',
			icon: Codicon.repo,
			group: SESSION_WORKSPACE_GROUP_GITHUB,
			folders: [{
				root: repositoryUri,
				workingDirectory: repositoryUri,
				name: 'vscode',
				description: undefined,
				gitRepository: undefined,
			}],
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: true,
		};
		const baseProvider = createMockProvider('default-copilot', {
			browseActions: [{
				label: 'Repository...',
				group: SESSION_WORKSPACE_GROUP_GITHUB,
				icon: Codicon.repo,
				providerId: 'default-copilot',
				attachesContext: false,
				run: async () => repositoryWorkspace,
			}],
		});
		const provider: ISessionsProvider = {
			...baseProvider,
			resolveWorkspace: uri => uri.toString() === repositoryUri.toString()
				? repositoryWorkspace
				: baseProvider.resolveWorkspace(uri),
		};
		providersService.setProviders([provider]);
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			new TestNotificationService(),
			DispatchingWorkspacePicker,
		) as DispatchingWorkspacePicker;
		picker.setDirectFilter(SESSION_WORKSPACE_GROUP_GITHUB, false);
		// Each repository attached as context, rather than selected
		const attachedContextWorkspaces: ISessionWorkspace[] = [];
		disposables.add(picker.onDidSelectRepositoryContext(context => attachedContextWorkspaces.push(context.workspace)));

		await picker.dispatchItem({ browseActionIndex: 0 });
		const firstSelection = {
			selectedFolder: picker.selectedFolderUri?.toString(),
			selectedProvider: picker.selectedResolved?.providerId,
			attachedContextWorkspaces: [...attachedContextWorkspaces],
		};

		picker.setSelectedWorkspace(URI.file('/copilot/current'), { fireEvent: false, persist: false });
		picker.setDirectFilter(undefined);
		await picker.dispatchItem({ browseActionIndex: 0 });

		assert.deepStrictEqual({
			firstSelection,
			replacementSelection: {
				selectedFolder: picker.selectedFolderUri?.toString(),
				selectedProvider: picker.selectedResolved?.providerId,
				attachedContextWorkspaces,
			},
		}, {
			firstSelection: {
				selectedFolder: repositoryUri.toString(),
				selectedProvider: provider.id,
				attachedContextWorkspaces: [],
			},
			replacementSelection: {
				selectedFolder: repositoryUri.toString(),
				selectedProvider: provider.id,
				attachedContextWorkspaces: [],
			},
		});
	});

	test('selecting repositories preserves a matching folder and adds later repositories as pills', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const localUri = URI.file('/local/vscode');
		const localBaseProvider = createMockProvider('local-1');
		const localProvider: ISessionsProvider = {
			...localBaseProvider,
			resolveWorkspace: uri => {
				const workspace = localBaseProvider.resolveWorkspace(uri);
				return workspace ? {
					...workspace,
					group: SESSION_WORKSPACE_GROUP_LOCAL,
					folders: workspace.folders.map(folder => ({
						...folder,
						gitRepository: {
							uri,
							workTreeUri: uri,
							baseBranchName: 'main',
							gitHubInfo: constObservable({ owner: 'microsoft', repo: 'vscode' }),
						},
					})),
				} : undefined;
			},
		};
		let repositoryId = 'microsoft/vscode';
		const browseHook: { onBrowse?: () => void } = {};
		const createRepositoryWorkspace = (id: string): ISessionWorkspace => {
			const repositoryUri = URI.parse(`vscode-vfs://github/${id}/HEAD`);
			return {
				uri: URI.parse(`https://github.com/${id}`),
				label: id,
				icon: Codicon.repo,
				group: SESSION_WORKSPACE_GROUP_GITHUB,
				folders: [{
					root: repositoryUri,
					workingDirectory: repositoryUri,
					name: id.split('/')[1],
					description: undefined,
					gitRepository: undefined,
				}],
				requiresWorkspaceTrust: false,
				isVirtualWorkspace: true,
			};
		};
		const githubBaseProvider = createMockProvider('default-copilot', {
			browseActions: [{
				label: 'Repository...',
				group: SESSION_WORKSPACE_GROUP_GITHUB,
				icon: Codicon.repo,
				providerId: 'default-copilot',
				attachesContext: false,
				supportsContextAttachment: true,
				run: async () => {
					// Mirrors the real popup: the action widget hides while the
					// repository quick pick is open, resetting the direct filter.
					browseHook.onBrowse?.();
					return createRepositoryWorkspace(repositoryId);
				},
			}],
		});
		const githubProvider: ISessionsProvider = {
			...githubBaseProvider,
			resolveWorkspace: uri => {
				if (uri.scheme !== 'vscode-vfs') {
					return githubBaseProvider.resolveWorkspace(uri);
				}
				const [, owner, repository] = uri.path.split('/');
				return owner && repository ? createRepositoryWorkspace(`${owner}/${repository}`) : undefined;
			},
		};
		providersService.setProviders([localProvider, githubProvider]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: localUri, providerId: localProvider.id, checked: false }]);
		const picker = createTestPicker(
			disposables,
			providersService,
			storage,
			new TestNotificationService(),
			DispatchingWorkspacePicker,
		) as DispatchingWorkspacePicker;
		picker.setSelectedWorkspace(localUri, { fireEvent: false, persist: false });
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [
			{ label: 'Workspace', ariaLabel: 'Choose a workspace', icon: Codicon.project, reflectsWorkspace: true, attachesContext: false },
			{ label: 'Issue/PR', ariaLabel: 'Choose an issue or pull request', icon: Codicon.add, group: SESSION_WORKSPACE_GROUP_GITHUB, attachesContext: true },
		]);
		const contexts: ISessionWorkspace[] = [];
		const repositoryContexts: Array<{ workspace: ISessionWorkspace; providerId: string }> = [];
		const removedContextIds: string[] = [];
		disposables.add(picker.onDidSelectContext(context => contexts.push(context)));
		disposables.add(picker.onDidSelectRepositoryContext(context => repositoryContexts.push(context)));
		disposables.add(picker.onDidRemoveAttachedContext(id => removedContextIds.push(id)));
		browseHook.onBrowse = () => picker.setDirectFilter(undefined);

		picker.setDirectFilter(undefined, false);
		picker.selectTab(SESSION_WORKSPACE_GROUP_GITHUB);
		await picker.dispatchItem({ browseActionIndex: 0, attachAsContext: true });
		repositoryId = 'microsoft/other';
		picker.setDirectFilter(undefined, false);
		picker.selectTab(SESSION_WORKSPACE_GROUP_GITHUB);
		await picker.dispatchItem({ browseActionIndex: 0, attachAsContext: true });
		const labels = Array.from(container.querySelectorAll<HTMLElement>('.sessions-chat-dropdown-label')).map(element => element.textContent);
		const badgeBeforeRemove = container.querySelector<HTMLElement>('.sessions-workspace-picker-trigger .monaco-count-badge')?.textContent;
		const firstRepository = repositoryContexts[0];
		const secondRepository = repositoryContexts[1];
		assert.ok(firstRepository);
		assert.ok(secondRepository);
		const firstAttachment: IChatRequestVariableEntry = {
			kind: 'generic',
			id: getAdditionalRepositoryContextId(firstRepository.workspace.uri),
			name: firstRepository.workspace.label,
			value: firstRepository.workspace.folders[0].root,
		};
		const secondAttachment: IChatRequestVariableEntry = {
			kind: 'generic',
			id: getAdditionalRepositoryContextId(secondRepository.workspace.uri),
			name: secondRepository.workspace.label,
			value: secondRepository.workspace.folders[0].root,
		};
		picker.syncAttachedContext([firstAttachment]);
		const badgeAfterRemove = container.querySelector<HTMLElement>('.sessions-workspace-picker-trigger .monaco-count-badge')?.textContent;
		picker.syncAttachedContext([secondAttachment]);
		const badgeAfterRestore = container.querySelector<HTMLElement>('.sessions-workspace-picker-trigger .monaco-count-badge')?.textContent;
		picker.syncAttachedContext([]);

		assert.deepStrictEqual({
			selectedFolder: picker.selectedFolderUri?.toString(),
			selectedProvider: picker.selectedResolved?.providerId,
			labels,
			badgeBeforeRemove,
			badgeAfterRemove,
			badgeAfterRestore,
			badgeAfterClear: container.querySelector<HTMLElement>('.sessions-workspace-picker-trigger .monaco-count-badge')?.textContent,
			contexts: contexts.map(context => context.uri.toString()),
			removedContextIds,
		}, {
			selectedFolder: localUri.toString(),
			selectedProvider: localProvider.id,
			labels: ['local/vscode', 'Issue/PR'],
			badgeBeforeRemove: '2',
			badgeAfterRemove: '1',
			badgeAfterRestore: '1',
			badgeAfterClear: undefined,
			contexts: [],
			removedContextIds: [],
		});
	});
});

suite('AutomationsWorkspacePicker', () => {
	const disposables = new DisposableStore();

	teardown(() => disposables.clear());

	ensureNoDisposablesAreLeakedInTestSuite();

	test('cloud mode deduplicates resolved repositories before limiting recents without merging owners or local checkouts', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1', { group: SESSION_WORKSPACE_GROUP_LOCAL });
		const github = createMockProvider('github', { group: SESSION_WORKSPACE_GROUP_GITHUB });
		providersService.setProviders([provider, github]);
		const folder = URI.file('/local/private');
		const checkout = URI.file('/local/private-copy');
		const repository = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/owner/private/HEAD' });
		const branch = repository.with({ path: '/OWNER/PRIVATE/main' });
		const otherOwner = repository.with({ path: '/another-owner/private/HEAD' });
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [repository, folder, checkout, branch, otherOwner].map(uri => ({
			uri, providerId: uri.scheme === GITHUB_REMOTE_FILE_SCHEME ? github.id : provider.id, checked: false,
		})));
		const picker = createTestPicker(disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false });
		assert.ok(picker instanceof TestAutomationsWorkspacePicker);
		const cloudMode = observableValue('cloudMode', true);
		picker.setCloudConfiguration(constObservable<IAutomationProviderConfiguration>({
			sessionTypes: ['cloud-agent'], description: '', timeZone: 'UTC', targetChangeDisabledReason: '',
			tools: constObservable<AutomationToolCatalog>({ kind: 'ready', groups: [] }), loadTools: () => { },
			pickWorkspace: async () => repository,
			getWorkspaceTarget: uri => constObservable({
				workspace: extUri.isEqual(uri, otherOwner) ? otherOwner
					: extUri.isEqual(uri, branch) ? repository.with({ path: '/OWNER/PRIVATE/HEAD' }) : repository,
			}),
		}));
		picker.setCloudMode(cloudMode);
		const folders = (items: ReturnType<TestAutomationsWorkspacePicker['getItems']>) => items.flatMap(item => item.item?.folderUri?.toString() ?? []);
		const cloud = folders(picker.getItems());
		const mobile = folders(picker.getMobileItems());
		cloudMode.set(false, undefined);
		assert.deepStrictEqual({ cloud, mobile, local: folders(picker.getItems()) }, {
			cloud: [folder.toString(), otherOwner.toString()],
			mobile: [folder.toString(), otherOwner.toString()],
			local: [folder.toString(), checkout.toString()],
		});
	});

	test('cloud mode shows Git folders with repo icons and explains disabled targets without description text', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1', { group: SESSION_WORKSPACE_GROUP_LOCAL });
		const folder = URI.file('/local/private');
		const publicFolder = URI.file('/local/public');
		const otherGitFolder = URI.file('/local/other-git');
		const plainFolder = URI.file('/local/notes');
		const gitDetected = observableValue('gitDetected', false);
		const github = createMockProvider('github');
		providersService.setProviders([{
			...provider,
			getSessionTypes: uri => extUri.isEqual(uri, folder) ? [{ id: 'cloud-agent', label: 'Cloud', icon: Codicon.cloud, authRequirement: SessionTypeAuthRequirement.None }] : [],
			resolveWorkspace: uri => {
				const workspace = provider.resolveWorkspace(uri);
				return workspace && {
					...workspace,
					description: 'C:\\src',
					folders: workspace.folders.map(folder => ({
						...folder,
						gitRepository: {
							uri, workTreeUri: undefined, baseBranchName: undefined, gitHubInfo: constObservable(undefined),
							isRepository: extUri.isEqual(uri, otherGitFolder) ? gitDetected : constObservable(!extUri.isEqual(uri, plainFolder)),
						},
					})),
				};
			},
		}, {
			...github,
			resolveWorkspace: uri => uri.scheme === GITHUB_REMOTE_FILE_SCHEME ? github.resolveWorkspace(uri) : undefined,
		}]);
		const repository = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/owner/private/HEAD' });
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [folder, publicFolder, otherGitFolder, plainFolder].map(uri => ({ uri, providerId: provider.id, checked: false })));
		const picker = createTestPicker(disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false });
		assert.ok(picker instanceof TestAutomationsWorkspacePicker);
		const cloudMode = observableValue('cloudMode', true);
		const privateTarget = observableValue<IAutomationWorkspaceTarget>('privateTarget', { pending: true });
		let pickCount = 0;
		picker.setCloudConfiguration(constObservable<IAutomationProviderConfiguration>({
			sessionTypes: ['cloud-agent'], description: '', timeZone: 'UTC', targetChangeDisabledReason: '',
			tools: constObservable<AutomationToolCatalog>({ kind: 'ready', groups: [] }), loadTools: () => { },
			pickWorkspace: async () => { pickCount++; return repository; },
			getWorkspaceTarget: uri => extUri.isEqual(uri, folder) || extUri.isEqual(uri, repository)
				? privateTarget
				: extUri.isEqual(uri, publicFolder)
					? constObservable({ disabledReason: 'Cloud automations cannot be managed for this repository.', isRepository: true, isPrivateRepository: false })
					: constObservable({ disabledReason: 'Cloud automations cannot be managed for this repository.' }),
		}));
		picker.setCloudMode(cloudMode);
		const rows = () => picker.getItems().filter(row => row.kind === ActionListItemKind.Action)
			.map(row => ({
				label: row.label, icon: row.group?.icon?.id, disabled: !!row.disabled,
				description: typeof row.description === 'string' ? row.description : row.description?.value,
				reason: row.ariaDescription, hover: row.hover?.content,
			}));
		const pending = rows()[0];
		let targetsReady = false;
		const ready = picker.waitForTargets(CancellationToken.None).then(() => { targetsReady = true; });
		await timeout(0);
		const waitedForLocalFolder = !targetsReady;
		privateTarget.set({ workspace: repository }, undefined);
		await ready;
		gitDetected.set(true, undefined);
		const populated = rows();
		const errors: string[] = [];
		picker.onSelectionError = error => errors.push(error.message);
		await picker.select('local/other-git');
		const rejectedSelections = picker.selectedFolderUri;
		await picker.select('local/private');
		const selectedPrivateFolder = picker.selectedFolderUri?.toString();
		await picker.select('Add repository');
		const selected = picker.selectedFolderUri?.toString();
		const publicVisible = picker.getMobileItems().some(row => row.item?.folderUri && extUri.isEqual(row.item.folderUri, publicFolder));
		const banner = { text: picker.getListOptions().headerText, icon: picker.getListOptions().headerIcon?.id };
		cloudMode.set(false, undefined);
		assert.deepStrictEqual({
			pending, waitedForLocalFolder, populated, rejectedSelections, selectedPrivateFolder, errors, pickCount, selected,
			publicVisible,
			banner,
			localFolders: picker.getItems().flatMap(row => row.item?.folderUri?.scheme === Schemas.file ? [row.item.folderUri.toString()] : []).sort(),
			localOffersGitHub: rows().some(row => row.label === 'Add repository'),
		}, {
			pending: { label: 'local/private', icon: 'repo', disabled: true, description: undefined, reason: 'Checking repository access...', hover: 'Checking repository access...' },
			waitedForLocalFolder: true,
			populated: [
				{ label: 'local/private', icon: 'repo', disabled: false, description: undefined, reason: undefined, hover: undefined },
				{ label: 'local/other-git', icon: 'repo', disabled: true, description: undefined, reason: 'Cloud automations cannot be managed for this repository.', hover: 'Cloud automations cannot be managed for this repository.' },
				{ label: 'Add repository', icon: 'github', disabled: false, description: undefined, reason: undefined, hover: undefined },
			],
			rejectedSelections: undefined,
			selectedPrivateFolder: folder.toString(),
			errors: ['Cloud automations cannot be managed for this repository.'],
			pickCount: 1, selected: repository.toString(),
			publicVisible: false,
			banner: { text: 'Cloud automations are only supported for private repositories.', icon: 'info' },
			localFolders: [folder, publicFolder, otherGitFolder, plainFolder].map(uri => uri.toString()).sort(),
			localOffersGitHub: false,
		});
	});

	test('cloud mode visually disambiguates duplicate repository names without local paths', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1', { group: SESSION_WORKSPACE_GROUP_LOCAL });
		const github = createMockProvider('github');
		const first = URI.file('/local/one/shared');
		const second = URI.file('/local/two/shared');
		providersService.setProviders([{
			...provider,
			getSessionTypes: () => [{ id: 'cloud-agent', label: 'Cloud', icon: Codicon.cloud, authRequirement: SessionTypeAuthRequirement.None }],
			resolveWorkspace: uri => {
				const resolved = provider.resolveWorkspace(uri);
				return resolved && {
					...resolved,
					label: 'shared',
					description: uri.fsPath,
					folders: resolved.folders.map(folder => ({
						...folder,
						name: 'shared',
						gitRepository: { uri, workTreeUri: undefined, baseBranchName: undefined, gitHubInfo: constObservable(undefined), isRepository: constObservable(true) },
					})),
				};
			},
		}, {
			...github,
			resolveWorkspace: uri => uri.scheme === GITHUB_REMOTE_FILE_SCHEME ? github.resolveWorkspace(uri) : undefined,
		}]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [first, second].map(uri => ({ uri, providerId: provider.id, checked: false })));
		const picker = createTestPicker(disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false });
		assert.ok(picker instanceof TestAutomationsWorkspacePicker);
		const cloudMode = observableValue('cloudMode', true);
		picker.setCloudConfiguration(constObservable<IAutomationProviderConfiguration>({
			sessionTypes: ['cloud-agent'], description: '', timeZone: 'UTC', targetChangeDisabledReason: '',
			tools: constObservable<AutomationToolCatalog>({ kind: 'ready', groups: [] }), loadTools: () => { },
			pickWorkspace: async () => undefined,
			getWorkspaceTarget: uri => constObservable({
				workspace: extUri.isEqual(uri, first) ? URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/owner-one/shared/HEAD' }) : undefined,
				disabledReason: extUri.isEqual(uri, second) ? 'Cloud automations cannot be managed for this repository.' : undefined,
				isRepository: true,
				repositoryLabel: extUri.isEqual(uri, first) ? 'owner-one/shared' : 'owner-two/shared',
			}),
		}));
		picker.setCloudMode(cloudMode);
		const desktop = picker.getItems().filter(row => row.kind === ActionListItemKind.Action && row.label === 'shared').map(row => ({
			label: row.label,
			description: typeof row.description === 'string' ? row.description : row.description?.value,
			filterText: row.filterText,
			tooltip: row.tooltip,
			ariaDescription: row.ariaDescription,
		}));
		const mobile = buildMobileWorkspacePickerRows(picker.getMobileItems().filter(row => row.kind === ActionListItemKind.Action && row.label === 'shared'), () => { })
			.map(row => ({ label: row.sheetItem.label, description: row.sheetItem.description, disabled: row.sheetItem.disabled }));
		assert.deepStrictEqual({ desktop, mobile }, {
			desktop: [
				{ label: 'shared', description: undefined, filterText: 'owner-one/shared', tooltip: 'owner-one/shared', ariaDescription: 'owner-one/shared' },
				{
					label: 'shared', description: undefined, filterText: 'owner-two/shared', tooltip: 'owner-two/shared. Cloud automations cannot be managed for this repository.',
					ariaDescription: 'owner-two/shared. Cloud automations cannot be managed for this repository.',
				},
			],
			mobile: [
				{ label: 'shared', description: 'owner-one/shared', disabled: false },
				{ label: 'shared', description: 'owner-two/shared. Cloud automations cannot be managed for this repository.', disabled: true },
			],
		});
	});

	test('a local checkout whose provider cannot run Cloud is selected through its repository', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1', { group: SESSION_WORKSPACE_GROUP_LOCAL });
		const github = createMockProvider('github');
		const folder = URI.file('/local/private');
		const repository = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/owner/private/HEAD' });
		providersService.setProviders([{
			...provider,
			resolveWorkspace: uri => {
				const workspace = provider.resolveWorkspace(uri);
				return workspace && {
					...workspace,
					folders: workspace.folders.map(folder => ({
						...folder,
						gitRepository: { uri, workTreeUri: undefined, baseBranchName: undefined, gitHubInfo: constObservable(undefined), isRepository: constObservable(true) },
					})),
				};
			},
		}, {
			...github,
			resolveWorkspace: uri => uri.scheme === GITHUB_REMOTE_FILE_SCHEME ? github.resolveWorkspace(uri) : undefined,
		}]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: folder, providerId: provider.id, checked: false }]);
		const picker = createTestPicker(disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false });
		assert.ok(picker instanceof TestAutomationsWorkspacePicker);
		picker.setCloudConfiguration(constObservable<IAutomationProviderConfiguration>({
			sessionTypes: ['cloud-agent'], description: '', timeZone: 'UTC', targetChangeDisabledReason: '',
			tools: constObservable<AutomationToolCatalog>({ kind: 'ready', groups: [] }), loadTools: () => { },
			pickWorkspace: async () => repository,
			getWorkspaceTarget: () => constObservable<IAutomationWorkspaceTarget>({ workspace: repository }),
		}));
		picker.setCloudMode(constObservable(true));
		await picker.select('local/private');
		assert.strictEqual(picker.selectedFolderUri?.toString(), repository.toString());
	});

	test('clearing a cloud selection without persistence keeps the shared checked workspace', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1', { group: SESSION_WORKSPACE_GROUP_LOCAL });
		providersService.setProviders([provider]);
		const folder = URI.file('/local/private');
		const storage = disposables.add(new TestStorageService());
		const clear = (persist: boolean | undefined) => {
			seedStorage(storage, [{ uri: folder, providerId: provider.id, checked: true }]);
			const stored = storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE);
			const picker = createTestPicker(disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
				undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false });
			assert.ok(picker instanceof TestAutomationsWorkspacePicker);
			picker.clearSelection(persist === undefined ? undefined : { persist });
			return { selected: picker.selectedFolderUri, unchanged: storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE) === stored };
		};
		assert.deepStrictEqual({ dialogOnly: clear(false), persisted: clear(undefined) }, {
			dialogOnly: { selected: undefined, unchanged: true },
			persisted: { selected: undefined, unchanged: false },
		});
	});

	test('cloud repository rows stay identifiable on every surface', () => {
		const createPicker = (folders: readonly { readonly uri: URI; readonly target: IAutomationWorkspaceTarget }[]) => {
			const providersService = disposables.add(new MockSessionsProvidersService());
			const provider = createMockProvider('local-1', { group: SESSION_WORKSPACE_GROUP_LOCAL });
			providersService.setProviders([{
				...provider,
				resolveWorkspace: uri => {
					const workspace = provider.resolveWorkspace(uri);
					return workspace && {
						...workspace,
						label: 'app',
						description: uri.path.replace(/\/app$/, ''),
						folders: workspace.folders.map(folder => ({
							...folder,
							gitRepository: { uri, workTreeUri: undefined, baseBranchName: undefined, gitHubInfo: constObservable(undefined), isRepository: constObservable(true) },
						})),
					};
				},
			}]);
			const storage = disposables.add(new TestStorageService());
			seedStorage(storage, folders.map(({ uri }) => ({ uri, providerId: provider.id, checked: false })));
			const picker = createTestPicker(disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
				undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false });
			assert.ok(picker instanceof TestAutomationsWorkspacePicker);
			picker.setCloudConfiguration(constObservable<IAutomationProviderConfiguration>({
				sessionTypes: ['cloud-agent'], description: '', timeZone: 'UTC', targetChangeDisabledReason: '',
				tools: constObservable<AutomationToolCatalog>({ kind: 'ready', groups: [] }), loadTools: () => { },
				pickWorkspace: async () => undefined,
				getWorkspaceTarget: uri => constObservable(folders.find(folder => extUri.isEqual(folder.uri, uri))?.target ?? {}),
			}));
			picker.setCloudMode(constObservable(true));
			return picker;
		};
		const repository = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/owner/app/HEAD' });
		const publicReason = 'Cloud automations require a supported repository on GitHub.com.';
		const cases = [
			{
				name: 'enabled and disabled rows with the same name', folders: [
					{ uri: URI.file('/local/org-a/app'), target: { workspace: repository } },
					{ uri: URI.file('/local/org-b/app'), target: { isRepository: true } },
				]
			},
			{
				name: 'disabled rows with the same name', folders: [
					{ uri: URI.file('/local/org-a/app'), target: { isRepository: true } },
					{ uri: URI.file('/local/org-b/app'), target: { isRepository: true } },
				]
			},
			{ name: 'no repositories', folders: [] },
		];
		const actual = cases.map(({ name, folders }) => {
			const picker = createPicker(folders);
			const rows = picker.getItems().filter(row => row.item?.folderUri).map(row => ({
				ariaLabel: row.item?.ariaLabel, hover: row.hover?.content, disabled: !!row.disabled,
			}));
			const mobile = picker.getMobileItems().filter(row => row.kind === ActionListItemKind.Action);
			return {
				name, rows,
				mobileDescriptions: mobile.filter(row => row.item?.folderUri).map(row => row.description),
				mobileFirst: { label: mobile[0]?.label, disabled: !!mobile[0]?.disabled },
			};
		});
		const addRepository = { label: 'Add repository', disabled: false };
		assert.deepStrictEqual(actual, [
			{
				name: 'enabled and disabled rows with the same name',
				rows: [
					{ ariaLabel: 'app, /local/org-a', hover: undefined, disabled: false },
					{ ariaLabel: `app, /local/org-b, unavailable. ${publicReason}`, hover: publicReason, disabled: true },
				],
				mobileDescriptions: [undefined, publicReason],
				mobileFirst: addRepository,
			},
			{
				name: 'disabled rows with the same name',
				rows: [
					{ ariaLabel: `app, /local/org-a, unavailable. ${publicReason}`, hover: publicReason, disabled: true },
					{ ariaLabel: `app, /local/org-b, unavailable. ${publicReason}`, hover: publicReason, disabled: true },
				],
				mobileDescriptions: [publicReason, publicReason],
				mobileFirst: addRepository,
			},
			{ name: 'no repositories', rows: [], mobileDescriptions: [], mobileFirst: addRepository },
		]);
	});

	test('cloud mode lists a repository even when ten newer recents are not Git-backed', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1', { group: SESSION_WORKSPACE_GROUP_LOCAL });
		const repositoryFolder = URI.file('/local/repo');
		providersService.setProviders([{
			...provider,
			resolveWorkspace: uri => {
				const workspace = provider.resolveWorkspace(uri);
				return workspace && {
					...workspace,
					folders: workspace.folders.map(folder => ({
						...folder,
						gitRepository: { uri, workTreeUri: undefined, baseBranchName: undefined, gitHubInfo: constObservable(undefined), isRepository: constObservable(extUri.isEqual(uri, repositoryFolder)) },
					})),
				};
			},
		}]);
		const plainFolders = Array.from({ length: 10 }, (_, index) => URI.file(`/local/notes-${index}`));
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [...plainFolders, repositoryFolder].map(uri => ({ uri, providerId: provider.id, checked: false })));
		const picker = createTestPicker(disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false, configuration: {} });
		assert.ok(picker instanceof TestAutomationsWorkspacePicker);
		const repository = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/owner/repo/HEAD' });
		picker.setCloudConfiguration(constObservable<IAutomationProviderConfiguration>({
			sessionTypes: ['cloud-agent'], description: '', timeZone: 'UTC', targetChangeDisabledReason: '',
			tools: constObservable<AutomationToolCatalog>({ kind: 'ready', groups: [] }), loadTools: () => { },
			pickWorkspace: async () => undefined,
			getWorkspaceTarget: uri => constObservable<IAutomationWorkspaceTarget>(extUri.isEqual(uri, repositoryFolder) ? { workspace: repository } : {}),
		}));
		picker.setCloudMode(constObservable(true));
		assert.deepStrictEqual(picker.getItems().filter(row => row.kind === ActionListItemKind.Action).map(row => row.label), ['local/repo', 'Add repository']);
	});

	test('cloud mode filters public repositories before applying the recent-workspace limit', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1', { group: SESSION_WORKSPACE_GROUP_LOCAL });
		providersService.setProviders([provider]);
		const publicFolders = Array.from({ length: 10 }, (_, index) => URI.file(`/local/public-${index}`));
		const privateFolder = URI.file('/local/private');
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [...publicFolders, privateFolder].map(uri => ({ uri, providerId: provider.id, checked: false })));
		const picker = createTestPicker(disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false, configuration: {} });
		assert.ok(picker instanceof TestAutomationsWorkspacePicker);
		const repository = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/owner/private/HEAD' });
		picker.setCloudConfiguration(constObservable<IAutomationProviderConfiguration>({
			sessionTypes: ['cloud-agent'], description: '', timeZone: 'UTC', targetChangeDisabledReason: '',
			tools: constObservable<AutomationToolCatalog>({ kind: 'ready', groups: [] }), loadTools: () => { },
			pickWorkspace: async () => undefined,
			getWorkspaceTarget: uri => constObservable<IAutomationWorkspaceTarget>(extUri.isEqual(uri, privateFolder)
				? { workspace: repository }
				: { isRepository: true, isPrivateRepository: false }),
		}));
		picker.setCloudMode(constObservable(true));

		assert.deepStrictEqual(picker.getItems().filter(row => row.kind === ActionListItemKind.Action).map(row => row.label), ['local/private', 'Add repository']);
	});

	test('a pending Add repository selection is cancelled when the execution mode changes', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders([createMockProvider('github')]);
		const repository = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/owner/private/HEAD' });
		const picker = createTestPicker(disposables, providersService, undefined, undefined, TestAutomationsWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false });
		assert.ok(picker instanceof TestAutomationsWorkspacePicker);
		const target = observableValue<IAutomationWorkspaceTarget>('target', { pending: true });
		const cloudMode = observableValue('cloudMode', true);
		picker.setCloudConfiguration(constObservable<IAutomationProviderConfiguration>({
			sessionTypes: ['cloud-agent'], description: '', timeZone: 'UTC', targetChangeDisabledReason: '',
			tools: constObservable<AutomationToolCatalog>({ kind: 'ready', groups: [] }), loadTools: () => { },
			pickWorkspace: async () => repository,
			getWorkspaceTarget: () => target,
		}));
		picker.setCloudMode(cloudMode);
		const errors: string[] = [];
		picker.onSelectionError = error => errors.push(error.message);
		const selection = picker.select('Add repository');
		await timeout(0);
		cloudMode.set(false, undefined);
		target.set({ workspace: repository }, undefined);
		await selection;
		assert.deepStrictEqual({ selected: picker.selectedFolderUri, errors }, { selected: undefined, errors: [] });
	});

	test('empty cloud folder picker still offers Add repository', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const picker = createTestPicker(disposables, providersService, undefined, undefined, TestAutomationsWorkspacePicker);
		assert.ok(picker instanceof TestAutomationsWorkspacePicker);
		picker.setCloudMode(constObservable(true));
		const container = document.createElement('div');
		picker.render(container);
		assert.deepStrictEqual({
			label: container.querySelector('.sessions-chat-dropdown-label')?.textContent,
			ariaLabel: container.querySelector('.action-label')?.getAttribute('aria-label'),
			items: picker.getItems().filter(row => row.kind === ActionListItemKind.Action).map(row => row.label),
		}, {
			label: 'Select a repository',
			ariaLabel: 'Pick a repository for this automation',
			items: ['No known Git repositories', 'Add repository'],
		});
	});

	for (const mobile of [false, true]) {
		test(`immutable workspace is disabled for pointer, keyboard and programmatic opening (${mobile ? 'mobile' : 'desktop'})`, async () => {
			const providersService = disposables.add(new MockSessionsProvidersService());
			providersService.setProviders([createMockProvider('github')]);
			const repository = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/owner/private/HEAD' });
			let popupCount = 0;
			const picker = createTestPicker(
				disposables, providersService, undefined, undefined,
				mobile ? MobileAutomationsWorkspacePicker : TestAutomationsWorkspacePicker,
				undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false }, undefined,
				upcastPartial<IActionWidgetService>({ isVisible: false, hide: () => { }, show: () => { popupCount++; } }),
			);
			assert.ok(picker instanceof AutomationsWorkspacePicker);
			const container = document.createElement('div');
			document.body.appendChild(container);
			disposables.add(toDisposable(() => container.remove()));
			if (picker instanceof MobileAutomationsWorkspacePicker) {
				container.classList.add('phone-layout');
				picker.setLayoutService(upcastPartial<IWorkbenchLayoutService>({ mainContainer: container }));
			}
			picker.setSelectedWorkspace(repository, { fireEvent: false, persist: false });
			picker.setDisabledReason('Duplicate to change repository.');
			picker.render(container);
			const trigger = container.querySelector<HTMLElement>('.action-label')!;
			trigger.click();
			for (const key of ['Enter', ' ', 'ArrowDown']) {
				trigger.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
			}
			picker.showPicker(true, trigger);
			if (picker instanceof TestAutomationsWorkspacePicker) {
				await picker.select('Chat');
			}
			await timeout(0);
			assert.deepStrictEqual({
				disabled: trigger.getAttribute('aria-disabled'), tabIndex: trigger.tabIndex,
				label: trigger.getAttribute('aria-label'), chevron: trigger.querySelector('.sessions-chat-dropdown-chevron'),
				popupCount, sheet: container.querySelector('.mobile-picker-sheet'),
				selected: picker.selectedFolderUri?.toString(),
			}, {
				disabled: 'true', tabIndex: -1, label: 'Automation target, owner/private/HEAD. Duplicate to change repository.',
				chevron: null, popupCount: 0, sheet: null, selected: repository.toString(),
			});
			picker.setDisabledReason(undefined);
			assert.deepStrictEqual({ disabled: trigger.getAttribute('aria-disabled'), tabIndex: trigger.tabIndex, chevron: !!trigger.querySelector('.sessions-chat-dropdown-chevron') },
				{ disabled: 'false', tabIndex: 0, chevron: true });
		});
	}

	test('Add repository rejects an unmanageable repository and rechecks eligibility at selection', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('github');
		const folderUri = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/owner/project/HEAD' });
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: folderUri, providerId: provider.id, checked: false }]);
		providersService.setProviders([provider]);
		const picker = createTestPicker(disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false });
		assert.ok(picker instanceof TestAutomationsWorkspacePicker);
		const target = observableValue<IAutomationWorkspaceTarget>('target', { disabledReason: 'Cloud automations cannot be managed for this repository.' });
		picker.setCloudConfiguration(constObservable<IAutomationProviderConfiguration>({
			sessionTypes: ['cloud-agent'], description: '', timeZone: 'UTC', targetChangeDisabledReason: '', tools: constObservable<AutomationToolCatalog>({ kind: 'ready', groups: [] }), loadTools: () => { },
			pickWorkspace: async () => folderUri,
			getWorkspaceTarget: () => target,
		}));
		picker.setCloudMode(constObservable(true));
		const errors: string[] = [];
		picker.onSelectionError = error => errors.push(error.message);
		const github = picker.getItems().find(row => row.item?.id === 'automation.addRepository');
		assert.deepStrictEqual({ label: github?.label, icon: github?.group?.icon?.id }, { label: 'Add repository', icon: 'github' });
		const disabledRepository = picker.getItems().find(row => row.item?.folderUri);
		assert.deepStrictEqual({
			icon: disabledRepository?.group?.icon?.id,
			disabled: disabledRepository?.disabled,
			reason: disabledRepository?.ariaDescription,
		}, { icon: 'repo', disabled: true, reason: 'Cloud automations cannot be managed for this repository.' });
		await picker.select('Add repository');
		target.set({ workspace: folderUri }, undefined);
		const enabled = picker.getItems().find(row => row.item?.folderUri)?.disabled;
		target.set({ disabledReason: 'Repository access changed.' }, undefined);
		await picker.select('Add repository');
		assert.deepStrictEqual({ enabled, errors, selected: picker.selectedFolderUri }, {
			enabled: false, errors: ['Cloud automations cannot be managed for this repository.', 'Repository access changed.'], selected: undefined,
		});
		target.set({ workspace: folderUri }, undefined);
		assert.strictEqual(picker.getItems().find(row => row.item?.folderUri)?.group?.icon?.id, 'repo');
		await picker.select('Add repository');
		assert.strictEqual(picker.selectedFolderUri?.toString(), folderUri.toString());
	});

	for (const [selected, offersCloud] of [[true, true], [false, true], [true, false]] as const) {
		test(`Add repository ${offersCloud ? 'reuses' : 'bypasses'} a matching ${selected ? 'selected' : 'recent'} local checkout ${offersCloud ? 'that offers' : 'without'} Cloud and retains repository intent`, async () => {
			const providersService = disposables.add(new MockSessionsProvidersService());
			const folder = URI.file('/local/project');
			const repository = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/owner/project/HEAD' });
			const local = createMockProvider('local-1', { group: SESSION_WORKSPACE_GROUP_LOCAL });
			const cloud = createMockProvider('github', { group: SESSION_WORKSPACE_GROUP_GITHUB });
			providersService.setProviders([{
				...local,
				resolveWorkspace: uri => {
					const workspace = local.resolveWorkspace(uri);
					return workspace && {
						...workspace,
						folders: workspace.folders.map(folder => ({
							...folder,
							gitRepository: {
								uri: folder.root, workTreeUri: undefined, baseBranchName: undefined,
								gitHubInfo: constObservable({ owner: 'owner', repo: 'project' }),
							},
						})),
					};
				},
			}, {
				...cloud,
				getSessionTypes: uri => offersCloud && uri.scheme === Schemas.file ? [{ id: 'cloud-agent', label: 'Cloud', icon: Codicon.cloud, authRequirement: SessionTypeAuthRequirement.None }] : [],
			}]);
			const storage = disposables.add(new TestStorageService());
			seedStorage(storage, [{ uri: folder, providerId: local.id, checked: false }]);
			const picker = createTestPicker(disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
				undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false });
			assert.ok(picker instanceof TestAutomationsWorkspacePicker);
			if (selected) {
				picker.setSelectedWorkspace(folder, { persist: false, fireEvent: false });
			}
			picker.setCloudConfiguration(constObservable<IAutomationProviderConfiguration>({
				sessionTypes: ['cloud-agent'], description: '', timeZone: 'UTC', targetChangeDisabledReason: '', tools: constObservable<AutomationToolCatalog>({ kind: 'ready', groups: [] }), loadTools: () => { },
				pickWorkspace: async () => repository,
				getWorkspaceTarget: () => constObservable({ workspace: repository }),
			}));
			picker.setCloudMode(constObservable(true));
			const selections: Array<{ folder: string | undefined; repository: boolean }> = [];
			disposables.add(picker.onDidSelectWorkspace(uri => selections.push({ folder: uri?.toString(), repository: picker.isSelectingRepository })));
			await picker.select('Add repository');
			const expected = (offersCloud ? folder : repository).toString();
			assert.deepStrictEqual({ selections, folder: picker.selectedFolderUri?.toString() }, {
				selections: [{ folder: expected, repository: true }], folder: expected,
			});
		});
	}

	test('mobile snapshot waits for pending eligibility and can be cancelled before opening', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('github');
		const folderUri = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/owner/project/HEAD' });
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: folderUri, providerId: provider.id, checked: false }]);
		providersService.setProviders([provider]);
		const picker = createTestPicker(disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false });
		assert.ok(picker instanceof TestAutomationsWorkspacePicker);
		const target = observableValue<IAutomationWorkspaceTarget>('target', { pending: true, disabledReason: 'Checking repository access...' });
		picker.setCloudConfiguration(constObservable<IAutomationProviderConfiguration>({
			sessionTypes: ['cloud-agent'], description: '', timeZone: 'UTC', targetChangeDisabledReason: '', tools: constObservable<AutomationToolCatalog>({ kind: 'ready', groups: [] }), loadTools: () => { },
			pickWorkspace: async () => folderUri,
			getWorkspaceTarget: () => target,
		}));
		picker.setCloudMode(constObservable(true));
		const cancellation = disposables.add(new CancellationTokenSource());
		const cancelled = picker.waitForTargets(cancellation.token);
		cancellation.cancel();
		await assert.rejects(cancelled, CancellationError);
		let ready = false;
		const waiting = picker.waitForTargets(CancellationToken.None).then(value => { ready = value; });
		await timeout(0);
		assert.strictEqual(ready, false);
		target.set({ workspace: folderUri }, undefined);
		await waiting;
		assert.deepStrictEqual({ ready, disabled: picker.getItems().find(row => row.item?.folderUri)?.disabled }, { ready: true, disabled: false });
	});

	test('replacing and disposing a mobile opening cancels pending eligibility subscriptions', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('github');
		const folderUri = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/owner/project/HEAD' });
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: folderUri, providerId: provider.id, checked: false }]);
		providersService.setProviders([provider]);
		const picker = createTestPicker(disposables, providersService, storage, undefined, MobileAutomationsWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false });
		assert.ok(picker instanceof MobileAutomationsWorkspacePicker);
		const target = observableValue<IAutomationWorkspaceTarget>('target', { pending: true, disabledReason: 'Checking repository access...' });
		picker.setCloudConfiguration(constObservable<IAutomationProviderConfiguration>({
			sessionTypes: ['cloud-agent'], description: '', timeZone: 'UTC', targetChangeDisabledReason: '', tools: constObservable<AutomationToolCatalog>({ kind: 'ready', groups: [] }), loadTools: () => { },
			pickWorkspace: async () => folderUri,
			getWorkspaceTarget: () => target,
		}));
		picker.setCloudMode(constObservable(true));
		const workbench = document.createElement('div');
		workbench.classList.add('phone-layout');
		document.body.appendChild(workbench);
		disposables.add(toDisposable(() => workbench.remove()));
		const trigger = workbench.appendChild(document.createElement('button'));
		picker.setLayoutService(upcastPartial<IWorkbenchLayoutService>({ mainContainer: workbench }));
		picker.showPicker(false, trigger);
		picker.showPicker(false, trigger);
		picker.dispose();
		await timeout(0);
		assert.deepStrictEqual({
			busy: trigger.getAttribute('aria-busy'), sheet: workbench.querySelector('.mobile-picker-sheet'),
		}, { busy: null, sheet: null });
	});

	test('excludes GitHub sandbox hosts and recent workspaces while retaining ordinary remote and local workspaces', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const sandbox = createMockProvider('agenthost-sandbox', {
			supportsWorkspaceSelection: false,
			connectionStatus: observableValue('sandboxStatus', RemoteAgentHostConnectionStatus.connected),
			remoteAddress: cloudSandboxAddress('env-1'),
			group: SESSION_WORKSPACE_GROUP_REMOTE,
		});
		const remote = createMockProvider('agenthost-remote-1', {
			connectionStatus: observableValue('remoteStatus', RemoteAgentHostConnectionStatus.connected),
			remoteAddress: 'ssh:host',
			group: SESSION_WORKSPACE_GROUP_REMOTE,
		});
		const local = createMockProvider('local-1', { group: SESSION_WORKSPACE_GROUP_LOCAL });
		providersService.setProviders([sandbox, remote, local]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: URI.file('/sandbox/recent'), providerId: sandbox.id, checked: true },
			{ uri: URI.file('/remote/project'), providerId: remote.id, checked: false },
			{ uri: URI.file('/local/project'), providerId: local.id, checked: false },
		]);
		const picker = createTestPicker(
			disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false },
		);
		assert.ok(picker instanceof TestAutomationsWorkspacePicker);

		assert.deepStrictEqual(picker.getItems().flatMap(item => item.label ? [item.label] : []), [
			'Chat', 'remote/project', 'local/project', 'Remote',
		]);
	});

	for (const checked of [true, false]) {
		test(`does not inherit a ${checked ? 'checked' : 'recent'} cloud workspace when restoration is disabled`, async () => {
			const providersService = disposables.add(new MockSessionsProvidersService());
			const provider = createMockProvider('github');
			const cloudUri = URI.parse('vscode-vfs://github/microsoft/vscode/HEAD');
			const storage = disposables.add(new TestStorageService());
			seedStorage(storage, [{ uri: cloudUri, providerId: provider.id, checked }]);
			providersService.setProviders([provider]);
			const originalRecents = storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE);
			const picker = createTestPicker(
				disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
				undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false },
			);
			assert.ok(picker instanceof TestAutomationsWorkspacePicker);
			picker.setTargetModel(new AutomationIsolationModel({
				isQuickChat: false, folderUri: undefined, isolationMode: undefined, branch: undefined,
			}));
			const container = document.createElement('div');
			picker.render(container);
			const initialUri = picker.selectedFolderUri;
			providersService.setProviders([provider]);
			await timeout(0);
			picker.refreshAutomaticSelection();

			assert.deepStrictEqual({
				initialUri,
				afterRefresh: picker.selectedFolderUri,
				label: container.querySelector('.sessions-chat-dropdown-label')?.textContent,
				ariaLabel: container.querySelector('.action-label')?.getAttribute('aria-label'),
				recentsUnchanged: originalRecents === storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE),
				noWorkspaceAvailable: picker.getItems().some(item => item.label === 'Chat'),
			}, {
				initialUri: undefined,
				afterRefresh: undefined,
				label: 'Select workspace',
				ariaLabel: 'Pick a workspace for this automation',
				recentsUnchanged: true,
				noWorkspaceAvailable: true,
			});
		});
	}

	test('preserves an explicitly seeded target and allows changing it without restoring another workspace', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('github');
		const cloudUri = URI.parse('vscode-vfs://github/microsoft/vscode/HEAD');
		const localUri = URI.file('/local/project');
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: localUri, providerId: provider.id, checked: true }]);
		providersService.setProviders([provider]);
		const originalRecents = storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE);
		const picker = createTestPicker(
			disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false, canRestoreWorkspace: () => false },
		);
		assert.ok(picker instanceof TestAutomationsWorkspacePicker);
		const model = new AutomationIsolationModel({
			isQuickChat: false, folderUri: cloudUri, isolationMode: undefined, branch: undefined,
		});
		picker.setTargetModel(model);
		picker.setSelectedWorkspace(cloudUri, { fireEvent: false, persist: false });
		const container = document.createElement('div');
		picker.render(container);
		providersService.setProviders([provider]);
		await timeout(0);
		const seededTarget = picker.selectedFolderUri?.toString();
		const recentsUnchanged = originalRecents === storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE);
		await picker.select('Chat');
		const quickChat = model.isQuickChat;
		await picker.select('local/project');

		assert.deepStrictEqual({
			seededTarget,
			quickChat,
			selectedFolder: model.folderUri?.toString(),
			isQuickChat: model.isQuickChat,
			recentsUnchanged,
		}, {
			seededTarget: cloudUri.toString(),
			quickChat: true,
			selectedFolder: localUri.toString(),
			isQuickChat: false,
			recentsUnchanged: true,
		});
	});

	test('selects No workspace and restores a folder through the same picker', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1');
		const folderUri = URI.file('/local/project');
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: folderUri, providerId: provider.id, checked: true }]);
		providersService.setProviders([provider]);

		const picker = createTestPicker(
			disposables,
			providersService,
			storage,
			new TestNotificationService(),
			TestAutomationsWorkspacePicker,
		) as TestAutomationsWorkspacePicker;
		const state = {
			isQuickChat: false,
			folderUri,
			isolationMode: 'workspace',
			branch: undefined,
		};
		const model = new AutomationIsolationModel(state);
		picker.setTargetModel(model);
		const container = document.createElement('div');
		picker.render(container);
		const readPresentation = () => ({
			triggerLabel: container.querySelector('.sessions-chat-dropdown-label')?.textContent,
			triggerAriaLabel: container.querySelector('.action-label')?.getAttribute('aria-label'),
			items: picker.getItemStates().filter(item => item.label === 'Chat' || item.label === 'local/project'),
			isQuickChat: model.isQuickChat,
			folderUri: model.folderUri?.toString(),
		});

		const workspace = readPresentation();
		await picker.select('Chat');
		const noWorkspace = readPresentation();
		await picker.select('local/project');

		assert.deepStrictEqual({
			workspace,
			noWorkspace,
			restoredWorkspace: readPresentation(),
		}, {
			workspace: {
				triggerLabel: 'local/project',
				triggerAriaLabel: 'Automation target, local/project',
				items: [
					{ label: 'Chat', checked: false },
					{ label: 'local/project', checked: true },
				],
				isQuickChat: false,
				folderUri: folderUri.toString(),
			},
			noWorkspace: {
				triggerLabel: 'Chat',
				triggerAriaLabel: 'Automation target, Chat',
				items: [
					{ label: 'Chat', checked: true },
					{ label: 'local/project', checked: false },
				],
				isQuickChat: true,
				folderUri: undefined,
			},
			restoredWorkspace: {
				triggerLabel: 'local/project',
				triggerAriaLabel: 'Automation target, local/project',
				items: [
					{ label: 'Chat', checked: false },
					{ label: 'local/project', checked: true },
				],
				isQuickChat: false,
				folderUri: folderUri.toString(),
			},
		});
	});

	test('user workspace selections update recent workspaces like the new-session picker', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1');
		const originalFolder = URI.file('/local/original');
		const proposedFolder = URI.file('/local/proposed');
		const storage: IStorageService = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: originalFolder, providerId: provider.id, checked: true },
			{ uri: proposedFolder, providerId: provider.id, checked: false },
		]);
		providersService.setProviders([provider]);
		const picker = createTestPicker(
			disposables,
			providersService,
			storage,
			new TestNotificationService(),
			TestAutomationsWorkspacePicker,
		) as TestAutomationsWorkspacePicker;
		picker.setTargetModel(new AutomationIsolationModel({
			isQuickChat: false,
			folderUri: originalFolder,
			isolationMode: 'workspace',
			branch: undefined,
		}));

		await picker.select('local/proposed');

		assert.deepStrictEqual({
			selected: picker.selectedFolderUri?.toString(),
			stored: storage.getObject<{ uri: URI; providerId: string; checked: boolean }[]>(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE, [])
				.map(entry => ({ ...entry, uri: entry.uri.toString() })),
		}, {
			selected: proposedFolder.toString(),
			stored: [
				{ uri: proposedFolder.toString(), providerId: provider.id, checked: true },
				{ uri: originalFolder.toString(), providerId: provider.id, checked: false },
			],
		});
	});

	for (const outcome of ['accepted', 'cancelled', 'declined'] as const) {
		test(`records only accepted folder browsing (${outcome}) in new-session history`, async () => {
			const providersService = disposables.add(new MockSessionsProvidersService());
			const provider = { ...createMockProvider('local-1'), supportsLocalWorkspaces: true };
			providersService.setProviders([provider]);
			const originalFolder = URI.file('/local/original');
			const initialFolder = URI.file('/local/initial');
			const browsedFolder = URI.file('/local/browsed');
			const storage: IStorageService = disposables.add(new TestStorageService());
			seedStorage(storage, [{ uri: originalFolder, providerId: provider.id, checked: true }]);
			const before = storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE);
			const picker = createTestPicker(
				disposables, providersService, storage, undefined, TestAutomationsWorkspacePicker,
				{ showOpenDialog: async () => outcome === 'cancelled' ? undefined : [browsedFolder] },
				undefined, undefined,
				{
					restoreFromSessions: false,
					canRestoreWorkspace: () => false,
					canSelectWorkspace: async () => outcome !== 'declined',
				},
			);
			assert.ok(picker instanceof TestAutomationsWorkspacePicker);
			picker.setSelectedWorkspace(initialFolder, { fireEvent: false, persist: false });
			const initializationUnchanged = storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE) === before;

			await picker.select('Open Folder...');
			const selectedFolder = picker.selectedFolderUri;
			const restoredPicker = createTestPicker(disposables, providersService, storage);

			assert.deepStrictEqual({
				initializationUnchanged,
				selectedFolder: selectedFolder?.toString(),
				restoredSelection: restoredPicker.selectedFolderUri?.toString(),
				stored: storage.getObject<{ uri: URI; providerId: string; checked: boolean }[]>(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE, [])
					.map(entry => ({ ...entry, uri: entry.uri.toString() })),
			}, {
				initializationUnchanged: true,
				selectedFolder: (outcome === 'accepted' ? browsedFolder : initialFolder).toString(),
				restoredSelection: (outcome === 'accepted' ? browsedFolder : originalFolder).toString(),
				stored: [
					...(outcome === 'accepted' ? [{ uri: browsedFolder.toString(), providerId: provider.id, checked: true }] : []),
					{ uri: originalFolder.toString(), providerId: provider.id, checked: outcome !== 'accepted' },
				],
			});
		});
	}

	test('keeps the previous workspace when trust is declined', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1');
		const selectedFolder = URI.file('/local/selected');
		const candidateFolder = URI.file('/local/candidate');
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: selectedFolder, providerId: provider.id, checked: true },
			{ uri: candidateFolder, providerId: provider.id, checked: false },
		]);
		providersService.setProviders([provider]);
		const trustRequests: Array<{ folderUri: string; providerId: string | undefined }> = [];
		const picker = createTestPicker(
			disposables,
			providersService,
			storage,
			new TestNotificationService(),
			TestAutomationsWorkspacePicker,
			{},
			undefined,
			undefined,
			{
				canSelectWorkspace: async (folderUri, providerId) => {
					trustRequests.push({ folderUri: folderUri.toString(), providerId });
					return false;
				},
			},
		) as TestAutomationsWorkspacePicker;
		const model = new AutomationIsolationModel({
			isQuickChat: false,
			folderUri: selectedFolder,
			isolationMode: 'workspace',
			branch: undefined,
		});
		picker.setTargetModel(model);

		await picker.select('local/candidate');

		assert.deepStrictEqual({
			trustRequests,
			modelFolderUri: model.folderUri?.toString(),
			pickerFolderUri: picker.selectedFolderUri?.toString(),
		}, {
			trustRequests: [{ folderUri: candidateFolder.toString(), providerId: provider.id }],
			modelFolderUri: selectedFolder.toString(),
			pickerFolderUri: selectedFolder.toString(),
		});
	});

	test('a stale trust grant cannot override a newer No workspace choice', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1');
		const selectedFolder = URI.file('/local/selected');
		const candidateFolder = URI.file('/local/candidate');
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: selectedFolder, providerId: provider.id, checked: true },
			{ uri: candidateFolder, providerId: provider.id, checked: false },
		]);
		providersService.setProviders([provider]);
		const trustResult = new DeferredPromise<boolean>();
		const picker = createTestPicker(
			disposables,
			providersService,
			storage,
			new TestNotificationService(),
			TestAutomationsWorkspacePicker,
			{},
			undefined,
			undefined,
			{ canSelectWorkspace: () => trustResult.p },
		) as TestAutomationsWorkspacePicker;
		const model = new AutomationIsolationModel({
			isQuickChat: false,
			folderUri: selectedFolder,
			isolationMode: 'workspace',
			branch: undefined,
		});
		picker.setTargetModel(model);

		const staleSelection = picker.select('local/candidate');
		await picker.select('Chat');
		await trustResult.complete(true);
		await staleSelection;

		assert.deepStrictEqual({
			isQuickChat: model.isQuickChat,
			folderUri: model.folderUri,
			pickerFolderUri: picker.selectedFolderUri?.toString(),
		}, {
			isQuickChat: true,
			folderUri: undefined,
			pickerFolderUri: selectedFolder.toString(),
		});
	});

	test('a stale remote selection cannot override a newer No workspace choice', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const localProvider = createMockProvider('local-1');
		const remoteStatus = observableValue<RemoteAgentHostConnectionStatus>('remoteStatus', RemoteAgentHostConnectionStatus.disconnected);
		const connectStarted = new DeferredPromise<void>();
		const finishConnect = new DeferredPromise<void>();
		const remoteProvider = createMockProvider('agenthost-remote-1', {
			connectionStatus: remoteStatus,
			canConnectOnDemand: true,
			connect: async () => {
				await connectStarted.complete();
				await finishConnect.p;
				remoteStatus.set(RemoteAgentHostConnectionStatus.connected, undefined);
			},
		});
		const localFolder = URI.file('/local/project');
		const remoteFolder = URI.file('/remote/project');
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: localFolder, providerId: localProvider.id, checked: true },
			{ uri: remoteFolder, providerId: remoteProvider.id, checked: false },
		]);
		providersService.setProviders([localProvider, remoteProvider]);

		const picker = createTestPicker(
			disposables,
			providersService,
			storage,
			new TestNotificationService(),
			TestAutomationsWorkspacePicker,
		) as TestAutomationsWorkspacePicker;
		const model = new AutomationIsolationModel({
			isQuickChat: false,
			folderUri: localFolder,
			isolationMode: 'workspace',
			branch: undefined,
		});
		picker.setTargetModel(model);

		const staleSelection = picker.select('remote/project');
		await connectStarted.p;
		await picker.select('Chat');
		await finishConnect.complete();
		await staleSelection;

		assert.deepStrictEqual({
			isQuickChat: model.isQuickChat,
			folderUri: model.folderUri,
			pickerFolderUri: picker.selectedFolderUri?.toString(),
		}, {
			isQuickChat: true,
			folderUri: undefined,
			pickerFolderUri: localFolder.toString(),
		});
	});

	test('browsing to a folder exits No workspace mode', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const fallbackProvider = createMockProvider('fallback');
		const localProvider = { ...createMockProvider('local-1'), supportsLocalWorkspaces: true };
		const producingProvider = { ...createMockProvider('local-agent-host'), supportsLocalWorkspaces: true };
		const browsedFolder = URI.file('/agent-host/browsed');
		providersService.setProviders([fallbackProvider, localProvider, producingProvider]);
		const trustRequests: Array<{ folderUri: string; providerId: string | undefined }> = [];
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			new TestNotificationService(),
			TestAutomationsWorkspacePicker,
			{ showOpenDialog: async () => [browsedFolder] },
			undefined,
			undefined,
			{
				canSelectWorkspace: async (folderUri, providerId) => {
					trustRequests.push({ folderUri: folderUri.toString(), providerId });
					return true;
				},
			},
		) as TestAutomationsWorkspacePicker;
		const model = new AutomationIsolationModel({
			isQuickChat: true,
			folderUri: undefined,
			isolationMode: undefined,
			branch: undefined,
		});
		picker.setTargetModel(model);

		await picker.select('Open Folder...');

		assert.deepStrictEqual({
			isQuickChat: model.isQuickChat,
			folderUri: model.folderUri?.toString(),
			pickerFolderUri: picker.selectedFolderUri?.toString(),
			trustRequests,
		}, {
			isQuickChat: false,
			folderUri: browsedFolder.toString(),
			pickerFolderUri: browsedFolder.toString(),
			trustRequests: [{ folderUri: browsedFolder.toString(), providerId: producingProvider.id }],
		});
	});

	test('stays in No workspace mode when trust is declined for a browsed folder', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = { ...createMockProvider('local-1'), supportsLocalWorkspaces: true };
		const browsedFolder = URI.file('/local/browsed');
		providersService.setProviders([provider]);
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			new TestNotificationService(),
			TestAutomationsWorkspacePicker,
			{ showOpenDialog: async () => [browsedFolder] },
			undefined,
			undefined,
			{ canSelectWorkspace: async () => false },
		) as TestAutomationsWorkspacePicker;
		const model = new AutomationIsolationModel({
			isQuickChat: true,
			folderUri: undefined,
			isolationMode: undefined,
			branch: undefined,
		});
		picker.setTargetModel(model);

		await picker.select('Open Folder...');

		assert.deepStrictEqual({
			isQuickChat: model.isQuickChat,
			folderUri: model.folderUri,
			pickerFolderUri: picker.selectedFolderUri,
		}, {
			isQuickChat: true,
			folderUri: undefined,
			pickerFolderUri: undefined,
		});
	});

	test('a stale browse result does not request trust after a newer choice', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = { ...createMockProvider('local-1'), supportsLocalWorkspaces: true };
		const browsedFolder = URI.file('/local/browsed');
		const browseResult = new DeferredPromise<URI[] | undefined>();
		providersService.setProviders([provider]);
		let trustRequestCount = 0;
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			new TestNotificationService(),
			TestAutomationsWorkspacePicker,
			{ showOpenDialog: () => browseResult.p },
			undefined,
			undefined,
			{
				canSelectWorkspace: async () => {
					trustRequestCount++;
					return true;
				},
			},
		) as TestAutomationsWorkspacePicker;
		const model = new AutomationIsolationModel({
			isQuickChat: true,
			folderUri: undefined,
			isolationMode: undefined,
			branch: undefined,
		});
		picker.setTargetModel(model);

		const staleSelection = picker.select('Open Folder...');
		await picker.select('Chat');
		await browseResult.complete([browsedFolder]);
		await staleSelection;

		assert.deepStrictEqual({
			isQuickChat: model.isQuickChat,
			folderUri: model.folderUri,
			pickerFolderUri: picker.selectedFolderUri,
			trustRequestCount,
		}, {
			isQuickChat: true,
			folderUri: undefined,
			pickerFolderUri: undefined,
			trustRequestCount: 0,
		});
	});

	test('No workspace is represented as a checked mobile sheet row', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const picker = createTestPicker(
			disposables,
			providersService,
			undefined,
			new TestNotificationService(),
			TestAutomationsWorkspacePicker,
		) as TestAutomationsWorkspacePicker;
		const model = new AutomationIsolationModel({
			isQuickChat: true,
			folderUri: undefined,
			isolationMode: undefined,
			branch: undefined,
		});
		picker.setTargetModel(model);

		const rows = buildMobileWorkspacePickerRows(picker.getItems(), () => { });

		assert.deepStrictEqual(rows.map(row => row.sheetItem), [{
			id: 'item:0',
			label: 'Chat',
			description: 'Run without a backing workspace',
			icon: Codicon.commentDiscussion,
			checked: true,
			disabled: undefined,
			sectionTitle: undefined,
		}]);
	});

	test('mobile workspace header action dispatches browsing after the sheet closes', async () => {
		const workbench = document.createElement('div');
		document.body.append(workbench);
		disposables.add({ dispose: () => workbench.remove() });
		const trigger = workbench.appendChild(document.createElement('button'));
		const dispatched: IWorkspacePickerItem[] = [];
		const sheet = showMobileWorkspacePickerSheet(
			upcastPartial<IWorkbenchLayoutService>({ mainContainer: workbench }),
			trigger,
			[
				{
					kind: ActionListItemKind.Action,
					label: 'Chat',
					group: { title: '', icon: Codicon.commentDiscussion },
					item: { run: () => { } },
				},
				{
					kind: ActionListItemKind.Action,
					label: 'Open Folder...',
					group: { title: '', icon: Codicon.folderOpened },
					item: { browseActionIndex: 0 },
				},
			],
			item => dispatched.push(item),
			[makeBrowseAction('local-1', SESSION_WORKSPACE_GROUP_LOCAL, 'Open Folder...')],
		);
		const headerAction = workbench.querySelector<HTMLButtonElement>('.mobile-picker-sheet-header-action');
		assert.ok(headerAction);

		headerAction.click();
		await sheet;

		assert.deepStrictEqual(dispatched, [{ browseActionIndex: 0 }]);
	});

	test('mobile workspace sheet shows search when requested without folder enumeration', async () => {
		const workbench = document.createElement('div');
		document.body.append(workbench);
		disposables.add({ dispose: () => workbench.remove() });
		const trigger = workbench.appendChild(document.createElement('button'));
		const sheet = showMobileWorkspacePickerSheet(
			upcastPartial<IWorkbenchLayoutService>({ mainContainer: workbench }),
			trigger,
			[{
				kind: ActionListItemKind.Action,
				label: 'microsoft/vscode',
				group: { title: '', icon: Codicon.repo },
				item: { folderUri: URI.file('/microsoft/vscode'), providerId: 'github' },
			}],
			() => { },
			[],
			true,
		);

		const searchInput = workbench.querySelector<HTMLInputElement>('.mobile-picker-sheet-search-input');
		assert.strictEqual(searchInput?.placeholder, 'Search Workspaces...');

		workbench.querySelector<HTMLButtonElement>('.mobile-picker-sheet-done')?.click();
		await sheet;
	});

	test('web workspace search stays compact and refreshes desktop and mobile history without losing the query', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const workbench = document.createElement('div');
		workbench.classList.add('phone-layout');
		document.body.append(workbench);
		disposables.add(toDisposable(() => workbench.remove()));
		const provider = createMockProvider('local');
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders([provider]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, Array.from({ length: 12 }, (_, index) => ({
			providerId: provider.id,
			uri: URI.file(`/folder-${index}`),
			checked: false,
		})));
		const historyChanged = disposables.add(new Emitter<void>());
		let importedFolders: URI[] = [];
		const workspacesService = upcastPartial<IWorkspacesService>({
			onDidChangeRecentlyOpened: historyChanged.event,
			getRecentlyOpened: async () => ({ workspaces: importedFolders.map(folderUri => ({ folderUri })), files: [] }),
		});
		const recentWorkspacesService = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);
		let desktopVisible = false;
		let desktopOptions: IActionListOptions | undefined;
		let desktopLabels: string[] = [];
		const actionWidgetService = upcastPartial<IActionWidgetService>({
			get isVisible() { return desktopVisible; },
			show: (_user, _supportsPreview, _items, _delegate, _anchor, _container, _actions, _accessibilityProvider, options) => {
				desktopVisible = true;
				desktopOptions = options;
			},
			hide: () => { desktopVisible = false; },
			updateItems: items => { desktopLabels = items.flatMap(item => item.label ? [item.label] : []); },
		});
		const picker = createTestPicker(
			disposables, providersService, storage, undefined, TestWebWorkspacePicker,
			undefined, workspacesService, recentWorkspacesService, { restoreFromSessions: false },
			undefined, actionWidgetService, undefined,
			upcastPartial<IAgentHostFilterService>({ onDidChange: Event.None, selectedHost: hostEntry(provider.id), isDiscovering: false, rediscover: async () => true }),
			upcastPartial<IWorkbenchLayoutService>({ mainContainer: workbench }),
		);
		const trigger = workbench.appendChild(document.createElement('button'));
		picker.showPicker(false, trigger);
		const searchInput = workbench.querySelector<HTMLInputElement>('.mobile-picker-sheet-search-input')!;
		const labels = () => Array.from(workbench.querySelectorAll('.mobile-picker-sheet-label')).map(row => row.textContent);
		const search = async (value: string) => {
			searchInput.value = value;
			searchInput.dispatchEvent(new CustomEvent('input'));
			await timeout(300);
			return labels();
		};
		const initial = await search('');
		const matching = await search('folder-11');
		const cleared = await search('');
		const beforeArrival = await search('folder-12');
		importedFolders = [URI.file('/folder-12')];
		historyChanged.fire();
		await timeout(300);
		const afterArrival = { labels: labels(), query: searchInput.value };
		workbench.querySelector<HTMLButtonElement>('.mobile-picker-sheet-item')?.click();
		await timeout(0);
		assert.deepStrictEqual({ initial, matching, cleared, beforeArrival, afterArrival, selected: picker.selectedFolderUri?.path }, {
			initial: Array.from({ length: 10 }, (_, index) => `folder-${index}`),
			matching: ['folder-11'],
			cleared: Array.from({ length: 10 }, (_, index) => `folder-${index}`),
			beforeArrival: [],
			afterArrival: { labels: ['folder-12'], query: 'folder-12' },
			selected: '/folder-12',
		});
		workbench.classList.remove('phone-layout');
		picker.showPicker(false, trigger);
		desktopOptions?.onDidChangeFilter?.('folder-13');
		const beforeDesktopArrival = [...desktopLabels];
		importedFolders = [URI.file('/folder-12'), URI.file('/folder-13')];
		historyChanged.fire();
		await timeout(300);
		assert.deepStrictEqual({
			beforeDesktopArrival,
			afterDesktopArrival: desktopLabels,
			stillOpen: desktopVisible,
			selected: picker.selectedFolderUri?.path,
		}, {
			beforeDesktopArrival: ['GitHub repositories are still loading'],
			afterDesktopArrival: ['folder-13'],
			stillOpen: true,
			selected: '/folder-12',
		});
	}));

	test('mobile workspace sheet shows a caller-provided repository policy caption', async () => {
		const workbench = document.createElement('div');
		document.body.appendChild(workbench);
		disposables.add({ dispose: () => workbench.remove() });
		const trigger = workbench.appendChild(document.createElement('button'));
		const sheet = showMobileWorkspacePickerSheet(
			upcastPartial<IWorkbenchLayoutService>({ mainContainer: workbench }),
			trigger,
			[{
				kind: ActionListItemKind.Action,
				label: 'workday',
				item: { folderUri: URI.file('/workday'), providerId: 'local' },
			}],
			() => { },
			[],
			false,
			CancellationToken.None,
			'Cloud automations are only supported for private repositories.',
		);

		assert.strictEqual(workbench.querySelector('.mobile-picker-sheet-caption')?.textContent, 'Cloud automations are only supported for private repositories.');
		workbench.querySelector<HTMLButtonElement>('.mobile-picker-sheet-done')?.click();
		await sheet;
	});
});

// ---- Tab discovery ----------------------------------------------------------

/** Minimal subclass that exposes the protected `_getAvailableTabs` for testing. */
class TestablePicker extends WorkspacePicker {
	private recentWorkspacesOverride: IResolvedFolderWorkspace[] | undefined;

	setRecentWorkspaces(recentWorkspaces: IResolvedFolderWorkspace[]): void {
		this.recentWorkspacesOverride = recentWorkspaces;
	}

	protected override _getRecentWorkspaces(): IResolvedFolderWorkspace[] {
		return this.recentWorkspacesOverride ?? super._getRecentWorkspaces();
	}

	getAvailableTabs(): string[] {
		return this._getAvailableTabs().map(t => t.id);
	}

	selectWorkspaceGroup(group: string, attachesContext?: boolean): void {
		this._setDirectPickerFilter(group, attachesContext);
	}

	selectWorkspaceActions(): void {
		this._setDirectPickerFilter(undefined, false);
	}

	selectTab(group: string): void {
		this._selectWorkspaceGroup(group);
	}

	getItems() {
		return this._buildItems();
	}

	getItemsForFilter(value: string) {
		this._workspaceFilter = value.trim().toLocaleLowerCase();
		return this.getItems();
	}

	getListOptions(): IActionListOptions {
		return this._buildListOptions(this.getItems(), undefined);
	}

	getItemLabels(): string[] {
		return this.getItems().flatMap(entry => entry.label ? [entry.label] : []);
	}

	showsFilter(): boolean {
		return this._buildListOptions(this.getItems(), undefined).showFilter === true;
	}

	focusesFilter(): boolean {
		return this._buildListOptions(this.getItems(), undefined).focusFilterOnOpen === true;
	}

	filterPlaceholder(): string | undefined {
		return this._buildListOptions(this.getItems(), undefined).filterPlaceholder;
	}

	async select(label: string): Promise<void> {
		const entry = this.getItems().find(candidate => candidate.label === label);
		assert.ok(entry?.item, `Expected picker item '${label}'`);
		await this._dispatchPickerItem(entry.item);
	}

	async selectSubmenu(parentLabel: string, childLabel: string | readonly string[]): Promise<void> {
		const parent = this.getItems().find(candidate => candidate.label === parentLabel);
		const submenu = parent?.submenuActions?.[0];
		assert.ok(parent?.item, `Expected picker item '${parentLabel}'`);
		let actions = submenu instanceof SubmenuAction ? submenu.actions : parent.submenuActions;
		for (const label of typeof childLabel === 'string' ? [childLabel] : childLabel) {
			const child = actions?.find(candidate => candidate.label === label);
			assert.ok(child, `Expected submenu item '${label}'`);
			if (child instanceof SubmenuAction) {
				actions = child.actions;
			} else {
				await child.run();
			}
		}
		await this._dispatchPickerItem(parent.item);
	}
}

function makeBrowseAction(providerId: string, group: string | undefined, label = 'browse'): ISessionWorkspaceBrowseAction {
	return {
		label,
		group,
		icon: Codicon.folder,
		providerId,
		run: async () => undefined,
	};
}

function createTestablePicker(
	disposables: DisposableStore,
	providersService: MockSessionsProvidersService,
	remoteAgentHostsEnabled = true,
	options: IWorkspacePickerOptions & { readonly remoteConnections?: readonly IRemoteAgentHostConnectionInfo[] } = {},
	commandService: Partial<ICommandService> = { executeCommand: async () => { } },
	storageService: IStorageService = disposables.add(new TestStorageService()),
	actionWidgetService: Partial<IActionWidgetService> = { isVisible: false, hide: () => { }, show: () => { }, updateItems: () => { } },
	agentHostFilterService: Partial<IAgentHostFilterService> = { isDiscovering: false, rediscover: async () => true },
): TestablePicker {
	const instantiationService = disposables.add(new TestInstantiationService());
	instantiationService.stub(IActionWidgetService, actionWidgetService);
	instantiationService.stub(IContextViewService, { showContextView: () => ({ close: () => { } }), hideContextView: () => { }, layout: () => { } });
	instantiationService.stub(IStorageService, storageService);
	instantiationService.stub(IKeybindingService, new MockKeybindingService());
	instantiationService.stub(IUriIdentityService, { extUri });
	instantiationService.stub(ISessionsProvidersService, providersService);
	instantiationService.stub(IAgentHostFilterService, agentHostFilterService);
	instantiationService.stub(IRemoteAgentHostService, { connections: options.remoteConnections ?? [] });
	instantiationService.stub(IQuickInputService, {});
	instantiationService.stub(IClipboardService, {});
	instantiationService.stub(IPreferencesService, {});
	instantiationService.stub(IOutputService, {});
	instantiationService.stub(IConfigurationService, new TestConfigurationService({
		[RemoteAgentHostsEnabledSettingId]: remoteAgentHostsEnabled,
		[SESSIONS_WORKSPACES_ENABLED_SETTING]: false,
	}));
	instantiationService.stub(ICommandService, commandService);
	instantiationService.stub(IFileDialogService, {});
	instantiationService.stub(IDialogService, new TestDialogService());
	instantiationService.stub(IFileService, upcastPartial<IFileService>({
		onDidFilesChange: Event.None,
		onDidChangeFileSystemProviderRegistrations: Event.None,
		hasProvider: () => true,
		...statFolders(() => undefined),
	}));
	instantiationService.stub(IContextKeyService, new MockContextKeyService());
	instantiationService.stub(IMenuService, {
		createMenu: () => ({ onDidChange: Event.None, getActions: () => [], dispose: () => { } }),
		getMenuActions: () => [],
	});
	instantiationService.stub(INotificationService, new TestNotificationService());
	instantiationService.stub(IWorkspacesService, {
		getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
		onDidChangeRecentlyOpened: Event.None,
	});
	instantiationService.stub(ILogService, disposables.add(new NullLogService()));
	instantiationService.stub(ISessionsRecentWorkspacesService, disposables.add(instantiationService.createInstance(SessionsRecentWorkspacesService)));
	instantiationService.stub(ITelemetryService, NullTelemetryService);
	instantiationService.stub(IProductService, upcastPartial<IProductService>({}));
	return disposables.add(instantiationService.createInstance(TestablePicker, options));
}

const buildWebWorkspacePickerItems = Reflect.get(WebWorkspacePicker.prototype, '_buildItems') as (this: {
	readonly _agentHostFilterService: { readonly selectedHost: IAgentHostFilterEntry | undefined };
	readonly sessionsProvidersService: ISessionsProvidersService;
	readonly _directPickerAttachesContext: boolean | undefined;
	readonly _directPickerGroup: string | undefined;
	readonly _workspaceFilter?: string;
	readonly options: IWorkspacePickerOptions;
	_getRecentWorkspaces(): Array<{ readonly workspace: ISessionWorkspace; readonly providerId: string }>;
	_matchesWorkspaceFilter(workspace: ISessionWorkspace): boolean;
	_getAllBrowseActions(): ISessionWorkspaceBrowseAction[];
	_isSelectedFolder(folderUri: URI): boolean;
	_isProviderUnavailable(providerId: string): boolean;
	_removeRecentWorkspace(folderUri: URI): void;
}) => IActionListItem<IWorkspacePickerItem>[];

/** An ungrouped host filter entry scoping to a single provider. */
function hostEntry(providerId: string): IAgentHostFilterEntry {
	return {
		id: providerId,
		providerIds: [providerId],
		label: providerId,
		grouped: false,
		address: undefined,
		icon: Codicon.remote,
		status: AgentHostFilterConnectionStatus.Connected,
		connectable: true,
	};
}

suite('WebWorkspacePicker - Host scope updates', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createPhoneTargetPicker(providers: ISessionsProvider[], host: IAgentHostFilterEntry, recents: { uri: URI; providerId: string }[]) {
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders(providers);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, recents.map(recent => ({ ...recent, checked: false })));
		const workbench = document.body.appendChild(document.createElement('div'));
		workbench.classList.add('phone-layout');
		disposables.add(toDisposable(() => workbench.remove()));
		const changed = disposables.add(new Emitter<void>());
		const picker = createTestPicker(disposables, providersService, storage, undefined, TestWebWorkspacePicker,
			undefined, upcastPartial<IWorkspacesService>({ getRecentlyOpened: async () => ({ workspaces: [], files: [] }), onDidChangeRecentlyOpened: Event.None, removeRecentlyOpened: async () => { } }), undefined, { restoreFromSessions: false, searchWorkspaceTargetDirectly: true },
			undefined, undefined, undefined, upcastPartial<IAgentHostFilterService>({ onDidChange: changed.event, get selectedHost() { return host; } }),
			upcastPartial<IWorkbenchLayoutService>({ mainContainer: workbench }));
		const trigger = workbench.appendChild(document.createElement('button'));
		return { picker, workbench, trigger, changeHost: (next: IAgentHostFilterEntry) => { host = next; changed.fire(); } };
	}

	test('a phone Cloud target opens repository search even with recents and discards a late result after switching hosts', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const id = 'cloud-creation';
		const recent = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/example/recent/HEAD' });
		const pending = new DeferredPromise<ISessionWorkspace | undefined>();
		let options: Parameters<ISessionWorkspaceBrowseAction['run']>[1];
		const provider = createMockProvider(id, {
			group: SESSION_WORKSPACE_GROUP_GITHUB, browseActions: [{
				providerId: id, group: SESSION_WORKSPACE_GROUP_GITHUB, label: 'Repository', icon: Codicon.github,
				run: (_current, browseOptions) => { options = browseOptions; return pending.p; },
			}]
		});
		const other = createMockProvider('other');
		const { picker, trigger, workbench, changeHost } = createPhoneTargetPicker([provider, other],
			{ ...hostEntry(id), grouped: true, sessionCreationProviderId: id }, [{ uri: recent, providerId: id }]);
		picker.showPicker(false, trigger, undefined, false);
		await timeout(0);
		assert.ok(options);
		const opened = { recents: options.getRecentFolders().map(uri => uri.toString()), intermediate: !!workbench.querySelector('[role=dialog]'), expanded: trigger.ariaExpanded };
		changeHost(hostEntry(other.id));
		const previous = picker.selectedFolderUri;
		await pending.complete(provider.resolveWorkspace(recent));
		await timeout(0);
		assert.deepStrictEqual({ opened, cancelled: options.token.isCancellationRequested, expanded: trigger.ariaExpanded, selectionChanged: previous !== picker.selectedFolderUri }, {
			opened: { recents: [recent.toString()], intermediate: false, expanded: 'true' }, cancelled: true, expanded: 'false', selectionChanged: false,
		});
	}));

	test('a phone Cloud target reads only its cached session targets and keeps picked folders first', async () => {
		const id = 'cloud-creation';
		const repo = (name: string) => URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: `/owner/${name}/HEAD` });
		const picked = repo('picked');
		const dismissed = repo('dismissed');
		let cached = repo('before-sign-in');
		const suggestions: string[][] = [];
		const creation = createMockProvider(id, {
			group: SESSION_WORKSPACE_GROUP_GITHUB, browseActions: [{
				providerId: id, group: SESSION_WORKSPACE_GROUP_GITHUB, label: 'Repository', icon: Codicon.github,
				run: async (_current, options) => {
					cached = repo('after-sign-in');
					suggestions.push(options!.getRecentFolders().map(uri => uri.path));
					return undefined;
				},
			}]
		});
		const catalog = {
			...createMockProvider('catalog'),
			getSessions: () => assert.fail('Opening the picker must not refresh session history'),
			getRecentSessionTargets: () => [
				{ providerId: id, folderUri: cached }, { providerId: id, folderUri: dismissed }, { providerId: 'other', folderUri: repo('wrong-target') },
			],
		};
		const other = { ...createMockProvider('other'), getRecentSessionTargets: () => assert.fail('Must not read another host') };
		const { picker, trigger } = createPhoneTargetPicker([creation, catalog, other],
			{ ...hostEntry(id), providerIds: [id, catalog.id], sessionCreationProviderId: id },
			[{ uri: picked, providerId: id }, { uri: dismissed, providerId: id }]);
		assert.ok(picker instanceof TestWebWorkspacePicker);
		for (const folder of [dismissed, picked]) {
			const remove = picker.getItems().find(row => extUri.isEqual(row.item?.folderUri, folder))?.onRemove;
			assert.ok(remove);
			await remove();
			picker.showPicker(false, trigger);
			await timeout(0);
		}
		assert.deepStrictEqual(suggestions, [[picked.path, cached.path], [cached.path]]);
	});

	test('a phone environment target searches only that host and selects a folder without opening another sheet', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const id = 'remote';
		const queries = new Set<string>();
		const host = createMockProvider(id, {
			group: SESSION_WORKSPACE_GROUP_REMOTE, browseActions: [{
				providerId: id, group: SESSION_WORKSPACE_GROUP_REMOTE, icon: Codicon.folder, label: 'Folders', run: async () => assert.fail('Unexpected folder dialog'),
				listFolders: async query => {
					queries.add(query);
					const workspace = host.resolveWorkspace(URI.file('/projects'));
					return workspace && query === 'proj' ? [workspace] : [];
				},
			}]
		});
		const github = createMockProvider('github', {
			group: SESSION_WORKSPACE_GROUP_GITHUB, browseActions: [{
				providerId: 'github', group: SESSION_WORKSPACE_GROUP_GITHUB, icon: Codicon.github, label: 'Repository', run: async () => assert.fail('Unexpected GitHub search'),
			}]
		});
		const { picker, workbench, trigger } = createPhoneTargetPicker([host, github], hostEntry(id), [
			{ uri: URI.file('/notes'), providerId: id }, { uri: URI.file('/other-repository'), providerId: github.id },
		]);
		picker.showPicker(false, trigger, undefined, false);
		await timeout(301);
		const input = workbench.querySelector<HTMLInputElement>('.mobile-picker-sheet-search-input')!;
		const opened = { title: workbench.querySelector('[role=dialog]')?.ariaLabel, rows: Array.from(workbench.querySelectorAll('.mobile-picker-sheet-label'), e => e.textContent), shortcuts: workbench.querySelectorAll('.mobile-picker-sheet-header-action').length };
		input.value = 'proj';
		input.dispatchEvent(new CustomEvent('input'));
		await timeout(301);
		workbench.querySelector<HTMLButtonElement>('.mobile-picker-sheet-item')!.click();
		await timeout(301);
		workbench.querySelector<HTMLButtonElement>('.mobile-picker-sheet-primary-action')!.click();
		await timeout(301);
		assert.deepStrictEqual({ opened, queries: [...queries], picked: picker.selectedFolderUri?.path, dialogs: workbench.querySelectorAll('[role=dialog]').length }, {
			opened: { title: 'Choose folder', rows: ['notes'], shortcuts: 0 }, queries: ['', 'proj', 'projects/'], picked: '/projects', dialogs: 0,
		});
	}));

	for (const change of ['offline', 'scope', 'dispose'] as const) {
		test(`dismisses an open mobile workspace picker on ${change}`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const providersService = disposables.add(new MockSessionsProvidersService());
			const visibility = observableValue('visibility', true);
			const provider = createMockProvider('agenthost-mission-control', {
				connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.connected),
				isVisibleInEnvironmentPicker: visibility,
				group: SESSION_WORKSPACE_GROUP_REMOTE,
			});
			providersService.setProviders([provider]);
			const storage = disposables.add(new TestStorageService());
			seedStorage(storage, [{ uri: URI.file('/environment/project'), providerId: provider.id, checked: false }]);
			const changed = disposables.add(new Emitter<void>());
			let selectedHost: IAgentHostFilterEntry = hostEntry(provider.id);
			const workbench = document.createElement('div');
			workbench.classList.add('phone-layout');
			document.body.appendChild(workbench);
			disposables.add(toDisposable(() => workbench.remove()));
			const picker = createTestPicker(
				disposables, providersService, storage, undefined, TestWebWorkspacePicker,
				undefined, undefined, undefined, { restoreFromSessions: false },
				undefined, undefined, undefined, upcastPartial<IAgentHostFilterService>({
					onDidChange: changed.event,
					get selectedHost() { return selectedHost; },
				}), upcastPartial<IWorkbenchLayoutService>({ mainContainer: workbench }),
			);
			assert.ok(picker instanceof TestWebWorkspacePicker);
			const trigger = document.createElement('button');
			workbench.appendChild(trigger);
			picker.showPicker(false, trigger);
			await timeout(0);
			const row = workbench.querySelector<HTMLButtonElement>('.mobile-picker-sheet-item');
			assert.ok(row);
			const selectedBefore = picker.selectedFolderUri;
			if (change === 'offline') {
				visibility.set(false, undefined);
			} else if (change === 'scope') {
				selectedHost = hostEntry('another');
				changed.fire();
			} else {
				picker.dispose();
			}
			row.click();
			await timeout(300);
			assert.deepStrictEqual({
				open: !!workbench.querySelector('.mobile-picker-sheet'), expanded: trigger.getAttribute('aria-expanded'),
				selectionChanged: picker.selectedFolderUri !== selectedBefore,
			}, { open: false, expanded: 'false', selectionChanged: change === 'scope' });
		}));
	}

	test('an empty creation group offers repositories without an environment or extension provider', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const repositoryUri = URI.parse('vscode-vfs://github/microsoft/vscode/HEAD');
		const baseWorkspace = createMockProvider('creation').resolveWorkspace(URI.file('/repo'))!;
		const workspace: ISessionWorkspace = {
			...baseWorkspace,
			uri: repositoryUri,
			label: 'microsoft/vscode',
			group: SESSION_WORKSPACE_GROUP_GITHUB,
			folders: baseWorkspace.folders.map(folder => ({ ...folder, root: repositoryUri, workingDirectory: repositoryUri })),
		};
		const creationProvider = {
			...createMockProvider('creation'),
			resolveWorkspace: (uri: URI) => uri.toString() === repositoryUri.toString() ? workspace : undefined,
			browseActions: [{
				...makeBrowseAction('creation', SESSION_WORKSPACE_GROUP_GITHUB, 'Choose Repository...'),
				attachesContext: false,
				run: async () => workspace,
			}],
		};
		providersService.setProviders([creationProvider]);
		const changed = disposables.add(new Emitter<void>());
		let selectedHost: IAgentHostFilterEntry = {
			...hostEntry('sandboxes'),
			providerIds: ['creation'],
			grouped: true,
			connectable: false,
			status: AgentHostFilterConnectionStatus.Disconnected,
			sessionCreationProviderId: 'creation',
		};
		const picker = createTestPicker(
			disposables, providersService, undefined, undefined, TestWebWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false },
			undefined, undefined, undefined, upcastPartial<IAgentHostFilterService>({
				onDidChange: changed.event,
				get selectedHost() { return selectedHost; },
			}),
		);
		assert.ok(picker instanceof TestWebWorkspacePicker);
		const emptyItems = picker.getItems().map(item => ({ label: item.label, disabled: item.disabled }));
		await picker.select('Choose Repository...');
		let selectionEvents = 0;
		disposables.add(picker.onDidSelectWorkspace(() => selectionEvents++));
		const environment = createMockProvider('environment', { browseActions: [makeBrowseAction('environment', SESSION_WORKSPACE_GROUP_REMOTE, 'Select Folder...')] });
		const cloud = createMockProvider('default-copilot', { browseActions: [makeBrowseAction('default-copilot', SESSION_WORKSPACE_GROUP_GITHUB, 'Extension Repository...')] });
		providersService.setProviders([creationProvider, environment, cloud]);
		selectedHost = { ...selectedHost, providerIds: ['creation', 'environment'], status: AgentHostFilterConnectionStatus.Connected };
		changed.fire();

		assert.deepStrictEqual({
			emptyItems,
			selectedProvider: picker.selectedResolved?.providerId,
			selectedRepository: picker.selectedFolderUri?.toString(),
			selectionEvents,
			items: picker.getItems().filter(item => item.kind === ActionListItemKind.Action).map(item => item.label),
		}, {
			emptyItems: [{ label: 'Choose Repository...', disabled: false }],
			selectedProvider: 'creation',
			selectedRepository: repositoryUri.toString(),
			selectionEvents: 0,
			items: ['microsoft/vscode', 'Choose Repository...'],
		});
	});

	test('discovering existing Cloud environments does not reset a phone creation draft', () => {
		const creation = 'cloud-creation';
		const cloud = { ...hostEntry('cloud'), grouped: true, sessionCreationProviderId: creation, providerIds: [creation] };
		const { picker, changeHost } = createPhoneTargetPicker([createMockProvider(creation)], cloud, []);
		let resets = 0;
		disposables.add(picker.onDidSelectWorkspace(() => resets++));
		changeHost({ ...cloud, providerIds: [creation, 'existing-environment'] });
		const afterDiscovery = resets;
		changeHost(hostEntry('computer'));
		assert.deepStrictEqual([afterDiscovery, resets], [0, 1]);
	});

	test('only host selection and provider membership changes reset an empty workspace', () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const changed = disposables.add(new Emitter<void>());
		let selectedHost: IAgentHostFilterEntry | undefined = hostEntry('first');
		const filterService = upcastPartial<IAgentHostFilterService>({
			onDidChange: changed.event,
			get selectedHost() { return selectedHost; },
		});
		const picker = createTestPicker(
			disposables, providersService, undefined, undefined, WebWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false },
			undefined, undefined, undefined, filterService,
		);
		let selectionEvents = 0;
		disposables.add(picker.onDidSelectWorkspace(() => selectionEvents++));

		selectedHost = { ...selectedHost, status: AgentHostFilterConnectionStatus.Connecting };
		changed.fire();
		selectedHost = { ...selectedHost, status: AgentHostFilterConnectionStatus.Disconnected };
		changed.fire();
		selectedHost = { ...selectedHost, providerIds: [...selectedHost.providerIds] };
		changed.fire();
		assert.strictEqual(selectionEvents, 0, 'background updates must not emit a workspace selection');

		selectedHost = hostEntry('second');
		changed.fire();
		assert.strictEqual(selectionEvents, 1, 'switching hosts still resets the workspace');
		selectedHost = { ...selectedHost, providerIds: ['second', 'new-group-member'] };
		changed.fire();
		assert.strictEqual(selectionEvents, 2, 'group membership changes still refresh the workspace scope');
		selectedHost = undefined;
		changed.fire();
		assert.strictEqual(selectionEvents, 3, 'removing the selected host still resets the workspace');
		changed.fire();
		assert.strictEqual(selectionEvents, 3, 'an unchanged empty scope must not reset the workspace again');
	});
});

suite('WorkspacePicker - Tab discovery', () => {

	const disposables = new DisposableStore();
	let providersService: MockSessionsProvidersService;

	setup(() => {
		providersService = new MockSessionsProvidersService();
		disposables.add(providersService);
	});

	teardown(() => disposables.clear());

	ensureNoDisposablesAreLeakedInTestSuite();

	test('returns Remote group even when no providers contribute groups', () => {
		providersService.setProviders([createMockProvider('p1')]);
		const picker = createTestablePicker(disposables, providersService);
		assert.deepStrictEqual(picker.getAvailableTabs(), [SESSION_WORKSPACE_GROUP_REMOTE]);
	});

	test('hides Remote group when remote agent hosts are disabled', () => {
		providersService.setProviders([
			createMockProvider('p1', { browseActions: [makeBrowseAction('p1', SESSION_WORKSPACE_GROUP_REMOTE)] }),
		]);
		const picker = createTestablePicker(disposables, providersService, false);
		assert.deepStrictEqual(picker.getAvailableTabs(), []);
	});

	test('orders well-known groups Local first, then alphabetical', () => {
		providersService.setProviders([
			createMockProvider('remote', { browseActions: [makeBrowseAction('remote', SESSION_WORKSPACE_GROUP_REMOTE)] }),
			createMockProvider('cloud', { browseActions: [makeBrowseAction('cloud', 'Cloud')] }),
			createMockProvider('local', { browseActions: [makeBrowseAction('local', SESSION_WORKSPACE_GROUP_LOCAL)] }),
		]);
		const picker = createTestablePicker(disposables, providersService);
		assert.deepStrictEqual({
			tabs: picker.getAvailableTabs(),
		}, {
			tabs: [SESSION_WORKSPACE_GROUP_LOCAL, 'Cloud', SESSION_WORKSPACE_GROUP_REMOTE],
		});
	});

	test('shows local, GitHub, and Remote actions together with search when enabled', () => {
		providersService.setProviders([
			createMockProvider('remote', { browseActions: [makeBrowseAction('remote', SESSION_WORKSPACE_GROUP_REMOTE, 'Select Remote...')] }),
			createMockProvider('github', { browseActions: [{ ...makeBrowseAction('github', SESSION_WORKSPACE_GROUP_GITHUB, 'Repository...'), attachesContext: false }] }),
			{ ...createMockProvider('local'), supportsLocalWorkspaces: true },
		]);
		const picker = createTestablePicker(disposables, providersService, true, {}, undefined, undefined);

		picker.selectWorkspaceActions();

		assert.deepStrictEqual({
			tabs: picker.getAvailableTabs(),
			items: picker.getItemLabels(),
			itemIcons: picker.getItems()
				.filter(item => item.kind === ActionListItemKind.Action)
				.map(item => item.group?.icon?.id),
			showsFilter: picker.showsFilter(),
			focusesFilter: picker.focusesFilter(),
			filterPlaceholder: picker.filterPlaceholder(),
		}, {
			tabs: [SESSION_WORKSPACE_GROUP_LOCAL, SESSION_WORKSPACE_GROUP_REMOTE],
			items: ['Open Folder...', 'Select Remote', 'Repository'],
			itemIcons: ['folder', 'folder', 'folder'],
			showsFilter: true,
			focusesFilter: true,
			filterPlaceholder: 'Search',
		});
	});

	test('uses available height for the unified workspace picker', () => {
		let listOptions: IActionListOptions | undefined;
		const picker = createTestablePicker(disposables, providersService, false, {}, undefined, undefined, {
			isVisible: false,
			hide: () => { },
			show: (_user, _supportsPreview, _items, _delegate, _anchor, _container, _actions, _accessibilityProvider, options) => {
				listOptions = options;
			},
		});
		picker.showPicker(false, document.createElement('button'));
		assert.deepStrictEqual({
			useFullHeight: listOptions?.useFullHeight,
			showFilter: picker.showsFilter(),
		}, { useFullHeight: true, showFilter: true });
	});

	test('caps recent workspaces in the unified picker so Remote remains visible', () => {
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, Array.from({ length: 11 }, (_, index) => ({
			uri: URI.file(`/local/folder-${index}`),
			providerId: 'local-1',
			checked: false,
		})));
		providersService.setProviders([
			createMockProvider('remote', { browseActions: [makeBrowseAction('remote', SESSION_WORKSPACE_GROUP_REMOTE, 'Select Remote...')] }),
			{ ...createMockProvider('local-1'), supportsLocalWorkspaces: true },
		]);
		const picker = createTestablePicker(disposables, providersService, true, {}, undefined, storage);

		assert.deepStrictEqual(picker.getItemLabels(), [
			...Array.from({ length: 10 }, (_, index) => `local/folder-${index}`),
			'Open Folder...',
			'Select Remote',
		]);
		assert.deepStrictEqual(picker.getItemsForFilter('folder-10').flatMap(entry => entry.item?.folderUri?.path ?? []), ['/local/folder-10']);
	});

	test('keeps workspace row IDs stable across filtering and refreshes', () => {
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, ['first', 'second', 'third'].map(name => ({
			uri: URI.file(`/local/${name}`),
			providerId: 'local-1',
			checked: false,
		})));
		providersService.setProviders([createMockProvider('local-1')]);
		const picker = createTestablePicker(disposables, providersService, true, { restoreFromSessions: false }, undefined, storage);
		const getWorkspaceIds = (items: readonly IActionListItem<IWorkspacePickerItem>[]) => items
			.filter(entry => entry.item?.folderUri)
			.map(entry => ({ folder: entry.item?.folderUri?.path, id: entry.item?.id }));

		const initial = getWorkspaceIds(picker.getItems());
		const filtered = getWorkspaceIds(picker.getItemsForFilter('third'));
		const refreshed = getWorkspaceIds(picker.getItemsForFilter(''));

		assert.deepStrictEqual({ initial, filtered, refreshed }, {
			initial: [
				{ folder: '/local/first', id: 'workspacePicker.workspace.0' },
				{ folder: '/local/second', id: 'workspacePicker.workspace.1' },
				{ folder: '/local/third', id: 'workspacePicker.workspace.2' },
			],
			filtered: [{ folder: '/local/third', id: 'workspacePicker.workspace.2' }],
			refreshed: initial,
		});
	});

	test('strips only trailing ellipses from unified browse action labels', () => {
		const labels = ['Repository...', 'Repository\u2026', 'Repo...sitory', 'Repo\u2026sitory', 'Repository'];
		providersService.setProviders([
			createMockProvider('github', {
				browseActions: labels.map(label => makeBrowseAction('github', SESSION_WORKSPACE_GROUP_GITHUB, label)),
			}),
		]);
		const picker = createTestablePicker(disposables, providersService, false, {}, undefined, undefined);

		picker.selectWorkspaceActions();

		assert.deepStrictEqual(picker.getItemLabels(), ['Repository', 'Repository', 'Repo...sitory', 'Repo\u2026sitory', 'Repository']);
	});

	test('uses location icons and hides GitHub recents represented by local folders when enabled', () => {
		const localRepositoryUri = URI.file('/local/vscode');
		const nonGitHubRepositoryUri = URI.file('/local/gitlab');
		const localFolderUri = URI.file('/local/plain');
		const githubRepositoryUri = URI.parse('vscode-vfs://github/microsoft/vscode/HEAD');
		const otherGitHubRepositoryUri = URI.parse('vscode-vfs://github/microsoft/vscode-azurestorage/HEAD');
		const localBaseProvider = createMockProvider('local-1');
		const localProvider: ISessionsProvider = {
			...localBaseProvider,
			resolveWorkspace: uri => {
				const workspace = localBaseProvider.resolveWorkspace(uri);
				return workspace ? {
					...workspace,
					group: SESSION_WORKSPACE_GROUP_LOCAL,
					icon: Codicon.repo,
					folders: workspace.folders.map(folder => ({
						...folder,
						gitRepository: uri.toString() === localRepositoryUri.toString() || uri.toString() === nonGitHubRepositoryUri.toString()
							? {
								uri,
								workTreeUri: uri,
								isRepository: constObservable(true),
								baseBranchName: 'main',
								gitHubInfo: constObservable(uri.toString() === localRepositoryUri.toString()
									? { owner: 'microsoft', repo: 'vscode' }
									: undefined),
							}
							: undefined,
					})),
				} : undefined;
			},
		};
		const githubBaseProvider = createMockProvider('github');
		const githubProvider: ISessionsProvider = {
			...githubBaseProvider,
			resolveWorkspace: uri => uri.toString() === githubRepositoryUri.toString() || uri.toString() === otherGitHubRepositoryUri.toString()
				? {
					...githubBaseProvider.resolveWorkspace(uri)!,
					label: uri.toString() === githubRepositoryUri.toString() ? 'microsoft/vscode' : 'microsoft/vscode-azurestorage',
					group: SESSION_WORKSPACE_GROUP_GITHUB,
					icon: Codicon.remote,
				}
				: undefined,
		};
		providersService.setProviders([localProvider, githubProvider]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [
			{ uri: githubRepositoryUri, providerId: githubProvider.id, checked: false },
			{ uri: otherGitHubRepositoryUri, providerId: githubProvider.id, checked: false },
			{ uri: localFolderUri, providerId: localProvider.id, checked: false },
			{ uri: nonGitHubRepositoryUri, providerId: localProvider.id, checked: false },
			{ uri: localRepositoryUri, providerId: localProvider.id, checked: false },
		]);
		const picker = createTestablePicker(disposables, providersService, true, {}, undefined, storage);

		const items = picker.getItems()
			.filter(item => item.kind === ActionListItemKind.Action)
			.map(item => ({ label: item.label, icon: item.group?.icon?.id }))
			.sort((a, b) => (a.label ?? '').localeCompare(b.label ?? ''));

		assert.deepStrictEqual(items, [
			{ label: 'local/gitlab', icon: 'folder' },
			{ label: 'local/plain', icon: 'folder' },
			{ label: 'local/vscode', icon: 'folder' },
			{ label: 'microsoft/vscode-azurestorage', icon: 'repo' },
		]);
	});

	test('matches local and cloud workspaces for the same GitHub repository', () => {
		const localRepositoryUri = URI.file('/local/vscode');
		const gitHubInfo = observableValue<{ owner: string; repo: string } | undefined>('gitHubInfo', undefined);
		const githubRepositoryUri = URI.parse('github-remote-file://github/microsoft/vscode/HEAD');
		const otherRepositoryUri = URI.parse('github-remote-file://github/microsoft/other/HEAD');
		const localBaseProvider = createMockProvider('local');
		const localProvider: ISessionsProvider = {
			...localBaseProvider,
			resolveWorkspace: uri => {
				const workspace = localBaseProvider.resolveWorkspace(uri);
				return workspace ? {
					...workspace,
					group: SESSION_WORKSPACE_GROUP_LOCAL,
					folders: workspace.folders.map(folder => ({
						...folder,
						gitRepository: {
							uri,
							workTreeUri: uri,
							baseBranchName: 'main',
							gitHubInfo,
						},
					})),
				} : undefined;
			},
		};
		const githubBaseProvider = createMockProvider('github');
		const githubProvider: ISessionsProvider = {
			...githubBaseProvider,
			resolveWorkspace: uri => uri.scheme === GITHUB_REMOTE_FILE_SCHEME
				? {
					...githubBaseProvider.resolveWorkspace(uri)!,
					group: SESSION_WORKSPACE_GROUP_GITHUB,
				}
				: undefined,
		};
		providersService.setProviders([localProvider, githubProvider]);
		const picker = createTestablePicker(disposables, providersService, true);
		picker.setSelectedWorkspace(localRepositoryUri, { fireEvent: false, persist: false });

		const matches: { sameRepository: boolean; otherRepository: boolean }[] = [];
		disposables.add(autorun(reader => {
			matches.push({
				sameRepository: picker.matchesSelectedWorkspace(githubProvider.resolveWorkspace(githubRepositoryUri)!, reader),
				otherRepository: picker.matchesSelectedWorkspace(githubProvider.resolveWorkspace(otherRepositoryUri)!, reader),
			});
		}));
		gitHubInfo.set({ owner: 'microsoft', repo: 'vscode' }, undefined);
		gitHubInfo.set({ owner: 'microsoft', repo: 'other' }, undefined);

		assert.deepStrictEqual(matches, [
			{ sameRepository: false, otherRepository: false },
			{ sameRepository: true, otherRepository: false },
			{ sameRepository: false, otherRepository: true },
		]);
	});

	test('chooses the ten most recent entries before grouping repositories below folders', () => {
		const provider = createMockProvider('local');
		providersService.setProviders([provider]);
		const picker = createTestablePicker(disposables, providersService);
		picker.setRecentWorkspaces(Array.from({ length: 12 }, (_, index) => ({
			providerId: provider.id,
			workspace: {
				...provider.resolveWorkspace(URI.file(`/recent-${index}`))!,
				group: index === 0 ? SESSION_WORKSPACE_GROUP_GITHUB : SESSION_WORKSPACE_GROUP_LOCAL,
			},
		})));
		assert.deepStrictEqual(picker.getItems().flatMap(entry => entry.item?.folderUri?.path ?? []), [
			...Array.from({ length: 9 }, (_, index) => `/recent-${index + 1}`),
			'/recent-0',
		]);
	});

	test('keeps older session workspaces searchable beyond the ten visible recents', () => {
		const provider = createMockProvider('local');
		providersService.setProviders([provider]);
		const recentWorkspaces = Array.from({ length: 12 }, (_, index) => ({
			providerId: provider.id,
			workspace: provider.resolveWorkspace(URI.file(`/recent-${index}`))!,
			isSessionWorkspace: index >= 8,
		}));
		const picker = createTestablePicker(disposables, providersService);
		picker.setRecentWorkspaces(recentWorkspaces);
		assert.deepStrictEqual({
			visible: picker.getItems().flatMap(entry => entry.item?.folderUri?.path ?? []),
			searchable: picker.getItemsForFilter('recent-').flatMap(entry => entry.item?.folderUri?.path ?? []),
		}, {
			visible: recentWorkspaces.slice(0, 10).map(({ workspace }) => workspace.uri.path),
			searchable: recentWorkspaces.map(({ workspace }) => workspace.uri.path),
		});
	});

	test('keeps unified action dispatch stable when GitHub actions are hidden', async () => {
		const selectedActions: string[] = [];
		const providers = [
			createMockProvider('remote', {
				browseActions: [{
					...makeBrowseAction('remote', SESSION_WORKSPACE_GROUP_REMOTE, 'Select Remote...'),
					run: async () => {
						selectedActions.push('remote');
						return undefined;
					},
				}],
			}),
			{
				...createMockProvider('local', {
					browseActions: [makeBrowseAction('local', SESSION_WORKSPACE_GROUP_GITHUB, 'Repository...')],
				}),
				supportsLocalWorkspaces: true,
			},
		];
		providersService.setProviders(providers);
		const options: IWorkspacePickerOptions = {
			getWorkspaceGroupAction: group => group === SESSION_WORKSPACE_GROUP_GITHUB ? {
				label: 'Sign in to GitHub',
				icon: Codicon.signIn,
				commandId: AGENTIC_SIGN_IN_COMMAND_ID,
				hideWorkspaceItems: true,
			} : undefined,
		};
		const picker = createTestablePicker(disposables, providersService, true, options, undefined, undefined);

		await picker.select('Select Remote');

		assert.deepStrictEqual({
			items: picker.getItemLabels(),
			selectedActions,
		}, {
			items: ['Sign in to GitHub', 'Open Folder...', 'Select Remote'],
			selectedActions: ['remote'],
		});
	});

	test('hides Remote actions in the unified picker when remote hosts are disabled', () => {
		providersService.setProviders([
			createMockProvider('remote', { browseActions: [makeBrowseAction('remote', SESSION_WORKSPACE_GROUP_REMOTE, 'Select Remote...')] }),
			{ ...createMockProvider('local'), supportsLocalWorkspaces: true },
		]);
		const picker = createTestablePicker(disposables, providersService, false, {}, undefined, undefined);

		assert.deepStrictEqual(picker.getItemLabels(), ['Open Folder...']);
	});

	test('does not offer Attach Folder in the consolidated execution workspace picker', () => {
		providersService.setProviders([
			{ ...createMockProvider('local'), supportsLocalWorkspaces: true },
		]);
		const picker = createTestablePicker(disposables, providersService, true, {}, undefined, undefined);
		picker.setSelectedWorkspace(URI.file('/local/project'), { fireEvent: false, persist: false });

		picker.selectWorkspaceActions();

		assert.deepStrictEqual(picker.getItemLabels(), ['Open Folder...']);
	});

	test('shows the selected remote Chat label only in the trigger', async () => {
		let noWorkspaceSelected = false;
		const picker = createTestablePicker(disposables, providersService, true, {
			getNoWorkspaceOption: () => ({
				description: 'Start without a backing workspace',
				isSelected: noWorkspaceSelected,
				selectedLabel: 'Chat [Test Remote]',
				select: () => noWorkspaceSelected = true,
			}),
		}, undefined, undefined);
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{
			label: 'Workspace',
			ariaLabel: 'Choose a workspace for the new session',
			icon: Codicon.project,
			reflectsWorkspace: true,
		}]);

		const before = {
			items: picker.getItems().filter(item => item.kind === ActionListItemKind.Action).map(item => ({
				label: item.label,
				description: item.description,
				ariaDescription: item.ariaDescription,
				hover: item.hover?.content,
				icon: item.group?.icon?.id,
				checked: item.item?.checked,
			})),
			triggerLabel: container.querySelector('.sessions-chat-dropdown-label')?.textContent,
		};
		await picker.select('Chat');

		assert.deepStrictEqual({
			before,
			after: {
				items: picker.getItems().filter(item => item.kind === ActionListItemKind.Action).map(item => ({
					label: item.label,
					description: item.description,
					ariaDescription: item.ariaDescription,
					hover: item.hover?.content,
					icon: item.group?.icon?.id,
					checked: item.item?.checked,
				})),
				triggerLabel: container.querySelector('.sessions-chat-dropdown-label')?.textContent,
				triggerAriaLabel: container.querySelector('.action-label')?.getAttribute('aria-label'),
			},
		}, {
			before: {
				items: [{
					label: 'Chat',
					description: undefined,
					ariaDescription: 'Start the session in a temporary directory.',
					hover: undefined,
					icon: 'comment',
					checked: undefined,
				}],
				triggerLabel: 'Workspace',
			},
			after: {
				items: [{
					label: 'Chat',
					description: undefined,
					ariaDescription: 'Start the session in a temporary directory.',
					hover: undefined,
					icon: 'comment',
					checked: true,
				}],
				triggerLabel: 'Chat [Test Remote]',
				triggerAriaLabel: 'Workspace: Chat [Test Remote]',
			},
		});
	});

	test('opens Chat as an anchored host submenu with pointer intent', async () => {
		const selectedHosts: string[] = [];
		const picker = createTestablePicker(disposables, providersService, true, {
			getNoWorkspaceOption: () => ({
				description: 'Start without a backing workspace',
				isSelected: false,
				select: () => selectedHosts.push('default'),
				submenuActions: [
					toAction({ id: 'quickChat.local', label: 'Local', run: () => selectedHosts.push('local') }),
					toAction({ id: 'quickChat.remote', label: 'Test Remote', run: () => selectedHosts.push('remote') }),
				],
			}),
		}, undefined, undefined, undefined);
		const chatItem = picker.getItems().find(item => item.label === 'Chat');

		await picker.selectSubmenu('Chat', 'Test Remote');

		assert.deepStrictEqual({
			openSubmenuOnClick: chatItem?.openSubmenuOnClick,
			hover: chatItem?.hover,
			submenuPointerIntent: picker.getListOptions().submenuPointerIntent,
			ariaDescription: chatItem?.ariaDescription,
			actions: chatItem?.submenuActions?.map(action => action.label),
			selectedHosts,
		}, {
			openSubmenuOnClick: true,
			hover: { preserveVerticalPosition: true, alignToAnchorTop: true },
			submenuPointerIntent: true,
			ariaDescription: 'Start the session in a temporary directory.',
			actions: ['Local', 'Test Remote'],
			selectedHosts: ['remote'],
		});
	});

	test('persists Chat as the checked selection until a workspace is selected', () => {
		const storage = disposables.add(new TestStorageService());
		const localProvider = createMockProvider('local-1');
		providersService.setProviders([localProvider]);
		let noWorkspaceAvailable = true;
		const options: IWorkspacePickerOptions = {
			getNoWorkspaceOption: () => noWorkspaceAvailable ? ({
				description: 'Start without a backing workspace',
				isSelected: false,
				select: () => { },
			}) : undefined,
		};
		const firstPicker = createTestablePicker(disposables, providersService, true, options, undefined, storage);
		firstPicker.selectNoWorkspace();
		const firstPickerNoWorkspace = firstPicker.isNoWorkspaceSelected();
		noWorkspaceAvailable = false;
		const restoredPicker = createTestablePicker(disposables, providersService, true, options, undefined, storage);
		const restoredNoWorkspace = restoredPicker.isNoWorkspaceSelected();

		restoredPicker.setSelectedWorkspace(URI.file('/local/project'), { fireEvent: false });

		assert.deepStrictEqual({
			firstPickerNoWorkspace,
			restoredNoWorkspace,
			afterWorkspaceSelection: restoredPicker.isNoWorkspaceSelected(),
			selectedFolder: restoredPicker.selectedFolderUri?.path,
		}, {
			firstPickerNoWorkspace: true,
			restoredNoWorkspace: true,
			afterWorkspaceSelection: false,
			selectedFolder: '/local/project',
		});
	});

	test('selects Chat without remembering it until a workspace is selected', () => {
		const storage = disposables.add(new TestStorageService());
		providersService.setProviders([createMockProvider('local-1')]);
		const options: IWorkspacePickerOptions = {
			getNoWorkspaceOption: () => ({ description: 'Start without a backing workspace', isSelected: false, select: () => { } }),
		};
		const picker = createTestablePicker(disposables, providersService, true, options, undefined, storage);
		picker.selectNoWorkspace(false, false);
		const selected = picker.isNoWorkspaceSelected();
		const remembered = createTestablePicker(disposables, providersService, true, options, undefined, storage).isNoWorkspaceSelected();
		picker.setSelectedWorkspace(URI.file('/local/project'), { fireEvent: false });

		assert.deepStrictEqual({ selected, remembered, afterWorkspaceSelection: picker.isNoWorkspaceSelected() }, {
			selected: true,
			remembered: false,
			afterWorkspaceSelection: false,
		});
	});

	test('groups recent repositories below recent folders', () => {
		const storage = disposables.add(new TestStorageService());
		const folderUri = URI.file('/local/folder');
		const localRepositoryUri = URI.file('/local/repository');
		const repositoryUri = URI.parse(`${GITHUB_REMOTE_FILE_SCHEME}://github/microsoft/vscode/HEAD`);
		seedStorage(storage, [
			{ uri: repositoryUri, providerId: 'github', checked: false },
			{ uri: folderUri, providerId: 'github', checked: false },
			{ uri: localRepositoryUri, providerId: 'github', checked: false },
		]);
		const provider = createMockProvider('github');
		providersService.setProviders([{
			...provider,
			resolveWorkspace: uri => {
				const workspace = provider.resolveWorkspace(uri);
				return workspace ? {
					...workspace,
					group: uri.scheme === GITHUB_REMOTE_FILE_SCHEME ? SESSION_WORKSPACE_GROUP_GITHUB : SESSION_WORKSPACE_GROUP_LOCAL,
					folders: workspace.folders.map(folder => ({
						...folder,
						gitRepository: uri.toString() === localRepositoryUri.toString()
							? {
								uri,
								workTreeUri: uri,
								baseBranchName: 'main',
								gitHubInfo: constObservable({ owner: 'microsoft', repo: 'local-repository' }),
							}
							: undefined,
					})),
				} : undefined;
			},
		}]);
		const picker = createTestablePicker(disposables, providersService, true, {}, undefined, storage);

		const recents = picker.getItems()
			.filter(item => item.kind === ActionListItemKind.Separator || item.item?.folderUri)
			.map(item => ({ kind: item.kind, label: item.label }));

		assert.deepStrictEqual(recents, [
			{ kind: ActionListItemKind.Action, label: 'local/folder' },
			{ kind: ActionListItemKind.Action, label: 'local/repository' },
			{ kind: ActionListItemKind.Separator, label: '' },
			{ kind: ActionListItemKind.Action, label: 'microsoft/vscode/HEAD' },
		]);
	});

	test('keeps GitHub context actions separate when groups are combined', () => {
		providersService.setProviders([
			createMockProvider('github', {
				browseActions: [
					{ ...makeBrowseAction('github', SESSION_WORKSPACE_GROUP_GITHUB, 'Repository...'), attachesContext: false },
					{ ...makeBrowseAction('github', SESSION_WORKSPACE_GROUP_GITHUB, 'Issue...'), attachesContext: true },
				],
			}),
		]);
		const picker = createTestablePicker(disposables, providersService, true, {}, undefined, undefined);

		picker.selectWorkspaceGroup(SESSION_WORKSPACE_GROUP_GITHUB, true);

		assert.deepStrictEqual({
			items: picker.getItemLabels(),
			showsFilter: picker.showsFilter(),
		}, {
			items: ['Issue'],
			showsFilter: false,
		});
	});

	test('filters context actions and allows repository attachment with a sole consolidated tab', () => {
		const baseProvider = createMockProvider('github', {
			browseActions: [
				{ ...makeBrowseAction('github', SESSION_WORKSPACE_GROUP_GITHUB, 'Repository...'), attachesContext: false, supportsContextAttachment: true },
				{ ...makeBrowseAction('github', SESSION_WORKSPACE_GROUP_GITHUB, 'Issue...'), attachesContext: true },
			],
		});
		providersService.setProviders([{
			...baseProvider,
			resolveWorkspace: uri => {
				const workspace = baseProvider.resolveWorkspace(uri);
				return workspace ? { ...workspace, group: SESSION_WORKSPACE_GROUP_GITHUB } : undefined;
			},
		}]);
		const picker = createTestablePicker(disposables, providersService, true, {}, undefined, undefined);
		picker.setSelectedWorkspace(URI.file('/microsoft/vscode'), { fireEvent: false, persist: false });

		picker.selectWorkspaceActions();

		assert.deepStrictEqual({
			tabs: picker.getAvailableTabs(),
			items: picker.getItemLabels(),
		}, {
			tabs: [SESSION_WORKSPACE_GROUP_REMOTE],
			items: ['Repository', 'Attach Repository'],
		});
	});

	test('uses the attachable repository action for repository context', async () => {
		const actionRuns: string[] = [];
		const provider = createMockProvider('github', {
			browseActions: [
				{
					...makeBrowseAction('github', SESSION_WORKSPACE_GROUP_GITHUB, 'Add GitHub Repository...'),
					attachesContext: false,
					run: async () => {
						actionRuns.push('add');
						return { ...provider.resolveWorkspace(URI.file('/github/local'))!, group: SESSION_WORKSPACE_GROUP_LOCAL };
					},
				},
				{
					...makeBrowseAction('github', SESSION_WORKSPACE_GROUP_GITHUB, 'Repository...'),
					attachesContext: false,
					supportsContextAttachment: true,
					run: async () => {
						actionRuns.push('cloud');
						return { ...provider.resolveWorkspace(URI.file('/github/cloud'))!, group: SESSION_WORKSPACE_GROUP_GITHUB };
					},
				},
			],
		});
		providersService.setProviders([provider]);
		const picker = createTestablePicker(disposables, providersService, true, {}, undefined, undefined);
		picker.setSelectedWorkspace(URI.file('/microsoft/vscode'), { fireEvent: false, persist: false });

		picker.selectWorkspaceActions();

		const items = picker.getItemLabels();
		await picker.select('Attach Repository');

		assert.deepStrictEqual({ items, actionRuns }, {
			items: [
				'Add GitHub Repository',
				'Repository',
				'Attach Repository',
			],
			actionRuns: ['cloud'],
		});
	});

	test('promotes remote workspaces alongside GitHub workspaces when groups are combined', () => {
		const storage = disposables.add(new TestStorageService());
		const remoteUri = URI.parse('vscode-remote://host/remote-project');
		const gitHubUri = URI.parse('vscode-vfs://github/microsoft/vscode/HEAD');
		seedStorage(storage, [
			{ uri: remoteUri, providerId: 'agenthost-menu', checked: false },
			{ uri: gitHubUri, providerId: 'github', checked: false },
		]);
		const remoteProvider = createMockProvider('agenthost-menu', {
			connectionStatus: observableValue('remoteStatus', RemoteAgentHostConnectionStatus.disconnected),
			browseActions: [{
				...makeBrowseAction('agenthost-menu', SESSION_WORKSPACE_GROUP_REMOTE, 'Folders'),
				description: 'Provider agenthost-menu',
			}],
		});
		const gitHubProvider = createMockProvider('github', {
			browseActions: [{ ...makeBrowseAction('github', SESSION_WORKSPACE_GROUP_GITHUB, 'Repository...'), attachesContext: false, supportsContextAttachment: true }],
		});
		providersService.setProviders([
			{
				...remoteProvider,
				resolveWorkspace: uri => {
					const workspace = remoteProvider.resolveWorkspace(uri);
					return workspace ? { ...workspace, group: SESSION_WORKSPACE_GROUP_REMOTE } : undefined;
				},
			},
			{
				...gitHubProvider,
				resolveWorkspace: uri => {
					const workspace = gitHubProvider.resolveWorkspace(uri);
					return workspace ? { ...workspace, group: SESSION_WORKSPACE_GROUP_GITHUB } : undefined;
				},
			},
		]);
		const picker = createTestablePicker(disposables, providersService, true, {
			restoreFromSessions: false,
			getWorkspaceGroupAction: group => group === SESSION_WORKSPACE_GROUP_GITHUB ? {
				label: 'Sign in to GitHub',
				icon: Codicon.signIn,
				commandId: AGENTIC_SIGN_IN_COMMAND_ID,
				hideWorkspaceItems: true,
			} : undefined,
		}, undefined, storage);

		picker.selectWorkspaceActions();
		picker.selectTab(SESSION_WORKSPACE_GROUP_REMOTE);
		const remoteItem = picker.getItems().find(item => item.label === 'Remote');
		const remoteActions = remoteItem?.submenuActions?.[0];

		assert.deepStrictEqual({
			items: picker.getItemLabels(),
			remoteItems: remoteActions instanceof SubmenuAction ? remoteActions.actions.map(action => ({
				label: action.label,
				enabled: action.enabled,
				removable: typeof (action as { onRemove?: () => void }).onRemove === 'function',
			})) : undefined,
		}, {
			items: [
				'remote-project',
				'microsoft/vscode/HEAD',
				'Sign in to GitHub',
				'Provider agenthost-menu',
				'Repository',
				'Attach Repository',
				'Remote',
			],
			remoteItems: [
				{ label: 'Manage Provider agenthost-menu', enabled: true, removable: false },
			],
		});
	});

	test('deduplicates groups contributed by multiple providers / actions', () => {
		providersService.setProviders([
			createMockProvider('p1', { browseActions: [makeBrowseAction('p1', SESSION_WORKSPACE_GROUP_LOCAL)] }),
			createMockProvider('p2', { browseActions: [makeBrowseAction('p2', SESSION_WORKSPACE_GROUP_LOCAL), makeBrowseAction('p2', SESSION_WORKSPACE_GROUP_LOCAL)] }),
		]);
		const picker = createTestablePicker(disposables, providersService);
		assert.deepStrictEqual(picker.getAvailableTabs(), [SESSION_WORKSPACE_GROUP_LOCAL, SESSION_WORKSPACE_GROUP_REMOTE]);
	});

	test('appends custom group labels after Local', () => {
		providersService.setProviders([
			createMockProvider('p1', { browseActions: [makeBrowseAction('p1', 'Custom A'), makeBrowseAction('p1', SESSION_WORKSPACE_GROUP_LOCAL)] }),
			createMockProvider('p2', { browseActions: [makeBrowseAction('p2', 'Custom B'), makeBrowseAction('p2', SESSION_WORKSPACE_GROUP_REMOTE)] }),
		]);
		const picker = createTestablePicker(disposables, providersService);
		const tabs = picker.getAvailableTabs();
		assert.strictEqual(tabs[0], SESSION_WORKSPACE_GROUP_LOCAL);
		assert.deepStrictEqual(tabs.slice(1).sort(), ['Custom A', 'Custom B', SESSION_WORKSPACE_GROUP_REMOTE]);
	});

	test('ignores browse actions without a group', () => {
		providersService.setProviders([
			createMockProvider('p1', { browseActions: [makeBrowseAction('p1', undefined), makeBrowseAction('p1', SESSION_WORKSPACE_GROUP_LOCAL)] }),
		]);
		const picker = createTestablePicker(disposables, providersService);
		assert.deepStrictEqual(picker.getAvailableTabs(), [SESSION_WORKSPACE_GROUP_LOCAL, SESSION_WORKSPACE_GROUP_REMOTE]);
	});

	test('shows a sign-in action in the GitHub group', async () => {
		const executedCommands: string[] = [];
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: URI.file('/recent-repository'), providerId: 'p1', checked: true }]);
		const baseProvider = createMockProvider('p1', { browseActions: [makeBrowseAction('p1', SESSION_WORKSPACE_GROUP_GITHUB)] });
		providersService.setProviders([
			{
				...baseProvider,
				resolveWorkspace: uri => {
					const workspace = baseProvider.resolveWorkspace(uri);
					return workspace ? { ...workspace, group: SESSION_WORKSPACE_GROUP_GITHUB } : undefined;
				},
			},
		]);
		const picker = createTestablePicker(disposables, providersService, false, {
			restoreFromSessions: false,
			getWorkspaceGroupAction: group => group === SESSION_WORKSPACE_GROUP_GITHUB ? {
				label: 'Sign in to GitHub',
				icon: Codicon.signIn,
				commandId: AGENTIC_SIGN_IN_COMMAND_ID,
				hideWorkspaceItems: true,
			} : undefined,
		}, {
			executeCommand: async commandId => {
				executedCommands.push(commandId);
			},
		}, storage);
		picker.selectWorkspaceGroup(SESSION_WORKSPACE_GROUP_GITHUB);
		await picker.select('Sign in to GitHub');
		assert.deepStrictEqual({
			tabs: picker.getAvailableTabs(),
			itemLabels: picker.getItemLabels(),
			executedCommands,
		}, {
			tabs: [SESSION_WORKSPACE_GROUP_REMOTE],
			itemLabels: ['Sign in to GitHub'],
			executedCommands: [AGENTIC_SIGN_IN_COMMAND_ID],
		});
	});

	test('web GitHub picker includes entries owned outside the selected execution host', () => {
		const remoteProvider = createMockProvider('agenthost-remote-1');
		const githubProvider = createMockProvider('default-copilot');
		providersService.setProviders([remoteProvider, githubProvider]);
		const repositoryUri = URI.parse('vscode-vfs://github/microsoft/vscode/HEAD');
		const baseWorkspace = githubProvider.resolveWorkspace(URI.file('/copilot/repository'))!;
		const repositoryWorkspace: ISessionWorkspace = {
			...baseWorkspace,
			uri: repositoryUri,
			label: 'microsoft/vscode/HEAD',
			group: SESSION_WORKSPACE_GROUP_GITHUB,
			folders: baseWorkspace.folders.map(folder => ({ ...folder, root: repositoryUri, workingDirectory: repositoryUri })),
		};
		const repositoryAction = makeBrowseAction('default-copilot', SESSION_WORKSPACE_GROUP_GITHUB, 'Repository...');

		const items = buildWebWorkspacePickerItems.call({
			_agentHostFilterService: { selectedHost: hostEntry(remoteProvider.id) },
			sessionsProvidersService: providersService,
			_directPickerAttachesContext: false,
			_directPickerGroup: SESSION_WORKSPACE_GROUP_GITHUB,
			options: {},
			_getRecentWorkspaces: () => [{ workspace: { ...repositoryWorkspace, group: SESSION_WORKSPACE_GROUP_GITHUB }, providerId: githubProvider.id }],
			_matchesWorkspaceFilter: () => true,
			_getAllBrowseActions: () => [repositoryAction],
			_isSelectedFolder: () => false,
			_isProviderUnavailable: () => false,
			_removeRecentWorkspace: () => { },
		});

		assert.deepStrictEqual(items.map(item => ({
			label: item.label,
			providerId: item.item?.providerId,
			browseActionIndex: item.item?.browseActionIndex,
		})), [
			{ label: 'microsoft/vscode/HEAD', providerId: 'default-copilot', browseActionIndex: undefined },
			{ label: '', providerId: undefined, browseActionIndex: undefined },
			{ label: 'Repository...', providerId: undefined, browseActionIndex: 0 },
		]);
	});

	test('web consolidated workspace picker includes GitHub entries outside the selected host', () => {
		const remoteProvider = createMockProvider('agenthost-remote-1');
		const gitHubProvider = createMockProvider('default-copilot');
		providersService.setProviders([remoteProvider, gitHubProvider]);
		const remoteWorkspace = { ...remoteProvider.resolveWorkspace(URI.file('/remote/project'))!, group: SESSION_WORKSPACE_GROUP_REMOTE };
		const gitHubWorkspaceUri = URI.parse('vscode-vfs://github/microsoft/vscode/HEAD');
		const baseGitHubWorkspace = gitHubProvider.resolveWorkspace(URI.file('/copilot/repository'))!;
		const gitHubWorkspace: ISessionWorkspace = {
			...baseGitHubWorkspace,
			uri: gitHubWorkspaceUri,
			label: 'microsoft/vscode/HEAD',
			group: SESSION_WORKSPACE_GROUP_GITHUB,
			folders: baseGitHubWorkspace.folders.map(folder => ({ ...folder, root: gitHubWorkspaceUri, workingDirectory: gitHubWorkspaceUri })),
		};
		const remoteAction = makeBrowseAction(remoteProvider.id, SESSION_WORKSPACE_GROUP_REMOTE, 'Select Remote...');
		const repositoryAction = { ...makeBrowseAction(gitHubProvider.id, SESSION_WORKSPACE_GROUP_GITHUB, 'Repository...'), attachesContext: false };

		const items = buildWebWorkspacePickerItems.call({
			_agentHostFilterService: { selectedHost: hostEntry(remoteProvider.id) },
			sessionsProvidersService: providersService,
			_directPickerAttachesContext: false,
			_directPickerGroup: undefined,
			options: {
				getWorkspaceGroupAction: group => group === SESSION_WORKSPACE_GROUP_GITHUB ? {
					label: 'Sign in to GitHub',
					icon: Codicon.signIn,
					commandId: AGENTIC_SIGN_IN_COMMAND_ID,
					hideWorkspaceItems: true,
				} : undefined,
			},
			_getRecentWorkspaces: () => [
				{ workspace: remoteWorkspace, providerId: remoteProvider.id },
				{ workspace: gitHubWorkspace, providerId: gitHubProvider.id },
			],
			_matchesWorkspaceFilter: () => true,
			_getAllBrowseActions: () => [remoteAction, repositoryAction],
			_isSelectedFolder: () => false,
			_isProviderUnavailable: () => false,
			_removeRecentWorkspace: () => { },
		});

		assert.deepStrictEqual(items.map(item => item.label), [
			'remote/project',
			'microsoft/vscode/HEAD',
			'',
			'Sign in to GitHub',
			'Select Remote...',
			'Repository...',
		]);
	});

	test('separates repository actions and recents from issue and pull request context', () => {
		const storage = disposables.add(new TestStorageService());
		const recentUri = URI.parse('vscode-vfs://github/microsoft/vscode/HEAD');
		seedStorage(storage, [{ uri: recentUri, providerId: 'p1', checked: false }]);
		const baseProvider = createMockProvider('p1', {
			browseActions: [
				{ ...makeBrowseAction('p1', SESSION_WORKSPACE_GROUP_GITHUB, 'Repository...'), attachesContext: false, supportsContextAttachment: true },
				{ ...makeBrowseAction('p1', SESSION_WORKSPACE_GROUP_GITHUB, 'Issue...'), attachesContext: true },
				{ ...makeBrowseAction('p1', SESSION_WORKSPACE_GROUP_GITHUB, 'Pull Request...'), attachesContext: true },
			],
		});
		providersService.setProviders([{
			...baseProvider,
			resolveWorkspace: uri => {
				const workspace = baseProvider.resolveWorkspace(uri);
				return workspace ? { ...workspace, group: SESSION_WORKSPACE_GROUP_GITHUB } : undefined;
			},
		}]);
		const picker = createTestablePicker(disposables, providersService, true, {}, undefined, storage);

		picker.selectWorkspaceGroup(SESSION_WORKSPACE_GROUP_GITHUB, false);
		const repositoryItems = picker.getItemLabels();
		picker.selectWorkspaceGroup(SESSION_WORKSPACE_GROUP_GITHUB, true);
		const contextItems = picker.getItemLabels();

		assert.deepStrictEqual({
			repositoryItems,
			contextItems,
		}, {
			repositoryItems: ['microsoft/vscode/HEAD', 'Repository', 'Attach Repository'],
			contextItems: ['Issue', 'Pull Request'],
		});
	});

	test('excludes issue and pull request actions from the execution workspace picker', () => {
		providersService.setProviders([createMockProvider('p1', {
			browseActions: [
				{ ...makeBrowseAction('p1', SESSION_WORKSPACE_GROUP_GITHUB, 'Repository...'), attachesContext: false },
				{ ...makeBrowseAction('p1', SESSION_WORKSPACE_GROUP_GITHUB, 'Issue...'), attachesContext: true },
				{ ...makeBrowseAction('p1', SESSION_WORKSPACE_GROUP_GITHUB, 'Pull Request...'), attachesContext: true },
			],
		})]);
		const picker = createTestablePicker(disposables, providersService);

		picker.selectWorkspaceActions();
		picker.selectTab(SESSION_WORKSPACE_GROUP_GITHUB);

		assert.deepStrictEqual(picker.getItemLabels(), ['Repository']);
	});

	test('does not offer clear actions in workspace pickers', () => {
		providersService.setProviders([{
			...createMockProvider('p1', {
				browseActions: [
					{ ...makeBrowseAction('p1', SESSION_WORKSPACE_GROUP_GITHUB, 'Repository...'), attachesContext: false, supportsContextAttachment: true },
					{ ...makeBrowseAction('p1', SESSION_WORKSPACE_GROUP_GITHUB, 'Issue...'), attachesContext: true },
				],
			}),
			supportsLocalWorkspaces: true,
		}]);
		const picker = createTestablePicker(disposables, providersService);
		picker.setSelectedWorkspace(URI.file('/local/project'), { fireEvent: false, persist: false });

		picker.selectWorkspaceGroup(SESSION_WORKSPACE_GROUP_LOCAL, false);
		const folderItems = picker.getItemLabels();
		picker.selectWorkspaceGroup(SESSION_WORKSPACE_GROUP_GITHUB, false);
		const repositoryItems = picker.getItemLabels();
		picker.selectWorkspaceGroup(SESSION_WORKSPACE_GROUP_GITHUB, true);
		const contextItems = picker.getItemLabels();

		assert.deepStrictEqual({
			folderItems,
			repositoryItems,
			contextItems,
		}, {
			folderItems: ['Open Folder...'],
			repositoryItems: ['Repository', 'Attach Repository'],
			contextItems: ['Issue'],
		});
	});

	test('discovers groups from recent workspaces does not add extra tabs', () => {
		const provider: ISessionsProvider = {
			...createMockProvider('p1'),
			resolveWorkspace: (uri: URI): ISessionWorkspace => ({
				uri,
				label: uri.path,
				icon: Codicon.folder,
				group: 'Cloud',
				folders: [{
					root: uri,
					workingDirectory: uri,
					name: uri.path,
					description: undefined,
					gitRepository: { uri, workTreeUri: undefined, baseBranchName: undefined, gitHubInfo: constObservable(undefined) },
				}],
				requiresWorkspaceTrust: false,
				isVirtualWorkspace: false,
			}),
		};
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: URI.file('/repo'), providerId: 'p1', checked: false }]);
		providersService.setProviders([provider]);

		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IActionWidgetService, { isVisible: false, hide: () => { }, show: () => { }, updateItems: () => { } });
		instantiationService.stub(IContextViewService, { showContextView: () => ({ close: () => { } }), hideContextView: () => { }, layout: () => { } });
		instantiationService.stub(IStorageService, storage);
		instantiationService.stub(IUriIdentityService, { extUri });
		instantiationService.stub(ISessionsProvidersService, providersService);
		instantiationService.stub(IRemoteAgentHostService, { connections: [] });
		instantiationService.stub(IQuickInputService, {});
		instantiationService.stub(IClipboardService, {});
		instantiationService.stub(IPreferencesService, {});
		instantiationService.stub(IOutputService, {});
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true, [SESSIONS_WORKSPACES_ENABLED_SETTING]: false }));
		instantiationService.stub(ICommandService, { executeCommand: async () => { } });
		instantiationService.stub(IFileDialogService, {});
		instantiationService.stub(IDialogService, new TestDialogService());
		instantiationService.stub(IFileService, upcastPartial<IFileService>({
			onDidFilesChange: Event.None,
			onDidChangeFileSystemProviderRegistrations: Event.None,
			hasProvider: () => true,
			...statFolders(() => undefined),
		}));
		instantiationService.stub(IContextKeyService, new MockContextKeyService());
		instantiationService.stub(IMenuService, { createMenu: () => ({ onDidChange: Event.None, getActions: () => [], dispose: () => { } }) });
		instantiationService.stub(IWorkspacesService, {
			getRecentlyOpened: async () => ({ workspaces: [], files: [] }),
			onDidChangeRecentlyOpened: Event.None,
		});
		instantiationService.stub(ILogService, disposables.add(new NullLogService()));
		instantiationService.stub(ISessionsRecentWorkspacesService, disposables.add(instantiationService.createInstance(SessionsRecentWorkspacesService)));
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(IProductService, upcastPartial<IProductService>({}));
		const picker = disposables.add(instantiationService.createInstance(TestablePicker, {}));
		// Recent workspace group ('Cloud') is not added as a tab — only
		// browse actions and the always-present Remote group contribute tabs.
		assert.deepStrictEqual(picker.getAvailableTabs(), [SESSION_WORKSPACE_GROUP_REMOTE]);
	});
});

suite('WorkspacePicker - a composer outside the main window', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const seedRequestedTarget = Reflect.get(NewChatWidget.prototype, '_seedRequestedTarget') as (this: object, target: INewSessionTarget) => void;
	const syncWorkspacePickerFromActiveSession = Reflect.get(NewChatWidget.prototype, '_syncWorkspacePickerFromActiveSession') as (this: object) => boolean;
	const selectNoWorkspace = Reflect.get(NewChatWidget.prototype, 'selectNoWorkspace') as (this: object, options?: ICreateNewSessionOptions, selection?: ISelectNoWorkspaceOptions) => ISession | undefined;

	/** A composer, hosted or the main window's, whose picker is `picker`, showing `session`; its methods are the widget's. */
	function composer(picker: WorkspacePicker, hosted: boolean, session?: ISession) {
		const harness: Record<string, unknown> = {
			_draftHost: hosted ? { requestedTarget: constObservable(undefined) } : undefined,
			_workspacePicker: picker,
			_session: constObservable(session),
			_environment: constObservable(undefined),
			_pendingPreferredUpgrade: disposables.add(new MutableDisposable()),
			_newSessionCreation: disposables.add(new MutableDisposable()),
			sessionsProvidersService: { getProvider: () => undefined },
			sessionsManagementService: { isQuickChatTargetAvailable: () => true },
			_createNewSession: async () => { },
			_openQuickChat: () => upcastPartial<ISession>({ providerId: 'p', sessionType: 't' }),
			_reconcileWorkspaceEnvironment: () => { },
			_replaceDraftOnUnservableHarness: () => { },
			_pendingWorktreePlacement: observableValue<object | undefined>('pendingWorktreePlacement', undefined),
			_applyRequestedWorktreePlacement: () => { },
		};
		for (const method of ['_selectRequestedNoWorkspace', '_isRequestedAgent', '_seedRequestedTarget', '_syncWorkspacePickerDevContainerMode', '_getDraftWorkspaceConfig', 'selectNoWorkspace']) {
			const implementation = Reflect.get(NewChatWidget.prototype, method) as (...args: unknown[]) => unknown;
			harness[method] = (...args: unknown[]) => implementation.apply(harness, args);
		}
		return harness;
	}

	test('what a hosted composer selects on its own, as it starts or shows its kept draft again, is its own: the recent workspaces the main window\'s composer starts from stay as they were; the main composer\'s own selection is remembered there as before', async () => {
		const providersService = disposables.add(new MockSessionsProvidersService());
		providersService.setProviders([createMockProvider('local-1')]);
		const storage = disposables.add(new TestStorageService());
		const workspacesService = upcastPartial<IWorkspacesService>({ getRecentlyOpened: async () => ({ workspaces: [], files: [] }), onDidChangeRecentlyOpened: Event.None });
		const recents = await createResolvedRecentWorkspacesService(disposables, storage, providersService, workspacesService);
		const noWorkspaceOption = { getNoWorkspaceOption: () => ({ description: 'No workspace', isSelected: false, select: () => { } }) };
		const mainPicker = createTestPicker(disposables, providersService, storage, undefined, undefined, undefined, workspacesService, recents, noWorkspaceOption);
		mainPicker.setSelectedWorkspace(URI.file('/local/main'));
		const hostedPicker = createTestPicker(disposables, providersService, storage, undefined, undefined, undefined, workspacesService, recents, { ...noWorkspaceOption, ownNoWorkspaceSelection: true });
		const folder = (path: string) => upcastPartial<ISessionWorkspace>({ folders: [{ root: URI.file(path), workingDirectory: URI.file(path), name: path, description: undefined }] });
		const read = () => ({
			recents: { noWorkspace: recents.isNoWorkspaceChecked(), checked: (JSON.parse(storage.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE) ?? '[]') as { uri: { path: string }; checked: boolean }[]).filter(entry => entry.checked).map(entry => entry.uri.path) },
			hosted: { noWorkspace: hostedPicker.isNoWorkspaceSelected(), folder: hostedPicker.selectedFolderUri?.path },
		});

		seedRequestedTarget.call(composer(hostedPicker, true), { folderUri: URI.file('/local/hosted'), providerId: 'p', sessionTypeId: 't' });
		const hostedFolder = read();
		seedRequestedTarget.call(composer(hostedPicker, true), { providerId: 'p', sessionTypeId: 't' });
		const hostedNoWorkspace = read();
		syncWorkspacePickerFromActiveSession.call(composer(hostedPicker, true, upcastPartial<ISession>({ providerId: 'p', workspace: constObservable(folder('/local/kept')), isQuickChat: constObservable(false) })));
		const keptFolder = read();
		syncWorkspacePickerFromActiveSession.call(composer(hostedPicker, true, upcastPartial<ISession>({ providerId: 'p', workspace: constObservable(undefined), isQuickChat: constObservable(true) })));
		const keptNoWorkspace = read();
		selectNoWorkspace.call(composer(mainPicker, false), undefined, { userSelection: false });
		const mainNoWorkspace = read();

		const mainFolder = { noWorkspace: false, checked: ['/local/main'] };
		assert.deepStrictEqual({ hostedFolder, hostedNoWorkspace, keptFolder, keptNoWorkspace, mainNoWorkspace }, {
			hostedFolder: { recents: mainFolder, hosted: { noWorkspace: false, folder: '/local/hosted' } },
			hostedNoWorkspace: { recents: mainFolder, hosted: { noWorkspace: true, folder: undefined } },
			keptFolder: { recents: mainFolder, hosted: { noWorkspace: false, folder: '/local/kept' } },
			keptNoWorkspace: { recents: mainFolder, hosted: { noWorkspace: true, folder: undefined } },
			mainNoWorkspace: { recents: { noWorkspace: true, checked: [] }, hosted: { noWorkspace: true, folder: undefined } },
		});
	});
});

suite('WorkspacePicker - Allowed folders', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** A picker of an editor window's composer, which offers only the window's folders. */
	function createPicker(folders: readonly string[], noWorkspace?: { selected: boolean }, options?: Pick<IWorkspacePickerOptions, 'getAllowedFolderPresentation' | 'newWorktree'> & { readonly resolves?: (folderUri: URI) => boolean }) {
		const providersService = store.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1', { group: SESSION_WORKSPACE_GROUP_LOCAL });
		const resolveWorkspace = provider.resolveWorkspace;
		providersService.setProviders([{ ...provider, resolveWorkspace: (folderUri: URI) => options?.resolves && !options.resolves(folderUri) ? undefined : resolveWorkspace(folderUri) }]);
		const allowedFolders = observableValue<readonly URI[]>('allowedFolders', folders.map(folder => URI.file(folder)));
		let shows = 0;
		const shown: { listOptions?: IActionListOptions } = {};
		const actionWidgetService = upcastPartial<IActionWidgetService>({ isVisible: false, hide: () => { }, show: (...args: unknown[]) => { shows++; shown.listOptions = args[8] as IActionListOptions | undefined; }, updateItems: () => { } });
		const getNoWorkspaceOption = noWorkspace && (() => ({ description: 'No workspace', isSelected: noWorkspace.selected, select: () => { noWorkspace.selected = true; } }));
		const picker = createTestPicker(store, providersService, undefined, undefined, DispatchingWorkspacePicker, undefined, undefined, undefined, { restoreFromSessions: false, allowedFolders, getNoWorkspaceOption, ...options }, undefined, actionWidgetService) as DispatchingWorkspacePicker;
		const container = document.createElement('div');
		picker.render(container);
		const trigger = container.querySelector<HTMLElement>('[role="button"]')!;
		const snapshot = () => {
			picker.showPicker();
			return {
				items: picker.getItems().map(item => item.item?.folderUri?.path ?? item.label ?? item.kind),
				opens: shows,
				readOnly: trigger.getAttribute('aria-disabled'),
				ariaLabel: trigger.getAttribute('aria-label'),
			};
		};
		return { picker, allowedFolders, snapshot, shown };
	}

	test('shows each workspace by its own icon while it offers any workspace, as the Agents window\'s picker does; the window\'s presentation applies only while restricted to its folders', () => {
		// As the presentation of a window that shows a session's folder: every other folder is a worktree of it
		const { picker, allowedFolders } = createPicker([], undefined, { getAllowedFolderPresentation: () => ({ kind: 'worktree' }) });
		picker.setSelectedWorkspace(URI.file('/local/app'), { fireEvent: false });
		const icon = () => picker.getItems().find(item => item.item?.folderUri?.path === '/local/app')?.group?.icon?.id;
		const unrestricted = icon();
		allowedFolders.set([URI.file('/local/app')], undefined);
		const restricted = icon();

		assert.deepStrictEqual({ unrestricted, restricted }, { unrestricted: Codicon.folder.id, restricted: Codicon.worktree.id });
	});

	test('offers only the window\'s folders: read-only for one folder, such as a worktree, and a choice for several', () => {
		const { picker, allowedFolders, snapshot } = createPicker(['/local/vscode.worktrees/feature']);
		picker.setSelectedWorkspace(URI.file('/local/vscode.worktrees/feature'), { fireEvent: false });
		const worktreeWindow = snapshot();
		allowedFolders.set([URI.file('/local/vscode.worktrees/feature'), URI.file('/local/tools')], undefined);
		const multiRoot = snapshot();

		assert.deepStrictEqual({ worktreeWindow, multiRoot }, {
			worktreeWindow: { items: ['/local/vscode.worktrees/feature'], opens: 0, readOnly: 'true', ariaLabel: 'New session in this window\'s folder local/vscode.worktrees/feature' },
			multiRoot: { items: ['/local/vscode.worktrees/feature', '/local/tools'], opens: 1, readOnly: 'false', ariaLabel: 'New session in local/vscode.worktrees/feature' },
		});
	});

	test('its workspace trigger, as the composer renders it, is read-only for one folder without No Workspace and never clears to no workspace, also where workspaces can be opted out of', () => {
		const { picker, allowedFolders } = createPicker(['/local/vscode']);
		picker.setSelectedWorkspace(URI.file('/local/vscode'), { fireEvent: false });
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{ label: 'Workspace', ariaLabel: 'Choose a workspace', icon: Codicon.project, reflectsWorkspace: true, clearable: constObservable(true), attachesContext: false }]);
		const slot = container.querySelector<HTMLElement>('.sessions-workspace-picker-trigger')!;
		const trigger = [...slot.querySelectorAll<HTMLElement>('[role="button"]')].find(element => !element.classList.contains('sessions-workspace-clear-button'))!;
		const snapshot = () => ({
			hidden: slot.hidden,
			readOnly: trigger.getAttribute('aria-disabled'),
			popup: trigger.getAttribute('aria-haspopup'),
			chevrons: trigger.querySelectorAll('.sessions-chat-dropdown-chevron').length,
			clearHidden: slot.querySelector<HTMLElement>('.sessions-workspace-clear-button')?.hidden,
		});
		const oneFolder = snapshot();
		picker.clearSelection();
		const afterClear = picker.selectedFolderUri?.path;
		allowedFolders.set([URI.file('/local/vscode'), URI.file('/local/tools')], undefined);

		assert.deepStrictEqual({ oneFolder, afterClear, twoFolders: snapshot() }, {
			oneFolder: { hidden: false, readOnly: 'true', popup: 'false', chevrons: 0, clearHidden: true },
			afterClear: '/local/vscode',
			twoFolders: { hidden: false, readOnly: 'false', popup: 'listbox', chevrons: 1, clearHidden: true },
		});
	});

	test('offers Chat beside the window\'s one folder where the composer offers No Workspace, as in the Agents mode, as the Agents window\'s picker does: a choice rather than read-only', async () => {
		const noWorkspace = { selected: false };
		const { picker, snapshot } = createPicker(['/local/vscode'], noWorkspace);
		picker.setSelectedWorkspace(URI.file('/local/vscode'), { fireEvent: false });
		const items = () => picker.getItems().map(item => item.kind === ActionListItemKind.Separator ? '---' : `${item.label}${item.item?.checked ? ' *' : ''}`);
		const atFolder = { ...snapshot(), items: items() };
		await picker.dispatchItem(picker.getItems().find(item => item.item?.id === 'workspacePicker.chat')!.item!);
		const chatSelected = noWorkspace.selected;
		picker.selectNoWorkspace(true, false);
		const atChat = items();
		await picker.dispatchFolder(URI.file('/local/vscode'), 'local-1');

		assert.deepStrictEqual({ atFolder, chatSelected, atChat, folderAgain: picker.selectedFolderUri?.path }, {
			atFolder: { items: ['Chat', '---', 'local/vscode *'], opens: 1, readOnly: null, ariaLabel: 'New session in local/vscode' },
			chatSelected: true,
			atChat: ['Chat *', '---', 'local/vscode'],
			folderAgain: '/local/vscode',
		});
	});

	test('offers the linked checkouts of the window\'s folder by their branch, and New Worktree, which the trigger shows until a folder is picked again', async () => {
		const newWorktree = { selected: false };
		const { picker } = createPicker(['/local/vscode', '/local/vscode.worktrees/a'], undefined, {
			getAllowedFolderPresentation: folderUri => folderUri.path === '/local/vscode.worktrees/a' ? { uri: folderUri, label: 'a', description: 'feature-a', icon: Codicon.gitBranchCheckout } : undefined,
			newWorktree: { isAvailable: () => true, isSelected: () => newWorktree.selected, setSelected: selected => { newWorktree.selected = selected; } },
		});
		picker.setSelectedWorkspace(URI.file('/local/vscode'), { fireEvent: false });
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{ label: 'Workspace', ariaLabel: 'Choose a workspace', icon: Codicon.project, reflectsWorkspace: true, attachesContext: false }]);
		const trigger = container.querySelector<HTMLElement>('.sessions-workspace-picker-trigger [role="button"]')!;
		const snapshot = () => ({
			items: picker.getItems().map(item => item.kind === ActionListItemKind.Separator ? '---' : `${item.label}${item.description ? ` (${item.description})` : ''}${item.item?.checked ? ' *' : ''}`),
			trigger: trigger.getAttribute('aria-label'),
		});

		const folder = snapshot();
		await picker.dispatchItem(picker.getItems().find(item => item.label === 'New Worktree')!.item!);
		const inNewWorktree = snapshot();
		await picker.dispatchFolder(URI.file('/local/vscode'), 'local-1');

		assert.deepStrictEqual({ folder, inNewWorktree, folderAgain: snapshot(), selected: newWorktree.selected }, {
			folder: { items: ['local/vscode *', 'a (feature-a)', '---', 'New Worktree'], trigger: 'Workspace: local/vscode' },
			inNewWorktree: { items: ['local/vscode', 'a (feature-a)', '---', 'New Worktree *'], trigger: 'Workspace: local/vscode - New Worktree' },
			folderAgain: { items: ['local/vscode *', 'a (feature-a)', '---', 'New Worktree'], trigger: 'Workspace: local/vscode' },
			selected: false,
		});
	});

	test('lays out its choices with details as the Agents window\'s isolation picker does, and its worktrees aligned with them', async () => {
		const { picker, shown } = createPicker(['/local/vscode.worktrees/b', '/local/vscode'], undefined, {
			getAllowedFolderPresentation: folderUri => folderUri.path === '/local/vscode'
				? { kind: 'folder', current: true }
				: { label: 'b', description: 'feature-b', icon: Codicon.gitBranchCheckout, kind: 'worktree', current: false },
			newWorktree: { isAvailable: () => true, isSelected: () => false, setSelected: () => { } },
		});
		picker.setSelectedWorkspace(URI.file('/local/vscode'), { fireEvent: false });
		picker.showPicker();
		const render = (items: readonly IActionListItem<unknown>[], listOptions: IActionListOptions | undefined) => {
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.set(IKeybindingService, new MockKeybindingService());
			instantiationService.set(IHoverService, NullHoverService);
			instantiationService.set(IOpenerService, NullOpenerService);
			const widget = store.add(instantiationService.createInstance(ActionListWidget<unknown>, 'layout', false, items, { onHide: () => { }, onSelect: () => { } }, undefined, listOptions));
			const wrapper = mainWindow.document.body.appendChild(document.createElement('div'));
			wrapper.classList.add('action-widget');
			wrapper.appendChild(widget.domNode);
			store.add({ dispose: () => wrapper.remove() });
			widget.layout(400, 400);
			return [...widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row.action')].map(row => {
				const bounds = row.getBoundingClientRect();
				const of = (selector: string) => {
					const element = row.querySelector<HTMLElement>(selector);
					const b = element && mainWindow.getComputedStyle(element).display !== 'none' ? element.getBoundingClientRect() : undefined;
					return b && { left: b.left - bounds.left, top: b.top - bounds.top };
				};
				const icon = row.querySelector<HTMLElement>('.codicon');
				return { height: bounds.height, iconSize: icon && mainWindow.getComputedStyle(icon).fontSize, title: of('.title'), detail: of('.detail') };
			});
		};
		// As the isolation picker shows its choices: by their icons, with no list options of its own
		const [isolation] = render([{ kind: ActionListItemKind.Action, label: 'New Worktree', detail: 'Creates a separate copy for this session', group: { title: '', icon: Codicon.worktree }, item: {} }], undefined);
		const rows = render(picker.getItems(), shown.listOptions);
		const twoLine = rows.filter(row => row.detail);
		const worktree = rows.find(row => !row.detail)!;

		assert.deepStrictEqual({
			twoLine: twoLine.map(row => ({ ...row, title: { left: row.title?.left, top: row.title?.top } })),
			worktree: { iconSize: worktree.iconSize, titleLeft: worktree.title?.left },
		}, {
			// The folder and New Worktree
			twoLine: [isolation, isolation].map(row => ({ ...row, title: { left: row.title?.left, top: row.title?.top } })),
			worktree: { iconSize: isolation.iconSize, titleLeft: isolation.title?.left },
		});
	});

	test('offers the window\'s folder and New Worktree first, each with what it does below its name and without a check mark, then under Worktrees the worktrees, with the current one first, described as current', async () => {
		let current = '/local/vscode.worktrees/b';
		const { picker } = createPicker(['/local/vscode.worktrees/b', '/local/vscode', '/local/vscode.worktrees/a'], undefined, {
			getAllowedFolderPresentation: folderUri => folderUri.path === '/local/vscode'
				? { kind: 'folder', current: current === folderUri.path }
				: { label: folderUri.path.split('/').pop(), description: `feature-${folderUri.path.split('/').pop()}`, icon: Codicon.gitBranchCheckout, kind: 'worktree', current: current === folderUri.path },
			newWorktree: { isAvailable: () => true, isSelected: () => false, setSelected: () => { } },
		});
		picker.setSelectedWorkspace(URI.file('/local/vscode.worktrees/b'), { fireEvent: false });
		const items = () => picker.getItems().map(item => item.kind === ActionListItemKind.Separator
			? `---${item.label ? ` ${item.label}` : ''}`
			: `${item.label}${item.description ? ` (${item.description})` : ''}${item.item?.checked ? ' *' : ''}`);

		const atWorktree = items();
		const ariaLabels = picker.getItems().filter(item => item.item?.folderUri).map(item => item.item?.ariaLabel ?? null);
		current = '/local/vscode';
		await picker.dispatchFolder(URI.file('/local/vscode'), 'local-1');
		const atFolder = items();
		const actions = picker.getItems().filter(item => item.kind === ActionListItemKind.Action);
		const details = actions.map(item => item.detail ?? null);
		const checkMarks = actions.filter(item => item.group?.icon?.id === Codicon.check.id).length;

		assert.deepStrictEqual({ atWorktree, ariaLabels, atFolder, details, checkMarks }, {
			atWorktree: ['local/vscode', 'New Worktree', '--- Worktrees', 'b (Current) *', 'a (feature-a)'],
			// Screen readers hear where the window's folder is now, apart from the checked choice
			ariaLabels: [null, 'b, Current', null],
			atFolder: ['local/vscode (Current) *', 'New Worktree', '--- Worktrees', 'b (feature-b)', 'a (feature-a)'],
			details: ['Works in the folder already on this computer', 'Creates a separate copy for this session', null, null],
			checkMarks: 0,
		});
	});

	test('picking another folder after New Worktree selects it, also where leaving New Worktree selects the first folder again as its configuration changes', async () => {
		const newWorktree = { selected: true };
		const { picker } = createPicker(['/local/a', '/local/b'], undefined, {
			newWorktree: {
				isAvailable: () => true,
				isSelected: () => newWorktree.selected,
				setSelected: selected => {
					newWorktree.selected = selected;
					// As the composer does as the draft's configuration changes: it selects the draft's folder again
					picker.setSelectedWorkspace(URI.file('/local/a'), { fireEvent: false });
				},
			},
		});
		picker.setSelectedWorkspace(URI.file('/local/a'), { fireEvent: false });
		const picked = await picker.dispatchFolder(URI.file('/local/b'), 'local-1');

		assert.deepStrictEqual({ picked, selected: picker.selectedFolderUri?.path, newWorktree: newWorktree.selected }, { picked: true, selected: '/local/b', newWorktree: false });
	});

	test('is read-only for its one folder only once the folder is selected', () => {
		const { picker, snapshot } = createPicker(['/local/vscode']);
		const unselected = snapshot();
		picker.setSelectedWorkspace(URI.file('/local/vscode'), { fireEvent: false });

		assert.deepStrictEqual({ unselected: { readOnly: unselected.readOnly, items: unselected.items }, selected: { readOnly: snapshot().readOnly } }, {
			unselected: { readOnly: null, items: ['/local/vscode'] },
			selected: { readOnly: 'true' },
		});
	});

	test('the window\'s folder at one of its worktrees shows as that worktree, by its icon and branch, also on the trigger; its primary location as a folder', () => {
		const { picker } = createPicker(['/local/vscode.worktrees/a', '/local/vscode'], undefined, {
			getAllowedFolderPresentation: folderUri => folderUri.path === '/local/vscode.worktrees/a' ? { uri: folderUri, label: 'a', description: 'feature-a', icon: Codicon.gitBranchCheckout } : undefined,
		});
		picker.setSelectedWorkspace(URI.file('/local/vscode.worktrees/a'), { fireEvent: false });
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{ label: 'Workspace', ariaLabel: 'Choose a workspace', icon: Codicon.project, reflectsWorkspace: true, attachesContext: false }]);
		const trigger = container.querySelector<HTMLElement>('.sessions-workspace-picker-trigger [role="button"]')!;

		assert.deepStrictEqual({
			// By the choice's own icon, without a check mark on the selected one: the trigger shows it
			items: picker.getItems().map(item => `${item.group?.icon?.id} ${item.labelIcon?.id} ${item.label}${item.description ? ` (${item.description})` : ''}`),
			trigger: { label: trigger.getAttribute('aria-label'), worktreeIcon: !!trigger.querySelector(`.${ThemeIcon.asClassNameArray(Codicon.gitBranchCheckout).join('.')}`) },
		}, {
			items: ['git-branch-checkout undefined a (feature-a)', 'folder undefined local/vscode'],
			trigger: { label: 'Workspace: a', worktreeIcon: true },
		});
	});

	test('with a window\'s folder and its worktrees, shows New Worktree and the worktrees by the worktree icon, and its chip by its icon and name, or New Worktree by that name, also from a worktree, naming what it is for screen readers and on hover', async () => {
		const newWorktree = { selected: false };
		const { picker } = createPicker(['/local/vscode', '/local/vscode.worktrees/a'], undefined, {
			getAllowedFolderPresentation: folderUri => folderUri.path === '/local/vscode'
				? { kind: 'folder' }
				: { label: 'a', description: 'feature-a', icon: Codicon.gitBranchCheckout, kind: 'worktree' },
			newWorktree: { isAvailable: () => true, isSelected: () => newWorktree.selected, setSelected: selected => { newWorktree.selected = selected; } },
		});
		picker.setSelectedWorkspace(URI.file('/local/vscode'), { fireEvent: false });
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{ label: 'Workspace', ariaLabel: 'Choose a workspace', icon: Codicon.project, reflectsWorkspace: true, attachesContext: false }]);
		const trigger = container.querySelector<HTMLElement>('.sessions-workspace-picker-trigger [role="button"]')!;
		const iconOf = (element: Element | null) => [...element?.classList ?? []].find(name => name.startsWith('codicon-') && name !== 'codicon-chevron-down-compact')?.slice('codicon-'.length);
		const chip = () => ({
			icon: iconOf(trigger.querySelector('.codicon:not(.sessions-chat-dropdown-chevron)')),
			label: trigger.querySelector('.sessions-chat-dropdown-label')?.textContent ?? null,
			ariaLabel: trigger.getAttribute('aria-label'),
			hover: picker.getSelectedLocationDescription() ?? null,
		});
		const items = () => picker.getItems().filter(item => item.kind !== ActionListItemKind.Separator).map(item => `${item.group?.icon?.id} ${item.label}${item.item?.checked ? ' *' : ''}`);

		const atFolder = { items: items(), chip: chip() };
		await picker.dispatchItem(picker.getItems().find(item => item.label === 'New Worktree')!.item!);
		const inNewWorktree = chip();
		await picker.dispatchFolder(URI.file('/local/vscode.worktrees/a'), 'local-1');
		const atWorktree = { items: items(), chip: chip() };
		await picker.dispatchItem(picker.getItems().find(item => item.label === 'New Worktree')!.item!);

		assert.deepStrictEqual({ atFolder, inNewWorktree, atWorktree, fromWorktree: { chip: chip(), selected: newWorktree.selected } }, {
			atFolder: {
				items: ['folder local/vscode *', 'worktree New Worktree', 'worktree a'],
				chip: { icon: 'folder', label: 'local/vscode', ariaLabel: 'Folder: local/vscode', hover: 'Folder: local/vscode' },
			},
			inNewWorktree: { icon: 'worktree', label: 'New Worktree', ariaLabel: 'New worktree of local/vscode', hover: 'New worktree of local/vscode' },
			atWorktree: {
				items: ['folder local/vscode', 'worktree New Worktree', 'worktree a *'],
				chip: { icon: 'worktree', label: 'a', ariaLabel: 'Worktree: a', hover: 'Worktree: a' },
			},
			fromWorktree: { chip: { icon: 'worktree', label: 'New Worktree', ariaLabel: 'New worktree of local/vscode', hover: 'New worktree of local/vscode' }, selected: true },
		});
	});

	test('New Worktree from a worktree of one of several folders names the worktree, not another folder, as it cannot tell which folder the worktree is of', async () => {
		const newWorktree = { selected: false };
		const { picker } = createPicker(['/local/alpha', '/local/beta', '/local/beta.worktrees/b'], undefined, {
			getAllowedFolderPresentation: folderUri => folderUri.path === '/local/beta.worktrees/b' ? { label: 'b', kind: 'worktree' } : { kind: 'folder' },
			newWorktree: { isAvailable: () => true, isSelected: () => newWorktree.selected, setSelected: selected => { newWorktree.selected = selected; } },
		});
		picker.setSelectedWorkspace(URI.file('/local/beta.worktrees/b'), { fireEvent: false });
		await picker.dispatchItem(picker.getItems().find(item => item.label === 'New Worktree')!.item!);

		assert.deepStrictEqual({ hover: picker.getSelectedLocationDescription(), selected: newWorktree.selected }, { hover: 'New worktree of b', selected: true });
	});

	test('New Worktree from a worktree, beside a folder with a kind and one without, which shows as a folder too, names the worktree', async () => {
		const newWorktree = { selected: false };
		const { picker } = createPicker(['/local/alpha', '/local/beta', '/local/beta.worktrees/b'], undefined, {
			getAllowedFolderPresentation: folderUri => folderUri.path === '/local/beta.worktrees/b' ? { label: 'b', kind: 'worktree' } : folderUri.path === '/local/alpha' ? { kind: 'folder' } : undefined,
			newWorktree: { isAvailable: () => true, isSelected: () => newWorktree.selected, setSelected: selected => { newWorktree.selected = selected; } },
		});
		picker.setSelectedWorkspace(URI.file('/local/beta.worktrees/b'), { fireEvent: false });
		await picker.dispatchItem(picker.getItems().find(item => item.label === 'New Worktree')!.item!);

		assert.deepStrictEqual(picker.getSelectedLocationDescription(), 'New worktree of b');
	});

	test('at a worktree selected by another form of its path, which no provider resolves, selects the worktree the window\'s folder is at, as one selection with its events, so its row is checked, its chip shows it and New Worktree sticks', async () => {
		const newWorktree = { selected: false };
		const { picker } = createPicker(['/local/vscode.worktrees/a', '/local/vscode', '/private/local/vscode.worktrees/a'], undefined, {
			// The window's folder is at the worktree, also by the other form of its path
			getAllowedFolderPresentation: folderUri => folderUri.path === '/local/vscode' ? { kind: 'folder' } : { label: 'a', kind: 'worktree', current: true },
			newWorktree: { isAvailable: () => true, isSelected: () => newWorktree.selected, setSelected: selected => { newWorktree.selected = selected; } },
			resolves: folderUri => !folderUri.path.startsWith('/private/'),
		});
		const events: string[] = [];
		store.add(picker.onDidSelectWorkspace(folderUri => events.push(`select ${folderUri?.path}`)));
		store.add(picker.onDidChangeSelection(() => events.push(`change ${picker.selectedFolderUri?.path}`)));
		picker.setSelectedWorkspace(URI.file('/private/local/vscode.worktrees/a'));
		// Before any trigger renders it, as a composer reads it
		const selected = picker.selectedFolderUri?.path;
		const container = document.createElement('div');
		picker.renderCategoryTriggers(container, [{ label: 'Workspace', ariaLabel: 'Choose a workspace', icon: Codicon.project, reflectsWorkspace: true, attachesContext: false }]);
		const trigger = container.querySelector<HTMLElement>('.sessions-workspace-picker-trigger [role="button"]')!;
		const checked = () => picker.getItems().filter(item => item.item?.checked).map(item => item.item?.folderUri?.path ?? item.label);
		const atWorktree = { selected, events: [...events], checked: checked(), ariaLabel: trigger.getAttribute('aria-label'), worktreeIcon: !!trigger.querySelector('.codicon-worktree') };
		await picker.dispatchItem(picker.getItems().find(item => item.label === 'New Worktree')!.item!);

		assert.deepStrictEqual({ atWorktree, inNewWorktree: { checked: checked(), label: trigger.querySelector('.sessions-chat-dropdown-label')?.textContent, selected: picker.selectedFolderUri?.path } }, {
			atWorktree: { selected: '/local/vscode.worktrees/a', events: ['change /local/vscode.worktrees/a', 'select /local/vscode.worktrees/a'], checked: ['/local/vscode.worktrees/a'], ariaLabel: 'Worktree: a', worktreeIcon: true },
			inNewWorktree: { checked: ['New Worktree'], label: 'New Worktree', selected: '/local/vscode.worktrees/a' },
		});
	});

	test('a worktree selected by another form of its path before the window\'s folder is known to be there is selected again by the worktree, once, with its events, as the folders tell', () => {
		let known = false;
		const { picker, allowedFolders } = createPicker(['/local/vscode.worktrees/a', '/local/vscode', '/private/local/vscode.worktrees/a'], undefined, {
			getAllowedFolderPresentation: folderUri => folderUri.path === '/local/vscode' ? { kind: 'folder' } : { label: 'a', kind: 'worktree', current: known },
			resolves: folderUri => !folderUri.path.startsWith('/private/'),
		});
		picker.setSelectedWorkspace(URI.file('/private/local/vscode.worktrees/a'), { fireEvent: false });
		const before = picker.selectedFolderUri?.path;
		const events: string[] = [];
		store.add(picker.onDidSelectWorkspace(folderUri => events.push(`select ${folderUri?.path}`)));
		store.add(picker.onDidChangeSelection(() => events.push(`change ${picker.selectedFolderUri?.path}`)));
		known = true;
		allowedFolders.set([...allowedFolders.get()], undefined);

		assert.deepStrictEqual({ before, after: picker.selectedFolderUri?.path, events }, {
			before: '/private/local/vscode.worktrees/a',
			after: '/local/vscode.worktrees/a',
			events: ['change /local/vscode.worktrees/a', 'select /local/vscode.worktrees/a'],
		});
	});

	test('a selected folder that leaves the window gives way to the window\'s first folder', () => {
		const { picker, allowedFolders } = createPicker(['/local/a', '/local/b']);
		const selections: string[] = [];
		store.add(picker.onDidSelectWorkspace(folder => selections.push(folder?.path ?? 'none')));
		picker.setSelectedWorkspace(URI.file('/local/b'));
		allowedFolders.set([URI.file('/local/a')], undefined);

		assert.deepStrictEqual({ selected: picker.selectedFolderUri?.path, selections }, { selected: '/local/a', selections: ['/local/b', '/local/a'] });
	});

	test('selects no folder outside the window\'s folders', () => {
		const { picker } = createPicker(['/local/vscode', '/local/tools']);
		picker.setSelectedWorkspace(URI.file('/local/tools'), { fireEvent: false });
		picker.setSelectedWorkspace(URI.file('/local/elsewhere'), { fireEvent: false });

		assert.strictEqual(picker.selectedFolderUri?.path, '/local/tools');
	});
});

suite('WebWorkspacePicker - Allowed folders', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** A web picker of an editor window's composer, with a recent workspace outside the window's folders it must not offer. */
	function createPicker(folders: readonly string[], phone: boolean) {
		const providersService = disposables.add(new MockSessionsProvidersService());
		const provider = createMockProvider('local-1', { group: SESSION_WORKSPACE_GROUP_LOCAL });
		providersService.setProviders([provider]);
		const storage = disposables.add(new TestStorageService());
		seedStorage(storage, [{ uri: URI.file('/local/recent'), providerId: provider.id, checked: false }]);
		const workbench = document.createElement('div');
		workbench.classList.toggle('phone-layout', phone);
		document.body.appendChild(workbench);
		disposables.add(toDisposable(() => workbench.remove()));
		let shows = 0;
		const actionWidgetService = upcastPartial<IActionWidgetService>({ isVisible: false, hide: () => { }, show: () => { shows++; }, updateItems: () => { } });
		const picker = createTestPicker(
			disposables, providersService, storage, undefined, TestWebWorkspacePicker,
			undefined, undefined, undefined, { restoreFromSessions: false, allowedFolders: constObservable(folders.map(folder => URI.file(folder))) },
			undefined, actionWidgetService, undefined, upcastPartial<IAgentHostFilterService>({ onDidChange: Event.None, selectedHost: hostEntry(provider.id), rediscover: async () => false }),
			upcastPartial<IWorkbenchLayoutService>({ mainContainer: workbench }),
		);
		assert.ok(picker instanceof TestWebWorkspacePicker);
		picker.setSelectedWorkspace(URI.file(folders[0]), { fireEvent: false });
		const trigger = document.createElement('button');
		workbench.appendChild(trigger);
		const open = async () => {
			picker.showPicker(false, trigger);
			await timeout(0);
			const sheet = workbench.querySelector('.mobile-picker-sheet');
			const state = {
				items: picker.getItems().map(item => item.item?.folderUri?.path ?? item.label ?? item.kind),
				popups: shows,
				sheet: sheet ? Array.from(sheet.querySelectorAll('.mobile-picker-sheet-label')).map(row => row.textContent) : undefined,
			};
			workbench.querySelector<HTMLButtonElement>('.mobile-picker-sheet-done')?.click();
			await timeout(300);
			return state;
		};
		return { open };
	}

	test('on a desktop browser, offers only the window\'s folders and does not open for one', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const oneFolder = await createPicker(['/local/vscode'], false).open();
		const twoFolders = await createPicker(['/local/vscode', '/local/tools'], false).open();

		assert.deepStrictEqual({ oneFolder, twoFolders }, {
			oneFolder: { items: ['/local/vscode'], popups: 0, sheet: undefined },
			twoFolders: { items: ['/local/vscode', '/local/tools'], popups: 1, sheet: undefined },
		});
	}));

	test('on a phone, opens no sheet for one folder, and a sheet of only the window\'s folders, without browse actions, for several', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const oneFolder = await createPicker(['/local/vscode'], true).open();
		const twoFolders = await createPicker(['/local/vscode', '/local/tools'], true).open();

		assert.deepStrictEqual({ oneFolder, twoFolders }, {
			oneFolder: { items: ['/local/vscode'], popups: 0, sheet: undefined },
			twoFolders: { items: ['/local/vscode', '/local/tools'], popups: 0, sheet: ['local/vscode', 'local/tools'] },
		});
	}));
});
