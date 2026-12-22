/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { IAgentsModeService, NullAgentsModeService } from '../../../../../services/agentsMode/common/agentsMode.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { SESSIONS_LIST_INBOX_ENABLED_SETTING } from '../../../common/sessionConfig.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationOverrides, IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { SyncDescriptor } from '../../../../../../platform/instantiation/common/descriptors.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { ViewPane } from '../../../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../../../browser/parts/views/viewPaneContainer.js';
import { Extensions as ViewExtensions, IViewContainersRegistry, IViewDescriptor, IViewsRegistry, ViewContainer, ViewContainerLocation } from '../../../../../common/views.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { ISessionHost } from '../../../../../services/sessions/browser/sessionHost.js';
import { IWorkbenchLayoutService } from '../../../../../services/layout/browser/layoutService.js';
import { ILifecycleService } from '../../../../../services/lifecycle/common/lifecycle.js';
import { IViewsService } from '../../../../../services/views/common/viewsService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { ILanguageModelToolsService } from '../../../../chat/common/tools/languageModelToolsService.js';
import { FindAgentSessionInViewerAction, RefreshAgentSessionsViewerAction } from '../../../../chat/browser/agentSessions/agentSessionsActions.js';
import { ChatViewPane } from '../../../../chat/browser/widgetHosts/viewPane/chatViewPane.js';
import { ChatViewContainerId, ChatViewId } from '../../../../chat/browser/chat.js';
import { IChatViewHostService, IChatViewHostShownSession } from '../../../../chat/browser/chatViewHost.js';
import { autorun, constObservable, derived, ISettableObservable, observableValue, transaction } from '../../../../../../base/common/observable.js';
import { extUri } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IChat, ISession, SessionStatus } from '../../../../../services/sessions/common/session.js';
import { EditorWindowMainSessionHost, EditorWindowShownChatService, IEditorWindowShownChatService } from '../../../browser/agentsView/editorWindowMainSessionHost.js';
import { ChatConfiguration, getDefaultNewChatSessionTypeAndReason, OPEN_AGENTS_WINDOW_COMMAND_ID, OPEN_WORKSPACE_IN_AGENTS_WINDOW_COMMAND_ID } from '../../../../chat/common/constants.js';
import { IChatSessionsService, localChatSessionType, SessionType } from '../../../../chat/common/chatSessionsService.js';
import { MockChatSessionsService } from '../../../../chat/test/common/mockChatSessionsService.js';
import { TestContextService, TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { IUserDataProfile } from '../../../../../../platform/userDataProfile/common/userDataProfile.js';
import { DidChangeUserDataProfileEvent, IUserDataProfileService } from '../../../../../services/userDataProfile/common/userDataProfile.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IManagedSettingsService, NullManagedSettingsService } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { ChatViewSessionsListService, IChatViewSessionsListService } from '../../../../chat/common/chatViewSessionsListService.js';
import { ChatViewSessionsGate } from '../../../browser/chatView/chatViewSessionsList.contribution.js';
import { ILocalChatAvailabilityService, LocalChatAvailabilityService } from '../../../../chat/common/localChatAvailability.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../../platform/configuration/common/configurationRegistry.js';
import { Menus } from '../../../browser/menus.js';
import { SessionsList } from '../../../browser/views/sessionsList.js';
import { SessionGroupToolbarMenuId, SessionItemContextMenuId, SessionSectionToolbarMenuId, SessionsGrouping } from '../../../browser/views/sessionsListCommon.js';
import { ISessionChange, ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { EditorWindowSessionsPresenterService, IEditorWindowSessionsPresenter, IEditorWindowSessionsPresenterService } from '../../../browser/editorWindow/editorWindowSessionsPresenter.js';
import { EditorWindowSessionsService } from '../../../browser/agentsView/editorWindowSessionsService.js';
import { ISessionsProvidersService } from '../../../browser/sessionsProvidersService.js';
import { ChatViewSessionsListProvider } from '../../../browser/agentsView/chatViewSessionsList.js';
import { InSessionsViewContext, ISessionsViewLocator, SessionsView, SessionsViewId } from '../../../browser/views/sessionsView.js';
import { ChatViewSessionsGroupingState } from '../../../browser/agentsView/editorWindowSessionsList.js';
import { AccessibleViewRegistry } from '../../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { FocusedViewContext, IsSessionsWindowContext } from '../../../../../common/contextkeys.js';
import { SessionsListNotificationFocused } from '../../../browser/views/sessionsListNotification.js';
import { ChatViewSessionsListAccessibilityHelp, ChatViewSessionsListHelpHint } from '../../../browser/chatView/chatViewSessionsListAccessibilityHelp.js';
import { AccessibleViewType } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { ResolvedKeybinding } from '../../../../../../base/common/keybindings.js';
import { AccessibilityVerbositySettingId } from '../../../../accessibility/browser/accessibilityConfiguration.js';
import { IEditorWindowSessionsRuntime } from '../../../browser/editorWindow/editorWindowSessionsRuntime.js';
import { IAgentsViewProvidersService } from '../../../browser/agentsView/agentsViewProviders.js';

/** How many items the context menu of a session has: the actions of the sessions list add theirs. */
function sessionItemMenuItems(): number {
	return MenuRegistry.getMenuItems(SessionItemContextMenuId).length;
}

/** The pane of the Chat view, as the chat contributions register it: unless they are loaded, a stand-in. */
class ChatViewPaneStandIn extends ViewPane { }

/** A configuration whose workspace can override a user setting, which it reports as the user's and the workspace's values. */
class WorkspaceConfigurationService extends TestConfigurationService {
	readonly workspaceValues = new Map<string, unknown>();

	override getValue<T>(arg1?: string | IConfigurationOverrides, arg2?: IConfigurationOverrides): T | undefined {
		return typeof arg1 === 'string' && this.workspaceValues.has(arg1) ? this.workspaceValues.get(arg1) as T : super.getValue<T>(arg1, arg2);
	}

	override inspect<T>(key: string, overrides?: IConfigurationOverrides): IConfigurationValue<T> {
		const userValue = super.getValue<T>(key, overrides);
		return { ...super.inspect<T>(key, overrides), value: this.getValue<T>(key), userValue, userLocalValue: userValue, workspaceValue: this.workspaceValues.get(key) as T | undefined };
	}
}

// The private keys under which the Chat view's list stores its grouping, which these tests write as its windows would
const CHAT_KEYS = { grouping: 'chatViewSessionsList.grouping', nonInboxGrouping: 'chatViewSessionsList.nonInboxGrouping', inboxLeft: { key: 'chatViewSessionsList.inboxLeft' } };

suite('ChatViewSessionsGate', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	// The Chat view and its container are registered by the chat contributions: unless they are loaded, stand-ins
	let standIn: { readonly container?: ViewContainer; readonly view?: IViewDescriptor } = {};
	setup(() => {
		const viewContainersRegistry = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry);
		const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);
		const container = viewContainersRegistry.get(ChatViewContainerId) ? undefined : viewContainersRegistry.registerViewContainer({ id: ChatViewContainerId, title: { value: 'Chat', original: 'Chat' }, ctorDescriptor: new SyncDescriptor(ViewPaneContainer) }, ViewContainerLocation.AuxiliaryBar);
		let view: IViewDescriptor | undefined;
		if (!viewsRegistry.getView(ChatViewId)) {
			view = { id: ChatViewId, name: { value: 'Chat', original: 'Chat' }, ctorDescriptor: new SyncDescriptor(ChatViewPaneStandIn) };
			viewsRegistry.registerViews([view], viewContainersRegistry.get(ChatViewContainerId)!);
		}
		standIn = { container, view };
	});
	teardown(() => {
		const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);
		if (standIn.view) {
			viewsRegistry.deregisterViews([standIn.view], viewsRegistry.getViewContainer(ChatViewId)!);
		}
		if (standIn.container) {
			Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).deregisterViewContainer(standIn.container);
		}
		standIn = {};
	});

	/** The sessions lists given to the Chat view. */
	let providers: number;
	/** The registered tools that read and organize the list. */
	let tools: readonly string[];
	/** The holds of the sessions providers of the window. */
	let runtimeHolds: number;
	/** Whether the registered contributions to the Chat view ask it to show only its sessions while a host replaces it. */
	let sessionsOnlyAsked: number;
	/** The sessions that the list opened, through the presenter of the window. */
	let opened: string[];
	/** Whether a host, such as the chat part, replaces the Chat view. */
	let replaced: ISettableObservable<boolean>;
	/** Whether the Chat view hosts the chat opened last, such as one that the host that replaces it leaves to it. */
	let chatViewHosts: ISettableObservable<boolean>;
	let contextKeyService: MockContextKeyService;
	let viewVisibility: Emitter<{ id: string; visible: boolean }>;

	let configurationService: WorkspaceConfigurationService;
	/** The profile of the window of the gate created last, which {@link switchProfile} switches. */
	let currentProfile: { id: string };
	let profileChange: Emitter<DidChangeUserDataProfileEvent>;

	function createGate(enabled: boolean, remoteAuthority?: string, configuration?: Record<string, unknown>, stub?: (instantiationService: TestInstantiationService) => void): ChatViewSessionsGate {
		providers = 0;
		tools = [];
		runtimeHolds = 0;
		sessionsOnlyAsked = 0;
		opened = [];
		replaced = observableValue('replaced', false);
		chatViewHosts = observableValue('chatViewHosts', true);
		const instantiationService = disposables.add(new TestInstantiationService());
		configurationService = new WorkspaceConfigurationService({ [ChatConfiguration.ChatViewSessionsListEnabled]: enabled, ...configuration });
		instantiationService.stub(IConfigurationService, configurationService);
		viewVisibility = disposables.add(new Emitter<{ id: string; visible: boolean }>());
		instantiationService.stub(IViewsService, upcastPartial<IViewsService>({ onDidChangeViewVisibility: viewVisibility.event, isViewVisible: () => false }));
		instantiationService.stub(IWorkbenchEnvironmentService, upcastPartial<IWorkbenchEnvironmentService>({ remoteAuthority }));
		instantiationService.stub(ISessionsViewLocator, upcastPartial<ISessionsViewLocator>({ onDidChange: Event.None, getEmbeddedView: () => undefined }));
		instantiationService.stub(IChatViewSessionsListService, new ChatViewSessionsListService(configurationService, upcastPartial<IWorkbenchEnvironmentService>({ remoteAuthority, isSessionsWindow: false }), new NullAgentsModeService()));
		contextKeyService = new MockContextKeyService();
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(IChatViewHostService, upcastPartial<IChatViewHostService>({
			replaced,
			chatViewHosts,
			shownSession: constObservable(undefined),
			sessionsOnly: derived(reader => replaced.read(reader) && !chatViewHosts.read(reader)),
			register: contribution => {
				const list = contribution.sessionsList ? 1 : 0;
				const sessionsOnly = contribution.sessionsOnly ? 1 : 0;
				providers += list;
				sessionsOnlyAsked += sessionsOnly;
				return toDisposable(() => { providers -= list; sessionsOnlyAsked -= sessionsOnly; });
			},
		}));
		instantiationService.stub(ILanguageModelToolsService, upcastPartial<ILanguageModelToolsService>({
			registerTool: tool => {
				tools = [...tools, tool.toolReferenceName!];
				return toDisposable(() => { tools = tools.filter(name => name !== tool.toolReferenceName); });
			},
		}));
		// Held by other features only, such as opening the Chat view's chats in the chat part
		instantiationService.stub(ILocalChatAvailabilityService, disposables.add(new LocalChatAvailabilityService()));
		instantiationService.stub(IEditorWindowSessionsRuntime, upcastPartial<IEditorWindowSessionsRuntime>({ enable: () => { runtimeHolds++; return toDisposable(() => runtimeHolds--); } }));
		instantiationService.stub(IEditorWindowSessionsPresenterService, upcastPartial<IEditorWindowSessionsPresenterService>({ presenter: constObservable(upcastPartial<IEditorWindowSessionsPresenter>({ openChat: async session => { opened.push(session.sessionId); } })) }));
		instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({ onDidChangeWorkspaceFolders: Event.None, onDidChangeWorkbenchScope: Event.None, getWorkbenchScope: () => URI.file('/workspace'), getWorkspace: () => upcastPartial<ReturnType<IWorkspaceContextService['getWorkspace']>>({ folders: [] }) }));
		instantiationService.stub(ISessionHost, upcastPartial<ISessionHost>({}));
		instantiationService.stub(IEditorWindowShownChatService, new EditorWindowShownChatService());
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({}));
		instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri }));
		instantiationService.stub(IWorkbenchLayoutService, upcastPartial<IWorkbenchLayoutService>({ onDidChangePartVisibility: Event.None, isVisible: () => false }));
		instantiationService.stub(ILifecycleService, upcastPartial<ILifecycleService>({ when: () => Promise.resolve() }));
		instantiationService.stub(IStorageService, disposables.add(new TestStorageService()));
		currentProfile = { id: 'default' };
		const profile = currentProfile;
		profileChange = disposables.add(new Emitter<DidChangeUserDataProfileEvent>());
		instantiationService.stub(IUserDataProfileService, upcastPartial<IUserDataProfileService>({ get currentProfile() { return upcastPartial<IUserDataProfile>(profile); }, onDidChangeCurrentProfile: profileChange.event }));
		stub?.(instantiationService);
		return disposables.add(instantiationService.createInstance(ChatViewSessionsGate));
	}

	/** Changes `key` to `value` in the configuration service of the gate created last, as a user would. */
	function change(key: string, value: boolean): void {
		configurationService.setUserConfiguration(key, value);
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (affected: string) => affected === key, affectedKeys: new Set([key]), source: ConfigurationTarget.USER }));
	}

	/**
	 * Switches the window of the gate created last to profile `id`, whose user setting of the list is `enabled`. As the
	 * configuration service does, the new profile's settings load as a workspace change, only where they change the value.
	 */
	function switchProfile(id: string, enabled: boolean): void {
		const previous = upcastPartial<IUserDataProfile>({ id: currentProfile.id });
		currentProfile.id = id;
		profileChange.fire({ previous, profile: upcastPartial<IUserDataProfile>({ id }), join: () => { } });
		const key = ChatConfiguration.ChatViewSessionsListEnabled;
		if (configurationService.inspect<boolean>(key).userValue !== enabled) {
			configurationService.setUserConfiguration(key, enabled);
			configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (affected: string) => affected === key, affectedKeys: new Set([key]), source: ConfigurationTarget.WORKSPACE }));
		}
	}

	/** Overrides `key` with `value` in the workspace of the gate created last, leaving the user's value as it is. */
	function changeInWorkspace(key: string, value: boolean): void {
		configurationService.workspaceValues.set(key, value);
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (affected: string) => affected === key, affectedKeys: new Set([key]), source: ConfigurationTarget.WORKSPACE }));
	}

	/** The views of the Chat view container, which it keeps, the view containers of its own, which it registers none of, and whether local chats are on by default, which it leaves as they are. */
	function registered() {
		const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);
		const chatViewContainer = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).get(ChatViewContainerId)!;
		return {
			chatContainerViews: viewsRegistry.getViews(chatViewContainer).map(view => view.id),
			agentsContainers: Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).all.filter(container => container.id === 'workbench.view.agents').length,
			localChatDefault: Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfigurationDefaultsOverrides().get(ChatConfiguration.EditorLocalAgentEnabled)?.value,
		};
	}

	test('reads only its settings and registers nothing but the accessibility help of the list while the setting is off', () => {
		const reads: string[] = [];
		const configurationService = new class extends TestConfigurationService {
			override getValue<T>(arg1?: string | IConfigurationOverrides, arg2?: IConfigurationOverrides): T | undefined {
				reads.push(String(arg1));
				return super.getValue<T>(arg1, arg2);
			}
		}({ [ChatConfiguration.ChatViewSessionsListEnabled]: false });
		const before = registered();
		const environmentService = upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: false });
		// With the setting off, the gate creates nothing but the accessibility help of the list and the stored grouping it leaves
		// Inbox through: any other use of the instantiation service fails
		const created: string[] = [];
		const instantiationService = upcastPartial<IInstantiationService>({
			createInstance: ((ctor: { name: string }) => {
				created.push(ctor.name);
				if (ctor === ChatViewSessionsGroupingState) {
					return new ChatViewSessionsGroupingState(disposables.add(new TestStorageService()), configurationService);
				}
				if (ctor !== ChatViewSessionsListAccessibilityHelp) {
					throw new Error(`created ${ctor.name}`);
				}
				return new ChatViewSessionsListAccessibilityHelp(upcastPartial<IViewsService>({}), upcastPartial<ISessionsViewLocator>({}), new TestConfigurationService());
			}) as IInstantiationService['createInstance'],
		});
		disposables.add(new ChatViewSessionsGate(configurationService, instantiationService, environmentService, new ChatViewSessionsListService(configurationService, environmentService, new NullAgentsModeService()), upcastPartial<IUserDataProfileService>({ currentProfile: upcastPartial<IUserDataProfile>({ id: 'default' }), onDidChangeCurrentProfile: Event.None })));

		assert.deepStrictEqual({ ...registered(), reads: [...new Set(reads)], created }, { ...before, reads: [ChatConfiguration.ChatViewSessionsListEnabled], created: ['ChatViewSessionsListAccessibilityHelp', 'ChatViewSessionsGroupingState'] });
	});

	test('gives the Chat view its sessions list, showing only the sessions while a host replaces it, holding the sessions providers, and the actions of the list only once it shows, while the setting is on', () => {
		const before = registered();
		const listActionsBefore = sessionItemMenuItems();
		const gate = createGate(true);
		const whileOn = { ...registered(), providers, sessionsOnlyAsked, runtimeHolds, listActionsBeforeShown: sessionItemMenuItems() - listActionsBefore };
		gate.dispose();

		assert.deepStrictEqual({ whileOn, afterDispose: { ...registered(), providers, sessionsOnlyAsked, runtimeHolds } }, {
			whileOn: { ...before, providers: 1, sessionsOnlyAsked: 1, runtimeHolds: 1, listActionsBeforeShown: 0 },
			afterDispose: { ...before, providers: 0, sessionsOnlyAsked: 0, runtimeHolds: 0 },
		});
	});

	test('leaves new local chats to the local chat setting while the setting is on', () => {
		let instantiationService!: TestInstantiationService;
		createGate(true, undefined, { [ChatConfiguration.DefaultToCopilotHarness]: false }, service => {
			instantiationService = service;
			const chatSessionsService = new MockChatSessionsService();
			chatSessionsService.setContributions([{ type: SessionType.AgentHostClaude, name: 'claude', displayName: 'Claude', description: 'Claude' }]);
			service.stub(IChatSessionsService, chatSessionsService);
			service.stub(IStorageService, disposables.add(new TestStorageService()));
			service.stub(IWorkspaceContextService, new TestContextService());
			service.stub(IAgentHostEnablementService, upcastPartial<IAgentHostEnablementService>({ enabled: constObservable(true), managedSandboxEnforced: constObservable(false) }));
			service.stub(IManagedSettingsService, new NullManagedSettingsService());
		});
		const newChatType = () => instantiationService.invokeFunction(accessor => getDefaultNewChatSessionTypeAndReason(accessor).sessionType);

		const localOn = newChatType();
		change(ChatConfiguration.EditorLocalAgentEnabled, false);
		const localOff = newChatType();

		assert.deepStrictEqual({ localOn, localOff }, { localOn: localChatSessionType, localOff: SessionType.AgentHostClaude });
	});

	test('registers the accessibility help of the list and of its Undo notice as the window starts, also with the setting off, so that the help that the window installs then opens in the list once the setting turns on', () => {
		const helps = () => AccessibleViewRegistry.getImplementations().map(help => help.name).filter(name => name === 'chatViewSessionsList' || name === 'sessions-list-notification').sort();
		// The Agents window's list, which other tests load, may hold the Undo notice's help for good
		const before = helps();
		const gate = createGate(false);
		// What the window's accessibility help installs, once, after the window starts
		const installed = [...AccessibleViewRegistry.getImplementations()];
		change(ChatConfiguration.ChatViewSessionsListEnabled, true);
		const inList = { getValue: <T>(key: string) => ({ [FocusedViewContext.key]: ChatViewId, [InSessionsViewContext.key]: true } as Record<string, unknown>)[key] as T };
		const opens = installed.filter(help => help.type === AccessibleViewType.Help && help.when?.evaluate(inList)).sort((a, b) => b.priority - a.priority)[0]?.name;
		const registeredHelps = helps();
		gate.dispose();

		assert.deepStrictEqual({ registeredHelps, opens, afterDispose: helps() }, { registeredHelps: ['chatViewSessionsList', 'sessions-list-notification'], opens: 'chatViewSessionsList', afterDispose: before });
	});

	test('the list tells screen readers how to open its accessibility help while the Chat view\'s verbosity setting is on, following the setting and the keybindings', () => {
		const configuration = new TestConfigurationService({ [AccessibilityVerbositySettingId.Chat]: true });
		const keybindingsChanged = disposables.add(new Emitter<void>());
		let keybinding: string | undefined = 'Alt+F1';
		const keybindingService = upcastPartial<IKeybindingService>({
			lookupKeybinding: () => keybinding ? upcastPartial<ResolvedKeybinding>({ getAriaLabel: () => keybinding! }) : undefined,
			onDidUpdateKeybindings: keybindingsChanged.event,
		});
		const descriptions: (string | undefined)[] = [];
		const hint = new ChatViewSessionsListHelpHint({ setAriaDescription: description => descriptions.push(description) }, configuration, keybindingService);
		const setVerbosity = (value: boolean) => {
			configuration.setUserConfiguration(AccessibilityVerbositySettingId.Chat, value);
			configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (key: string) => key === AccessibilityVerbositySettingId.Chat }));
		};
		setVerbosity(false);
		setVerbosity(true);
		keybinding = 'Ctrl+K Ctrl+H';
		keybindingsChanged.fire();
		keybinding = undefined;
		keybindingsChanged.fire();
		hint.dispose();
		keybinding = 'Alt+F1';
		keybindingsChanged.fire();

		assert.deepStrictEqual(descriptions, [
			'Press Alt+F1 for accessibility help.',
			undefined,
			'Press Alt+F1 for accessibility help.',
			'Press Ctrl+K Ctrl+H for accessibility help.',
			undefined,
		]);
	});

	test('the accessibility help of the list helps in the sessions list of the Chat view, not on its Undo notice, elsewhere in the Chat view, nor in the Agents window, and returns focus to the list as it closes, and tells about Inbox Mode while it is enabled', async () => {
		const focused: string[] = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IViewsService, upcastPartial<IViewsService>({ getViewWithId: () => null }));
		instantiationService.stub(ISessionsViewLocator, upcastPartial<ISessionsViewLocator>({ onDidChange: Event.None, getEmbeddedView: () => upcastPartial<SessionsView>({ focus: () => { focused.push('list'); } }) }));
		const configurationService = new TestConfigurationService();
		instantiationService.stub(IConfigurationService, configurationService);
		const help = instantiationService.createInstance(ChatViewSessionsListAccessibilityHelp);
		const provider = disposables.add(help.getProvider(upcastPartial<ServicesAccessor>({})));
		provider.onClose();
		const inboxHelp = () => help.getProvider(upcastPartial<ServicesAccessor>({}));
		const withoutInbox = disposables.add(inboxHelp()).provideContent().includes('Toggle Inbox');
		await configurationService.setUserConfiguration(SESSIONS_LIST_INBOX_ENABLED_SETTING, true);
		const withInboxContent = disposables.add(inboxHelp()).provideContent();
		const withInbox = withInboxContent.includes('Toggle Inbox');
		// Tab reaches the title's toolbar, whose actions the arrow keys move between
		const toolbarKeys = withInboxContent.includes('Press Tab to move into the title\'s toolbar, then the Left Arrow and Right Arrow keys to reach Toggle Inbox, or More Actions');

		const shows = (view: string, inList: boolean, sessionsWindow = false, noticeFocused = false) => help.when?.evaluate({
			getValue: <T>(key: string) => ({ [FocusedViewContext.key]: view, [InSessionsViewContext.key]: inList, [IsSessionsWindowContext.key]: sessionsWindow, [SessionsListNotificationFocused.key]: noticeFocused } as Record<string, unknown>)[key] as T,
		});
		assert.deepStrictEqual({
			inList: shows(ChatViewId, true),
			inChat: shows(ChatViewId, false),
			onUndoNotice: shows(ChatViewId, true, false, true),
			inAgentsWindow: shows(ChatViewId, true, true),
			inAgentsView: shows(SessionsViewId, false),
			verbosity: provider.verbositySettingKey,
			focused,
			inboxHelp: { withoutInbox, withInbox, toolbarKeys },
		}, {
			inList: true,
			inChat: false,
			onUndoNotice: false,
			inAgentsWindow: false,
			inAgentsView: false,
			verbosity: AccessibilityVerbositySettingId.Chat,
			focused: ['list'],
			inboxHelp: { withoutInbox: false, withInbox: true, toolbarKeys: true },
		});
	});

	test('follows the setting live: turning it on registers the sessions list, and turning it off registers none of it again, without a reload', () => {
		const before = registered();
		createGate(false);
		const toggle = (enabled: boolean) => {
			change(ChatConfiguration.ChatViewSessionsListEnabled, enabled);
			return { ...registered(), providers, tools, runtimeHolds, sessionsOnlyKey: contextKeyService.getContextKeyValue('chatViewSessionsOnly') };
		};
		const off = { ...registered(), providers, tools, runtimeHolds, sessionsOnlyKey: contextKeyService.getContextKeyValue('chatViewSessionsOnly') };
		const on = toggle(true);
		const offAgain = toggle(false);
		const onAgain = toggle(true);

		const offState = { ...before, providers: 0, tools: [], runtimeHolds: 0 };
		const onState = { ...before, providers: 1, tools: ['readSessionsList', 'organizeSessionsList'], runtimeHolds: 1, sessionsOnlyKey: false };
		// The context key, never set before it first turns on, is reset to its default as it turns off
		assert.deepStrictEqual({ off, on, offAgain, onAgain }, { off: { ...offState, sessionsOnlyKey: undefined }, on: onState, offAgain: { ...offState, sessionsOnlyKey: false }, onAgain: onState });
	});

	test('a Chat view list left in Inbox is remembered to have left it, keeping the stored Inbox for workspaces that keep the list on, once the list turns off, and the Agents window keeps its Inbox', () => {
		const storageService = disposables.add(new TestStorageService());
		const keys = CHAT_KEYS;
		const stored = () => ({ chat: storageService.get(keys.grouping, StorageScope.PROFILE), left: storageService.getBoolean(keys.inboxLeft.key, StorageScope.PROFILE, false), agents: storageService.get('sessionsViewPane.grouping', StorageScope.PROFILE) });
		storageService.store(keys.grouping, SessionsGrouping.Inbox, StorageScope.PROFILE, StorageTarget.MACHINE);
		storageService.store(keys.nonInboxGrouping, SessionsGrouping.Environment, StorageScope.PROFILE, StorageTarget.MACHINE);
		storageService.store('sessionsViewPane.grouping', SessionsGrouping.Inbox, StorageScope.PROFILE, StorageTarget.USER);
		createGate(true, undefined, undefined, service => service.stub(IStorageService, storageService));
		const on = stored();
		change(ChatConfiguration.ChatViewSessionsListEnabled, false);
		const off = stored();
		// With no list there to leave it, the list opening again reads the grouping Inbox returns to
		const reopened = new ChatViewSessionsGroupingState(storageService, configurationService).readGrouping([SessionsGrouping.Date, SessionsGrouping.Environment, SessionsGrouping.Inbox], SessionsGrouping.Date).grouping;

		assert.deepStrictEqual({ on, off, reopened }, { on: { chat: SessionsGrouping.Inbox, left: false, agents: SessionsGrouping.Inbox }, off: { chat: SessionsGrouping.Inbox, left: true, agents: SessionsGrouping.Inbox }, reopened: SessionsGrouping.Environment });
	});

	test('windows of one profile keep the Chat view\'s stored Inbox when one starts with the list off or its workspace turns the list off', () => {
		const storageService = disposables.add(new TestStorageService());
		const keys = CHAT_KEYS;
		// The stored grouping stays Inbox: the flag tells that the windows not keeping the list on left it
		const stored = () => storageService.getBoolean(keys.inboxLeft.key, StorageScope.PROFILE, false) ? 'left' : storageService.get(keys.grouping, StorageScope.PROFILE);
		storageService.store(keys.grouping, SessionsGrouping.Inbox, StorageScope.PROFILE, StorageTarget.MACHINE);
		storageService.store(keys.nonInboxGrouping, SessionsGrouping.Environment, StorageScope.PROFILE, StorageTarget.MACHINE);
		const shareStorage = (service: TestInstantiationService) => service.stub(IStorageService, storageService);
		// A window whose workspace has the list on, then another one that starts with it off
		createGate(true, undefined, undefined, shareStorage);
		createGate(false, undefined, undefined, shareStorage);
		const otherWindowStartsOff = stored();
		// A window with the list on whose workspace turns it off
		createGate(true, undefined, undefined, shareStorage);
		changeInWorkspace(ChatConfiguration.ChatViewSessionsListEnabled, false);
		const workspaceTurnsOff = stored();
		// Without the workspace override, the user turns it off for the profile
		configurationService.workspaceValues.clear();
		change(ChatConfiguration.ChatViewSessionsListEnabled, true);
		change(ChatConfiguration.ChatViewSessionsListEnabled, false);
		const userTurnsOff = stored();

		assert.deepStrictEqual({ otherWindowStartsOff, workspaceTurnsOff, userTurnsOff }, { otherWindowStartsOff: SessionsGrouping.Inbox, workspaceTurnsOff: SessionsGrouping.Inbox, userTurnsOff: 'left' });
	});

	test('windows of one profile whose workspaces alone turn the list on keep the Chat view\'s stored Inbox when one workspace turns it off, and when the user setting turns off where a workspace keeps the list on', () => {
		const storageService = disposables.add(new TestStorageService());
		const keys = CHAT_KEYS;
		// The stored grouping stays Inbox: the flag tells that the windows not keeping the list on left it
		const stored = () => storageService.getBoolean(keys.inboxLeft.key, StorageScope.PROFILE, false) ? 'left' : storageService.get(keys.grouping, StorageScope.PROFILE);
		const shareStorage = (service: TestInstantiationService) => service.stub(IStorageService, storageService);
		// Workspace B turns the list on with the user setting off, and chooses Inbox
		createGate(false, undefined, undefined, shareStorage);
		changeInWorkspace(ChatConfiguration.ChatViewSessionsListEnabled, true);
		storageService.store(keys.grouping, SessionsGrouping.Inbox, StorageScope.PROFILE, StorageTarget.MACHINE);
		storageService.store(keys.nonInboxGrouping, SessionsGrouping.Environment, StorageScope.PROFILE, StorageTarget.MACHINE);
		// Workspace A turns the list on, then off again, with the user setting still off
		createGate(false, undefined, undefined, shareStorage);
		changeInWorkspace(ChatConfiguration.ChatViewSessionsListEnabled, true);
		changeInWorkspace(ChatConfiguration.ChatViewSessionsListEnabled, false);
		const workspaceTurnsOff = stored();
		// The user setting turns on, then off, while workspace A keeps the list on
		changeInWorkspace(ChatConfiguration.ChatViewSessionsListEnabled, true);
		change(ChatConfiguration.ChatViewSessionsListEnabled, true);
		change(ChatConfiguration.ChatViewSessionsListEnabled, false);
		const userTurnsOffWhileWorkspaceKeepsIt = stored();
		// Without the workspace override, the user turns it off for the profile
		configurationService.workspaceValues.clear();
		change(ChatConfiguration.ChatViewSessionsListEnabled, true);
		change(ChatConfiguration.ChatViewSessionsListEnabled, false);
		const userTurnsOff = stored();

		assert.deepStrictEqual({ workspaceTurnsOff, userTurnsOffWhileWorkspaceKeepsIt, userTurnsOff }, { workspaceTurnsOff: SessionsGrouping.Inbox, userTurnsOffWhileWorkspaceKeepsIt: SessionsGrouping.Inbox, userTurnsOff: 'left' });
	});

	test('switching to a profile whose user setting has the list off, or whose settings match, keeps that profile\'s stored Inbox, and the user turning it off there leaves it', () => {
		const storageService = disposables.add(new TestStorageService());
		const keys = CHAT_KEYS;
		// The stored grouping stays Inbox: the flag tells that the windows not keeping the list on left it
		const stored = () => storageService.getBoolean(keys.inboxLeft.key, StorageScope.PROFILE, false) ? 'left' : storageService.get(keys.grouping, StorageScope.PROFILE);
		storageService.store(keys.grouping, SessionsGrouping.Inbox, StorageScope.PROFILE, StorageTarget.MACHINE);
		storageService.store(keys.nonInboxGrouping, SessionsGrouping.Environment, StorageScope.PROFILE, StorageTarget.MACHINE);
		// Profile A has the user setting on
		createGate(true, undefined, undefined, service => service.stub(IStorageService, storageService));
		// Switching to profile B, whose user setting is off, loads its settings as a change
		switchProfile('b', false);
		const switched = stored();
		// In profile B, the user turns the setting on, then off
		change(ChatConfiguration.ChatViewSessionsListEnabled, true);
		change(ChatConfiguration.ChatViewSessionsListEnabled, false);
		const userTurnsOff = stored();
		// Profile B chooses Inbox again, which forgets that it left it, the user setting is on, and switching to profile C, whose setting is on too, changes no setting
		storageService.store(keys.grouping, SessionsGrouping.Inbox, StorageScope.PROFILE, StorageTarget.MACHINE);
		storageService.remove(keys.inboxLeft.key, StorageScope.PROFILE);
		change(ChatConfiguration.ChatViewSessionsListEnabled, true);
		switchProfile('c', true);
		const switchedAlike = stored();
		// In profile C, the user turns the setting off
		change(ChatConfiguration.ChatViewSessionsListEnabled, false);
		const userTurnsOffAlike = stored();

		assert.deepStrictEqual({ switched, userTurnsOff, switchedAlike, userTurnsOffAlike }, { switched: SessionsGrouping.Inbox, userTurnsOff: 'left', switchedAlike: SessionsGrouping.Inbox, userTurnsOffAlike: 'left' });
	});

	test('the Chat view shows only its sessions while a host, such as the chat part, replaces it, but a chat that the host leaves to it', () => {
		createGate(true);
		const sessionsOnly = () => contextKeyService.getContextKeyValue('chatViewSessionsOnly');
		const steps = [sessionsOnly()];
		// The host registers, and hosts the chats
		transaction(tx => { replaced.set(true, tx); chatViewHosts.set(false, tx); });
		steps.push(sessionsOnly());
		// It leaves a chat that it cannot show, such as a local chat, to the Chat view, which shows it
		chatViewHosts.set(true, undefined);
		steps.push(sessionsOnly());
		chatViewHosts.set(false, undefined);
		steps.push(sessionsOnly());
		transaction(tx => { replaced.set(false, tx); chatViewHosts.set(true, tx); });
		steps.push(sessionsOnly());

		assert.deepStrictEqual(steps, [false, true, false, true, false]);
	});

	test('registers the actions of the list once the Chat view first shows', () => {
		const before = sessionItemMenuItems();
		const gate = createGate(true);

		viewVisibility.fire({ id: ChatViewId, visible: true });
		const afterShown = sessionItemMenuItems() > before;
		gate.dispose();

		assert.deepStrictEqual({ afterShown, afterDispose: sessionItemMenuItems() - before }, { afterShown: true, afterDispose: 0 });
	});

	test('surfaces every local agent host agent in a local editor window with the setting on, as the Agents window does, but not in a remote one, and does not read the Agents view\'s setting', () => {
		const surfaces = (enabled: boolean, remoteAuthority?: string, isSessionsWindow = false) => {
			const service = new ChatViewSessionsListService(new TestConfigurationService({ [ChatConfiguration.ChatViewSessionsListEnabled]: enabled, 'chat.sessionsView.enabled': true }), upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow, remoteAuthority }), new NullAgentsModeService());
			return `${service.enabled.get()}/${service.surfacesAllLocalAgentHostAgents.get()}`;
		};

		assert.deepStrictEqual({
			local: surfaces(true),
			remote: surfaces(true, 'ssh-remote+host'),
			off: surfaces(false),
			agentsWindow: surfaces(false, undefined, true),
		}, { local: 'true/true', remote: 'true/false', off: 'false/false', agentsWindow: 'false/true' });
	});

	test('shows the Sessions list in Agents mode with the setting off, and follows the mode', () => {
		const onDidChange = disposables.add(new Emitter<boolean>());
		const agentsMode = { isActive: false, onDidChange: onDidChange.event };
		const service = new ChatViewSessionsListService(new TestConfigurationService({ [ChatConfiguration.ChatViewSessionsListEnabled]: false }), upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: false }), upcastPartial<IAgentsModeService>(agentsMode));
		const values: boolean[] = [];
		disposables.add(autorun(reader => { values.push(service.enabled.read(reader)); }));

		agentsMode.isActive = true;
		onDidChange.fire(true);
		agentsMode.isActive = false;
		onDidChange.fire(false);

		assert.deepStrictEqual(values, [false, true, false]);
	});

	test('lists every session from the providers wherever the Sessions list replaces the Chat view\'s list, but not in a remote window, whose Chat view keeps its own', () => {
		const listsAll = (enabled: boolean, remoteAuthority?: string) => new ChatViewSessionsListService(new TestConfigurationService({ [ChatConfiguration.ChatViewSessionsListEnabled]: enabled }), upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: false, remoteAuthority }), new NullAgentsModeService()).listsAllSessions.get();

		assert.deepStrictEqual({
			local: listsAll(true),
			remote: listsAll(true, 'ssh-remote+host'),
			listOff: listsAll(false),
		}, { local: true, remote: false, listOff: false });
	});

	test('leaves the Chat view as it is in a remote window, with new local chats offered', () => {
		const before = registered();
		createGate(true, 'ssh-remote+host');

		assert.deepStrictEqual({ providers, runtimeHolds, localChatDefault: registered().localChatDefault }, { providers: 0, runtimeHolds: 0, localChatDefault: before.localChatDefault });
	});

	test('the chat that the Chat view shows is the chat of the window, marked read while it shows, unless a host such as the chat part replaces the Chat view', () => {
		const marked: string[] = [];
		const createSession = (id: string) => {
			const chat = upcastPartial<IChat>({ resource: URI.parse(`agent-host-copilot:/${id}`), isRead: observableValue(`${id}.isRead`, false), updatedAt: constObservable(new Date(1)) });
			return upcastPartial<ISession>({ sessionId: id, mainChat: constObservable(chat), loading: constObservable(false), status: constObservable(SessionStatus.Completed) });
		};
		const inView = createSession('inView');
		const inChatPart = createSession('inChatPart');
		// A peer chat, whose session outside the list's scope is known only later
		const peer = createSession('peer');
		let peerKnown = false;
		const sessionChanged = disposables.add(new Emitter<readonly ISessionChange[]>());
		const shownSession = observableValue<IChatViewHostShownSession | undefined>('shownSession', undefined);
		let mainHost: EditorWindowMainSessionHost | undefined;
		const shownChatService = new EditorWindowShownChatService();
		createGate(true, undefined, undefined, instantiationService => {
			instantiationService.stub(IViewsService, upcastPartial<IViewsService>({ onDidChangeViewVisibility: viewVisibility.event, isViewVisible: id => id === ChatViewId }));
			instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri }));
			instantiationService.stub(IChatViewHostService, upcastPartial<IChatViewHostService>({ shownSession, replaced, chatViewHosts, sessionsOnly: derived(reader => replaced.read(reader) && !chatViewHosts.read(reader)), register: () => Disposable.None }));
			instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({
				onDidChangeSessions: Event.None,
				onDidChangeSession: sessionChanged.event,
				getSessionForChatResource: resource => [inView, inChatPart, ...(peerKnown ? [peer] : [])].map(session => ({ session, chat: session.mainChat.get() })).find(shown => extUri.isEqual(shown.chat.resource, resource)),
				markRead: async session => { marked.push(session.sessionId); (session.mainChat.get().isRead as ISettableObservable<boolean>).set(true, undefined); return true; },
			}));
			instantiationService.stub(IEditorWindowShownChatService, shownChatService);
			const host = mainHost = instantiationService.createInstance(EditorWindowMainSessionHost);
			instantiationService.stub(ISessionHost, host);
		});
		// The chat part, as its service is created, such as for the folders of the composer, binds its active tab's chat
		disposables.add(shownChatService.bind(constObservable({ session: inChatPart, chat: inChatPart.mainChat.get() })));
		const steps: Record<string, string | undefined> = {};
		shownSession.set({ resource: inView.mainChat.get().resource, reason: 'open' }, undefined);
		steps.inView = mainHost!.session.get()?.sessionId;
		// The chat part replaces the Chat view, and then no longer
		transaction(tx => { replaced.set(true, tx); chatViewHosts.set(false, tx); });
		steps.inChatPart = mainHost!.session.get()?.sessionId;
		transaction(tx => { replaced.set(false, tx); chatViewHosts.set(true, tx); });
		steps.backInView = mainHost!.session.get()?.sessionId;
		shownSession.set({ resource: peer.mainChat.get().resource, reason: 'open' }, undefined);
		steps.peerUnknown = mainHost!.session.get()?.sessionId;
		peerKnown = true;
		sessionChanged.fire([{ session: peer, kind: 'added' }]);
		steps.peerKnown = mainHost!.session.get()?.sessionId;

		assert.deepStrictEqual({ steps, marked }, { steps: { inView: 'inView', inChatPart: 'inChatPart', backInView: 'inView', peerUnknown: undefined, peerKnown: 'peer' }, marked: ['inView', 'peer'] });
	});

	test('Refresh and Find of the Chat view act on the shared sessions list that the Chat view shows in place of its own', async () => {
		const commands: string[] = [];
		const accessor = upcastPartial<ServicesAccessor>({
			get: (<T>(id: unknown) => (id === IViewsService
				// A Chat view with a provided list has no sessions control of its own
				? upcastPartial<IViewsService>({ getActiveViewWithId: (<V>() => upcastPartial<ChatViewPane>({ agentSessionsControl: undefined }) as V) as IViewsService['getActiveViewWithId'] })
				: upcastPartial<ICommandService>({ executeCommand: (async (command: string) => { commands.push(command); return undefined; }) as ICommandService['executeCommand'] })) as T) as ServicesAccessor['get'],
		});
		await new RefreshAgentSessionsViewerAction().run(accessor);
		await new FindAgentSessionInViewerAction().run(accessor);

		assert.deepStrictEqual(commands, ['sessionsViewPane.refresh', 'sessionsViewPane.find']);
	});

	test('offers no action of the sessions that opens the Agents window', () => {
		createGate(true);
		viewVisibility.fire({ id: ChatViewId, visible: true });

		const menus = [Menus.SidebarSessionsHeader, Menus.SessionsViewFilter, Menus.SessionItemToolbar, SessionItemContextMenuId, Menus.SessionChatItemContext, Menus.SessionChatItemToolbar, Menus.SessionSectionContext, SessionSectionToolbarMenuId, SessionGroupToolbarMenuId, MenuId.ViewTitle, MenuId.AgentSessionsToolbar];
		const commands = menus.flatMap(menu => MenuRegistry.getMenuItems(menu)).filter(isIMenuItem).map(item => item.command.id);
		assert.deepStrictEqual(commands.filter(id => id === OPEN_AGENTS_WINDOW_COMMAND_ID || id === OPEN_WORKSPACE_IN_AGENTS_WINDOW_COMMAND_ID), []);
	});

	test('a session of the list opens where the window presents sessions: its main and peer chats, also to the side, in the Chat view, or in the chat part while a feature presents them there', async () => {
		const calls: string[] = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IChatViewHostService, upcastPartial<IChatViewHostService>({ openSession: async resource => { calls.push(`chat view ${resource.path}`); return undefined; } }));
		instantiationService.stub(ICommandService, upcastPartial<ICommandService>({}));
		instantiationService.stub(IAgentsViewProvidersService, upcastPartial<IAgentsViewProvidersService>({ registerReleaseParticipant: () => Disposable.None }));
		const presenterService = disposables.add(instantiationService.createInstance(EditorWindowSessionsPresenterService));
		instantiationService.stub(IEditorWindowSessionsPresenterService, presenterService);
		instantiationService.stub(ISessionHost, upcastPartial<ISessionHost>({}));
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({}));
		instantiationService.stub(ISessionsProvidersService, upcastPartial<ISessionsProvidersService>({ getProvider: () => undefined }));
		// The list's sessions service of an editor window, which its rows open sessions and chats with
		const sessionsService = disposables.add(instantiationService.createInstance(EditorWindowSessionsService));
		const main = upcastPartial<IChat>({ resource: URI.parse('agent-host-copilot:/main') });
		const session = upcastPartial<ISession>({ sessionId: 'session', mainChat: constObservable(main) });
		const peer = URI.parse('agent-host-copilot:/peer');
		const openRows = async () => {
			await sessionsService.openChat(session, main.resource);
			await sessionsService.openChat(session, peer);
			await sessionsService.openChatToSide(session, peer);
			await sessionsService.openSessionToSide(session);
			return calls.splice(0);
		};

		const inChatView = await openRows();
		const registration = presenterService.registerPresenter(upcastPartial<IEditorWindowSessionsPresenter>({
			openChat: async (_session, chatResource, options) => { calls.push(`chat part ${chatResource?.path ?? 'main'}${options?.sideBySide ? ' to the side' : ''}`); },
		}));
		const inChatPart = await openRows();
		registration.dispose();

		assert.deepStrictEqual({ inChatView, inChatPart }, {
			inChatView: ['chat view /main', 'chat view /peer', 'chat view /peer', 'chat view /main'],
			inChatPart: ['chat part /main', 'chat part /peer', 'chat part /peer to the side', 'chat part main to the side'],
		});
	});

	/**
	 * The Chat view's instantiation service, as the list provider creates what it shows with it: the Sessions view is `view`, and
	 * the rest gets the services it injects.
	 */
	function createListInstantiationService(view: SessionsView, sessionsManagementService: ISessionsManagementService): IInstantiationService {
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ISessionsManagementService, sessionsManagementService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IKeybindingService, upcastPartial<IKeybindingService>({ lookupKeybinding: () => undefined, onDidUpdateKeybindings: Event.None }));
		return upcastPartial<IInstantiationService>({
			createInstance: ((ctor: new (...args: never[]) => unknown, ...args: never[]) => ctor.prototype instanceof SessionsView ? view : instantiationService.createInstance(ctor, ...args)) as IInstantiationService['createInstance'],
		});
	}

	test('the Chat view keeps its own chat input with the sessions list, for new chats and the chats it shows: the list provides only its control and header', () => {
		const view = upcastPartial<SessionsView>({ element: document.createElement('div'), render: () => { }, setVisible: () => { }, dispose: () => { } });
		const workspaceContextService = upcastPartial<IWorkspaceContextService>({ onDidChangeWorkspaceFolders: Event.None, onDidChangeWorkbenchScope: Event.None, getWorkbenchScope: () => URI.file('/workspace'), getWorkspace: () => upcastPartial<ReturnType<IWorkspaceContextService['getWorkspace']>>({ folders: [] }) });
		const list = new ChatViewSessionsListProvider(workspaceContextService, new MockContextKeyService()).create(document.createElement('div'), createListInstantiationService(view, upcastPartial<ISessionsManagementService>({})), { overrideStyles: {} });
		disposables.add(list.control);

		assert.deepStrictEqual({ keys: Object.keys(list).sort(), hasHeader: list.hasHeader }, { keys: ['control', 'hasHeader'], hasHeader: true });
	});

	test('revealing the chat that the Chat view shows reveals its session, also for a peer chat of the session, whose resource differs from the session\'s', () => {
		const revealed: string[] = [];
		const view = upcastPartial<SessionsView>({ element: document.createElement('div'), render: () => { }, setVisible: () => { }, dispose: () => { }, sessionsControl: upcastPartial<SessionsList>({ reveal: (resource: URI) => { revealed.push(resource.path); return resource.path === '/session'; }, setAriaDescription: () => { } }) });
		const workspaceContextService = upcastPartial<IWorkspaceContextService>({ onDidChangeWorkspaceFolders: Event.None, onDidChangeWorkbenchScope: Event.None, getWorkbenchScope: () => URI.file('/workspace'), getWorkspace: () => upcastPartial<ReturnType<IWorkspaceContextService['getWorkspace']>>({ folders: [] }) });
		const session = upcastPartial<ISession>({ resource: URI.parse('agent-host-copilot:/session') });
		const sessionsManagementService = upcastPartial<ISessionsManagementService>({ getSessionForChatResource: resource => resource.path === '/peer' ? { session, chat: upcastPartial<IChat>({ resource }) } : undefined });
		const list = new ChatViewSessionsListProvider(workspaceContextService, new MockContextKeyService()).create(document.createElement('div'), createListInstantiationService(view, sessionsManagementService), { overrideStyles: {} });
		disposables.add(list.control);

		const results = { peer: list.control.reveal(URI.parse('agent-host-copilot:/peer')), unknown: list.control.reveal(URI.parse('agent-host-copilot:/untitled')) };
		assert.deepStrictEqual({ results, revealed }, { results: { peer: true, unknown: false }, revealed: ['/session', '/untitled'] });
	});
});
