/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { stubChatViewHostServiceDependencies } from '../../../../chat/test/common/chatViewSessionsListServiceTestUtils.js';
import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable, derived, IObservable, observableValue, transaction } from '../../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IActionViewItemService } from '../../../../../../platform/actions/browser/actionViewItemService.js';
import { ContextKeyExpression, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { IProgressService } from '../../../../../../platform/progress/common/progress.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { extUri } from '../../../../../../base/common/resources.js';
import { TestWorkspace, testWorkspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';
import { IViewDescriptor, IViewDescriptorService, ViewContainer } from '../../../../../common/views.js';
import { ACTIVE_GROUP, IEditorService, SIDE_GROUP } from '../../../../../services/editor/common/editorService.js';
import { IPartVisibilityChangeEvent, IWorkbenchLayoutService, Parts } from '../../../../../services/layout/browser/layoutService.js';
import { IEditorGroupsService } from '../../../../../services/editor/common/editorGroupsService.js';
import { ILifecycleService } from '../../../../../services/lifecycle/common/lifecycle.js';
import { IViewsService } from '../../../../../services/views/common/viewsService.js';
import { IChatService } from '../../../../chat/common/chatService/chatService.js';
import { IChatViewContribution, IChatViewHostService } from '../../../../chat/browser/chatViewHost.js';
import { ChatViewHostService } from '../../../../chat/browser/widgetHosts/viewPane/chatViewHostService.js';
import { IAgentsChatPartService } from '../../../browser/agentsView/agentsChatPart.js';
import { IAgentsChatPartFrame } from '../../../browser/agentsView/agentsChatPartFrame.js';
import { IAgentsViewProvidersService } from '../../../browser/agentsView/agentsViewProviders.js';
import { EditorWindowSessionsService } from '../../../browser/agentsView/editorWindowSessionsService.js';
import { storeUserSelectedSessionType } from '../../../../chat/common/chatSessionTypePreference.js';
import { IEditorWindowSessionsPresenter, IEditorWindowSessionsPresenterService } from '../../../browser/editorWindow/editorWindowSessionsPresenter.js';
import { ChatEditorInput } from '../../../../chat/browser/widgetHosts/editor/chatEditorInput.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { ChangesMultiDiffSourceResolver } from '../../../../sessionChanges/browser/changesMultiDiffSourceResolver.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { ChatViewContainerId, ChatViewId, IChatWidget, IChatWidgetService } from '../../../../chat/browser/chat.js';
import { ILocalChatAvailabilityService, LocalChatAvailabilityService } from '../../../../chat/common/localChatAvailability.js';
import { ActiveAuxiliaryContext, RemoteNameContext } from '../../../../../common/contextkeys.js';
import { ChatContextKeys } from '../../../../chat/common/actions/chatContextKeys.js';
import { isUntitledChatSession, LocalChatSessionUri } from '../../../../chat/common/model/chatUri.js';
import { IChatRequestVariableEntry } from '../../../../chat/common/attachments/chatVariableEntries.js';
import { IChat, ISession, ISessionType, SessionStatus } from '../../../../../services/sessions/common/session.js';
import { IEditorWindowShownChat, IEditorWindowShownChatBindOptions, IEditorWindowShownChatService } from '../../../browser/agentsView/editorWindowMainSessionHost.js';
import { ChatConfiguration, ChatViewSessionsOpenChatIn, getDefaultNewChatSessionTypeAndReason, isEditorLocalAgentEnabled } from '../../../../chat/common/constants.js';
import { NewChatAction } from '../../../../chat/browser/actions/chatNewActions.js';
import { IChatSessionsService, localChatSessionType, SessionType } from '../../../../chat/common/chatSessionsService.js';
import { MockChatSessionsService } from '../../../../chat/test/common/mockChatSessionsService.js';
import { AgentHostNewSessionFolderService, IAgentHostNewSessionFolderService } from '../../../../chat/browser/agentSessions/agentHost/agentHostNewSessionFolderService.js';
import { ILanguageModelsService } from '../../../../chat/common/languageModels.js';
import { TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IManagedSettingsService, NullManagedSettingsService } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { EditorWindowChatPartService, IEditorWindowChatPartOptions, IEditorWindowChatPartService } from '../../../browser/agentsView/agentsChatPartContribution.js';
import { isIMenuItem, isISubmenuItem, MenuId, MenuRegistry, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { NullAgentsModeService, IAgentsModeService, IAgentsModeWillChangeEvent } from '../../../../../services/agentsMode/common/agentsMode.js';
import { agentSessionsOrientationSubmenu, HideAgentSessionsSidebar, SetAgentSessionsOrientationSideBySideAction, SetAgentSessionsOrientationStackedAction, ShowAgentSessionsSidebar, ToggleAgentSessionsSidebar } from '../../../../chat/browser/agentSessions/agentSessionsActions.js';
import { AgentsModeActive } from '../../../../chat/browser/agentSessions/agentsModeActions.js';
import { AgentSessionsViewerOrientation } from '../../../../chat/browser/agentSessions/agentSessions.js';
import { ChatViewOpenInChatPartContribution } from '../../../browser/chatView/chatViewOpenInChatPart.contribution.js';
import { IEditorWindowSessionsRuntime, IEditorWindowSessionsRuntimeOptions } from '../../../browser/editorWindow/editorWindowSessionsRuntime.js';


/** A chat widget's input and attachments, as a handover reads and writes them. */
class FakeChatWidget {
	private _input: string;
	private _attachments: IChatRequestVariableEntry[];
	constructor(input = '', attachments: IChatRequestVariableEntry[] = []) {
		this._input = input;
		this._attachments = attachments;
	}
	getInput(): string { return this._input; }
	setInput(input: string): void { this._input = input; }
	readonly attachmentModel = {
		get attachments(): readonly IChatRequestVariableEntry[] { return this._owner._attachments; },
		addContext: (...entries: IChatRequestVariableEntry[]) => { this._attachments.push(...entries); },
		clearAndSetContext: (...entries: IChatRequestVariableEntry[]) => { this._attachments = [...entries]; },
		clear: () => { this._attachments = []; },
		_owner: this,
	};
	get state() { return { input: this._input, attachments: this._attachments.map(entry => entry.id) }; }
}

/** The value of the setting for the chat area being on or off. */
function openChatIn(chatArea: boolean): ChatViewSessionsOpenChatIn {
	return chatArea ? ChatViewSessionsOpenChatIn.ChatArea : ChatViewSessionsOpenChatIn.ChatPanel;
}

suite('ChatViewOpenInChatPartContribution', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(options: { remote?: boolean; sessionsWindow?: boolean; setting?: boolean; orientation?: string; chatEnabled?: boolean; agentEnabled?: boolean; chatViewShows?: URI; lateHost?: boolean; partDeclinesNewChat?: boolean; localChatsShown?: boolean; partComposerInput?: string; viewOpenShows?: URI | null; duringNewChat?: () => void; duringReveal?: () => void; partParks?: boolean; chatOpenIn?: string; chatPartEnabledByOther?: boolean; agentsMode?: boolean; stable?: boolean; partClose?: Promise<void>; prepareEditorOpen?: () => Promise<void> } = {}) {
		const configurationService = new TestConfigurationService({ [ChatConfiguration.ChatViewSessionsOpenChatIn]: options.chatOpenIn ?? openChatIn(options.setting ?? false), [ChatConfiguration.ChatViewSessionsOrientation]: options.orientation ?? 'sideBySide', [ChatConfiguration.AgentEnabled]: options.agentEnabled ?? true });
		const contextKeyService = store.add(new ContextKeyService(configurationService));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(options.chatEnabled ?? true);
		RemoteNameContext.bindTo(contextKeyService).set('');
		const chatPartOptions: IEditorWindowChatPartOptions[] = [];
		const runtimeOptions: IEditorWindowSessionsRuntimeOptions[] = [];
		let runtimeHeld = 0;
		const registered: IChatViewContribution[] = [];

		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(IProductService, upcastPartial<IProductService>({ quality: options.stable ? 'stable' : 'insider' }));
		instantiationService.stub(IWorkbenchEnvironmentService, upcastPartial<IWorkbenchEnvironmentService>({ remoteAuthority: options.remote ? 'remote' : undefined, isSessionsWindow: !!options.sessionsWindow }));
		const handovers: string[] = [];
		instantiationService.stub(IEditorWindowChatPartService, upcastPartial<IEditorWindowChatPartService>({
			enabled: constObservable(!!options.chatPartEnabledByOther),
			enable: (o: IEditorWindowChatPartOptions): IDisposable => { chatPartOptions.push(o); return toDisposable(() => { }); },
			closeChat: async resource => { handovers.push(`part closes ${resource.path}`); await options.partClose; },
			parkComposerInput: () => {
				handovers.push(options.partParks === false ? 'part keeps its composer input' : 'part parks its composer input');
				return options.partParks !== false;
			},
			hasChat: () => !!shown.part.get(),
		}));
		instantiationService.stub(IEditorWindowSessionsRuntime, upcastPartial<IEditorWindowSessionsRuntime>({
			enable: (o: IEditorWindowSessionsRuntimeOptions): IDisposable => { runtimeOptions.push(o); runtimeHeld++; return toDisposable(() => runtimeHeld--); },
		}));
		// The seam owns the rule that the Chat view shows its chat while it hosts one: here, a registration is all that is asked for
		const registrations = observableValue('registrations', 0);
		// While the Chat view hosts a new chat of its own, it shows its composer rather than only its sessions
		const viewHostsNewChat = observableValue('viewHostsNewChat', false);
		const sessionsOnly = derived(reader => registrations.read(reader) > 0 && !viewHostsNewChat.read(reader));
		// The Chat view and, while it is registered, the chat part's host, each with the chat it shows and their chat widgets
		const shown = { view: observableValue<URI | undefined>('view', options.chatViewShows), part: observableValue<URI | undefined>('part', undefined) };
		// Why the Chat view shows its chat: `commit` once the first request of its new chat made it the session it became
		const viewReason = observableValue<'open' | 'commit' | 'restore'>('viewReason', 'open');
		// Each time the Chat view reports its chat again, such as one the user picks again where it shows it already
		const viewReports = observableValue('viewReports', 0);
		const reportView = (reason: 'open' | 'restore') => transaction(tx => {
			viewReason.set(reason, tx);
			viewReports.set(viewReports.get() + 1, tx);
		});
		// The chat part's host registers as chats open in the chat part, or later, where it is late
		const hostReady = observableValue('hostReady', !options.lateHost);
		const replaced = derived(reader => registrations.read(reader) > 0 && hostReady.read(reader) && chatPartOptions.some(o => o.enabled.read(reader)));
		const hostInUse = () => replaced.get() ? 'part' : 'view';
		// What asked the hosts to show something, as the seam counts it
		const requests = observableValue('requests', 0);
		const request = () => requests.set(requests.get() + 1, undefined);
		// The chat part's one new-session composer, which its New Chat reuses, with what was typed in it
		const partComposer = options.partComposerInput !== undefined ? new FakeChatWidget(options.partComposerInput) : undefined;
		const widgets = new Map<string, FakeChatWidget>();
		const widgetOf = (resource: URI | undefined) => (resource && widgets.get(resource.toString())) as IChatWidget | undefined;
		const defaultFolder = URI.file('/default-workspace-folder');
		const composerFolder = URI.file('/other-workspace-folder');
		const foldersAtOpen = new Map<string, URI | undefined>();
		const workspace = testWorkspace(defaultFolder, composerFolder);
		const errors: string[] = [];
		instantiationService.stub(INotificationService, upcastPartial<INotificationService>({
			error: message => { errors.push(String(message)); },
		}));
		instantiationService.stub(ILabelService, upcastPartial<ILabelService>({ getUriLabel: resource => resource.path }));
		instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri }));
		const workspaceContextService = upcastPartial<IWorkspaceContextService>({
			getWorkspace: () => workspace,
			onDidChangeWorkspaceFolders: Event.None,
		});
		instantiationService.stub(IWorkspaceContextService, workspaceContextService);
		const storageService = store.add(new TestStorageService());
		instantiationService.stub(IStorageService, storageService);
		const chatSessionsService = new MockChatSessionsService();
		instantiationService.stub(IChatSessionsService, chatSessionsService);
		instantiationService.stub(IAgentHostEnablementService, upcastPartial<IAgentHostEnablementService>({ enabled: constObservable(true), managedSandboxEnforced: constObservable(false) }));
		instantiationService.stub(IManagedSettingsService, new NullManagedSettingsService());
		instantiationService.stub(ILanguageModelsService, upcastPartial<ILanguageModelsService>({}));
		const draftFolders = store.add(new AgentHostNewSessionFolderService(
			upcastPartial<IChatService>({ onDidDisposeSession: Event.None }),
			workspaceContextService,
			upcastPartial<IUriIdentityService>({ extUri }),
			new NullAgentsModeService(),
		));
		instantiationService.stub(IAgentHostNewSessionFolderService, draftFolders);
		const editorOpens: { resource: URI; target: unknown; revealIfOpened: boolean | undefined; pinned?: boolean }[] = [];
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
			getWidgetBySessionResource: resource => widgetOf(resource),
			openSession: async (resource, target, openOptions, token) => {
				foldersAtOpen.set(resource.toString(), draftFolders.resolveNewSessionPrimary(resource));
				if (options.prepareEditorOpen) {
					await options.prepareEditorOpen();
				}
				if (!token?.isCancellationRequested) {
					editorOpens.push({ resource, target, revealIfOpened: openOptions?.revealIfOpened, pinned: openOptions?.pinned });
				}
				return undefined;
			},
		}));
		const presenters: IEditorWindowSessionsPresenter[] = [];
		instantiationService.stub(IEditorWindowSessionsPresenterService, upcastPartial<IEditorWindowSessionsPresenterService>({
			presenter: derived(() => presenters.at(-1)!),
			registerPresenter: presenter => { presenters.push(presenter); return toDisposable(() => presenters.splice(presenters.indexOf(presenter), 1)); },
		}));
		// The chat editors that are open, the active one last, with the chat they show
		const chatEditors: { editor: ChatEditorInput }[] = [];
		const closedEditors: string[] = [];
		const activeEditorChanged = store.add(new Emitter<void>());
		const chatOfResource = (resource: URI) => upcastPartial<IEditorWindowShownChat>({ session: upcastPartial<ISession>({ mainChat: constObservable(upcastPartial<IChat>({ resource })), loading: constObservable(true) }), chat: upcastPartial<IChat>({ resource, isRead: constObservable(true) }) });
		instantiationService.stub(IEditorService, upcastPartial<IEditorService>({
			onDidActiveEditorChange: activeEditorChanged.event,
			get activeEditor() { return chatEditors.at(-1)?.editor; },
			getEditors: () => chatEditors.map(({ editor }) => ({ editor, groupId: 1 })),
			closeEditors: async editors => { closedEditors.push(...editors.map(({ editor }) => (editor as ChatEditorInput).sessionResource!.path)); },
		}));
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({
			getAllProviderSessionTypes: () => [{ providerId: 'local-agent-host', sessionType: upcastPartial<ISessionType>({ id: 'claude', label: 'Claude', chatSessionType: SessionType.AgentHostClaude }) }],
			onDidChangeSession: Event.None,
			getSessionForChatResource: chatOfResource,
			markRead: async () => true,
		}));
		const bindings: { shown: IObservable<IEditorWindowShownChat | undefined>; options: IEditorWindowShownChatBindOptions | undefined }[] = [];
		const shownOverride = observableValue<IObservable<IEditorWindowShownChat | undefined> | undefined>('shownOverride', undefined);
		instantiationService.stub(IEditorWindowShownChatService, upcastPartial<IEditorWindowShownChatService>({
			bind: (shown, bindOptions) => {
				bindings.push({ shown, options: bindOptions });
				if (bindOptions?.override) {
					shownOverride.set(shown, undefined);
				}
				return toDisposable(() => {
					bindings.splice(bindings.findIndex(binding => binding.shown === shown), 1);
					if (shownOverride.get() === shown) {
						shownOverride.set(undefined, undefined);
					}
				});
			},
			shown: derived(reader => {
				const override = shownOverride.read(reader);
				if (override) {
					return override.read(reader);
				}
				const resource = shown.part.read(reader) ?? shown.view.read(reader);
				return resource && upcastPartial<IEditorWindowShownChat>({ session: upcastPartial<ISession>({ status: constObservable(isUntitledChatSession(resource) ? SessionStatus.Untitled : SessionStatus.Completed) }), chat: upcastPartial<IChat>({ resource }) });
			}),
		}));
		instantiationService.stub(IChatViewHostService, upcastPartial<IChatViewHostService>({
			sessionsOnly,
			replaced,
			requests,
			chatViewHosts: derived(reader => !replaced.read(reader)),
			shownSession: derived(reader => {
				const inPart = replaced.read(reader);
				const resource = (inPart ? shown.part : shown.view).read(reader);
				viewReports.read(reader);
				return resource && { resource, reason: inPart ? 'open' as const : viewReason.read(reader) };
			}),
			openSession: async resource => {
				request();
				const host = hostInUse();
				handovers.push(`${host} opens ${resource.path}`);
				// What the Chat view shows once it opened it: nothing new where opening failed, or another chat a later open showed
				const showing = host === 'view' && options.viewOpenShows !== undefined ? options.viewOpenShows ?? shown.view.get() : resource;
				shown[host].set(showing, undefined);
				return widgetOf(showing);
			},
			newChat: async (_target, newChatOptions) => {
				request();
				options.duringNewChat?.();
				const host = hostInUse();
				if (host === 'part' && options.partDeclinesNewChat) {
					handovers.push(`part declines new chat${newChatOptions?.ownChat ? ', the Chat view takes it' : ''}`);
					return false;
				}
				const resource = URI.parse(`agent-host-copilotcli:/untitled-new-in-${host}`);
				handovers.push(`${host} new chat`);
				widgets.set(resource.toString(), host === 'part' && partComposer ? partComposer : new FakeChatWidget());
				shown[host].set(resource, undefined);
				return true;
			},
			reveal: async () => {
				request();
				options.duringReveal?.();
				return widgetOf(shown[hostInUse()].get());
			},
			register: (contribution: IChatViewContribution) => {
				registered.push(contribution);
				registrations.set(registrations.get() + 1, undefined);
				return toDisposable(() => registrations.set(registrations.get() - 1, undefined));
			},
		}));
		const localChatAvailability = store.add(new LocalChatAvailabilityService());
		// Local chats can stay shown although the chat part holds them hidden, such as while another rule offers them
		instantiationService.stub(ILocalChatAvailabilityService, options.localChatsShown ? upcastPartial<ILocalChatAvailabilityService>({ hidden: constObservable(false), hide: () => toDisposable(() => { }) }) : localChatAvailability);
		instantiationService.stub(IConfigurationService, configurationService);
		const containerChanged = store.add(new Emitter<{ views: IViewDescriptor[]; from: ViewContainer; to: ViewContainer }>());
		let chatViewContainer = ChatViewContainerId;
		instantiationService.stub(IViewDescriptorService, upcastPartial<IViewDescriptorService>({
			onDidChangeContainer: containerChanged.event,
			getViewContainerByViewId: () => upcastPartial<ViewContainer>({ id: chatViewContainer }),
		}));
		const moveChatView = (id: string) => {
			chatViewContainer = id;
			containerChanged.fire({ views: [upcastPartial<IViewDescriptor>({ id: ChatViewId })], from: upcastPartial<ViewContainer>({}), to: upcastPartial<ViewContainer>({ id }) });
		};

		let maximizeClaims = 0;
		const partVisibilityChanged = store.add(new Emitter<IPartVisibilityChangeEvent>());
		let focusedPart: Parts | undefined;
		let editorPartVisible = true;
		instantiationService.stub(IWorkbenchLayoutService, upcastPartial<IWorkbenchLayoutService>({
			hideAuxiliaryBarMaximize: () => { maximizeClaims++; return toDisposable(() => maximizeClaims--); },
			onDidChangePartVisibility: partVisibilityChanged.event,
			hasFocus: part => part === focusedPart,
			isVisible: (part: Parts) => part !== Parts.EDITOR_PART || editorPartVisible,
		}));
		const editorAreaFocused: string[] = [];
		instantiationService.stub(IEditorGroupsService, upcastPartial<IEditorGroupsService>({
			mainPart: upcastPartial<IEditorGroupsService['mainPart']>({ activeGroup: upcastPartial<IEditorGroupsService['mainPart']['activeGroup']>({ focus: () => { editorAreaFocused.push(focusedPart ?? 'nothing'); } }) }),
		}));
		// The chat part hides, with the part that has focus then; where it filled the editor area's place, the editor area
		// shows again only after it hid, once `focusBeforeEditorAreaShows` moved the focus, where it does
		const hideChatPart = (focused: Parts | undefined, filledEditorArea?: { focusBeforeEditorAreaShows?: Parts }) => {
			focusedPart = focused;
			editorPartVisible = !filledEditorArea;
			partVisibilityChanged.fire({ partId: Parts.CHAT_PART, visible: false });
			if (filledEditorArea) {
				// The layout reports the chat part hidden again, once the focus left it
				focusedPart = undefined;
				partVisibilityChanged.fire({ partId: Parts.CHAT_PART, visible: false });
				focusedPart = filledEditorArea.focusBeforeEditorAreaShows ?? focusedPart;
				editorPartVisible = true;
				partVisibilityChanged.fire({ partId: Parts.EDITOR_PART, visible: true });
			}
		};

		const agentsModeWillChange = store.add(new Emitter<IAgentsModeWillChangeEvent>());
		const agentsModeChanged = store.add(new Emitter<boolean>());
		let agentsModeActive = !!options.agentsMode;
		instantiationService.stub(IAgentsModeService, upcastPartial<IAgentsModeService>({ get isActive() { return agentsModeActive; }, onWillChange: agentsModeWillChange.event, onDidChange: agentsModeChanged.event }));

		store.add(instantiationService.createInstance(ChatViewOpenInChatPartContribution));
		const state = () => ({
			anchors: chatPartOptions.map(o => ({ anchorViewId: o.anchorViewId, anchorPriority: o.anchorPriority, enabled: o.enabled.get() })),
			runtime: runtimeOptions.map(o => o.viewIds),
			runtimeHeld,
		});
		const setLocation = async (value: ChatViewSessionsOpenChatIn) => {
			await configurationService.setUserConfiguration(ChatConfiguration.ChatViewSessionsOpenChatIn, value);
			configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([ChatConfiguration.ChatViewSessionsOpenChatIn]), affectsConfiguration: key => key === ChatConfiguration.ChatViewSessionsOpenChatIn }));
			// The handover runs once the hosts changed
			await timeout(0);
		};
		const setSetting = (value: boolean) => setLocation(openChatIn(value));
		// As the window enters or leaves the mode, the mode's default of the setting changes before the mode reports the change
		const setAgentsMode = async (active: boolean, options?: { setting: boolean | ChatViewSessionsOpenChatIn }) => {
			agentsModeWillChange.fire({ active });
			agentsModeActive = active;
			if (options) {
				await setLocation(typeof options.setting === 'boolean' ? openChatIn(options.setting) : options.setting);
			}
			agentsModeChanged.fire(active);
		};
		const activateChatEditor = (resource: URI | undefined) => {
			if (!resource) {
				chatEditors.length = 0;
			} else {
				chatEditors.push({ editor: Object.assign(Object.create(ChatEditorInput.prototype) as ChatEditorInput, { _sessionResource: resource }) });
			}
			activeEditorChanged.fire();
		};
		return { hideChatPart, editorAreaFocused, state, configurationService, contextKeyService, chatPartOptions, sessionsOnly, viewHostsNewChat, viewReason, reportView, registered, localChatAvailability, moveChatView, maximizeClaims: () => maximizeClaims, shown, handovers, widgets, setSetting, setLocation, hostReady, request, partComposer, presenters, editorOpens, bindings, closedEditors, activateChatEditor, setAgentsMode, defaultFolder, composerFolder, foldersAtOpen, errors, instantiationService, storageService, chatSessionsService };
	}

	for (const pick of [false, true]) {
		test(`after leaving Agents mode, returning ${pick ? 'uses an explicit Panel pick' : 'keeps the retained chat instead of a restored Panel chat'}`, async () => {
			const panel = URI.parse('agent-host-copilot:/panel-chat');
			const retained = URI.parse('agent-host-copilot:/retained-chat');
			const window = setup({ chatViewShows: panel });
			await window.setAgentsMode(true, { setting: true });
			window.shown.part.set(retained, undefined);
			await window.setAgentsMode(false, { setting: false });
			window.reportView('restore');
			if (pick) {
				window.reportView('open');
			}
			await window.setAgentsMode(true, { setting: true });
			assert.deepStrictEqual({ chat: window.shown.part.get(), editors: window.editorOpens }, { chat: pick ? panel : retained, editors: [] });
		});
	}

	test('after leaving Agents mode, switching the Panel to Editor Area opens its shown chat in a pinned editor', async () => {
		const panel = URI.parse('agent-host-copilot:/panel-chat');
		const retained = URI.parse('agent-host-copilot:/retained-chat');
		const window = setup({ chatViewShows: panel });
		await window.setAgentsMode(true, { setting: true });
		window.shown.part.set(retained, undefined);
		await window.setAgentsMode(false, { setting: false });
		window.reportView('open');
		await window.setLocation(ChatViewSessionsOpenChatIn.EditorArea);
		assert.deepStrictEqual({
			editors: window.editorOpens,
			sessionsOnly: window.sessionsOnly.get(),
			retained: window.shown.part.get(),
		}, {
			editors: [{ resource: panel, target: ACTIVE_GROUP, pinned: true, revealIfOpened: true }],
			sessionsOnly: true,
			retained,
		});
	});

	test('in Agents mode, switching the Chat Area to Editor Area opens its shown chat in a pinned editor', async () => {
		const session = URI.parse('agent-host-copilot:/session-1');
		const fixture = setup({ setting: true, agentsMode: true });
		fixture.shown.part.set(session, undefined);
		await fixture.setLocation(ChatViewSessionsOpenChatIn.EditorArea);
		await timeout(0);
		assert.deepStrictEqual({ editors: fixture.editorOpens, handovers: fixture.handovers }, {
			editors: [{ resource: session, target: ACTIVE_GROUP, pinned: true, revealIfOpened: true }],
			handovers: ['view opens /session-1', 'part closes /session-1'],
		});
	});

	test('as the focused chat part hides for Editor Area, the editor area takes the focus, so that chats do not open in the hidden chat part', async () => {
		const run = async (location: ChatViewSessionsOpenChatIn, focused: Parts | undefined, filledEditorArea?: { focusBeforeEditorAreaShows?: Parts }) => {
			const fixture = setup({ setting: true, agentsMode: true });
			await fixture.setLocation(location);
			fixture.hideChatPart(focused, filledEditorArea);
			return fixture.editorAreaFocused;
		};
		assert.deepStrictEqual({
			editorArea: await run(ChatViewSessionsOpenChatIn.EditorArea, Parts.CHAT_PART),
			editorAreaShowsAfter: await run(ChatViewSessionsOpenChatIn.EditorArea, Parts.CHAT_PART, {}),
			editorAreaShowsAfterFocusMovedOn: await run(ChatViewSessionsOpenChatIn.EditorArea, Parts.CHAT_PART, { focusBeforeEditorAreaShows: Parts.SIDEBAR_PART }),
			editorAreaFocusElsewhere: await run(ChatViewSessionsOpenChatIn.EditorArea, Parts.SIDEBAR_PART),
			chatPanel: await run(ChatViewSessionsOpenChatIn.ChatPanel, Parts.CHAT_PART),
		}, {
			editorArea: [Parts.CHAT_PART],
			editorAreaShowsAfter: ['nothing'],
			editorAreaShowsAfterFocusMovedOn: [],
			editorAreaFocusElsewhere: [],
			chatPanel: [],
		});
	});

	test('entering or leaving Agents mode opens no editor, also as the mode switches the setting to Editor Area', async () => {
		const session = URI.parse('agent-host-copilot:/session-1');
		const entering = setup({ chatViewShows: session });
		await entering.setAgentsMode(true, { setting: ChatViewSessionsOpenChatIn.EditorArea });
		await timeout(0);
		const leavingChatArea = setup({ setting: true, agentsMode: true });
		leavingChatArea.shown.part.set(session, undefined);
		await leavingChatArea.setAgentsMode(false, { setting: ChatViewSessionsOpenChatIn.EditorArea });
		await timeout(0);
		const leavingChatPanel = setup({ agentsMode: true, chatViewShows: session });
		await leavingChatPanel.setAgentsMode(false, { setting: ChatViewSessionsOpenChatIn.EditorArea });
		await timeout(0);
		assert.deepStrictEqual({ entering: entering.editorOpens, leavingChatArea: leavingChatArea.editorOpens, leavingChatPanel: leavingChatPanel.editorOpens }, { entering: [], leavingChatArea: [], leavingChatPanel: [] });
	});

	test('leaving Agents mode cancels an Editor Area move that the user started in the mode and that still waits on the Chat Area handover', async () => {
		const partClose = new DeferredPromise<void>();
		const fixture = setup({ setting: true, agentsMode: true, partClose: partClose.p });
		fixture.shown.part.set(URI.parse('agent-host-copilot:/session-1'), undefined);
		await fixture.setLocation(ChatViewSessionsOpenChatIn.EditorArea);
		await fixture.setAgentsMode(false);
		await partClose.complete();
		await timeout(0);
		assert.deepStrictEqual(fixture.editorOpens, []);
	});

	test('switching to Editor Area opens the shown session as a pinned editor from either chat host', async () => {
		const resource = URI.parse('agent-host-copilot:/session-1');
		const panel = setup({ chatViewShows: resource });
		const area = setup({ setting: true });
		area.shown.part.set(resource, undefined);
		area.activateChatEditor(URI.parse('agent-host-copilot:/another-session'));
		await panel.setLocation(ChatViewSessionsOpenChatIn.EditorArea);
		await area.setLocation(ChatViewSessionsOpenChatIn.EditorArea);
		const pinnedEditor = [{ resource, target: ACTIVE_GROUP, pinned: true, revealIfOpened: true }];
		assert.deepStrictEqual({
			panel: panel.editorOpens,
			area: area.editorOpens,
			handover: area.handovers,
		}, {
			panel: pinnedEditor,
			area: pinnedEditor,
			handover: ['view opens /session-1', 'part closes /session-1'],
		});
	});

	test('does not move the shown chat to Editor Area at startup, on Stable, or for drafts or local chats', async () => {
		const resource = URI.parse('agent-host-copilot:/session-1');
		const startup = setup({ chatOpenIn: ChatViewSessionsOpenChatIn.EditorArea, chatViewShows: resource });
		const stable = setup({ stable: true, chatViewShows: resource });
		const draft = setup({ chatViewShows: URI.parse('agent-host-copilot:/untitled-new') });
		const local = setup({ chatViewShows: LocalChatSessionUri.forSession('local-chat') });
		for (const fixture of [stable, draft, local]) {
			await fixture.setLocation(ChatViewSessionsOpenChatIn.EditorArea);
		}
		assert.deepStrictEqual([startup.editorOpens, stable.editorOpens, draft.editorOpens, local.editorOpens], [[], [], [], []]);
	});

	test('switching locations again cancels an Editor Area move waiting on the Chat Area handover', async () => {
		const partClose = new DeferredPromise<void>();
		const fixture = setup({ setting: true, partClose: partClose.p });
		fixture.shown.part.set(URI.parse('agent-host-copilot:/session-1'), undefined);
		await fixture.setLocation(ChatViewSessionsOpenChatIn.EditorArea);
		await fixture.setLocation(ChatViewSessionsOpenChatIn.ChatPanel);
		await partClose.complete();
		await timeout(0);
		assert.deepStrictEqual({ opens: fixture.editorOpens, handovers: fixture.handovers }, {
			opens: [],
			handovers: ['view opens /session-1', 'part closes /session-1'],
		});
	});

	test('switching to Editor Area hides the Chat input without discarding the local chat when switching back', async () => {
		const resource = LocalChatSessionUri.forSession('local-chat');
		const fixture = setup({ chatViewShows: resource });
		fixture.viewReason.set('restore', undefined);
		await fixture.setLocation(ChatViewSessionsOpenChatIn.EditorArea);
		const withLocalChat = { sessionsOnly: fixture.sessionsOnly.get(), hidden: fixture.localChatAvailability.hidden.get(), shown: fixture.shown.view.get(), editors: [...fixture.editorOpens] };
		await fixture.setLocation(ChatViewSessionsOpenChatIn.ChatPanel);
		assert.deepStrictEqual({ withLocalChat, afterSwitchingBack: fixture.shown.view.get() }, {
			withLocalChat: { sessionsOnly: true, hidden: true, shown: resource, editors: [] },
			afterSwitchingBack: resource,
		});
	});

	test('Editor Area keeps a restored local chat behind the sessions list and does not offer a new local chat', () => {
		const fixture = setup({ chatOpenIn: ChatViewSessionsOpenChatIn.EditorArea, orientation: 'stacked' });
		transaction(tx => {
			fixture.viewReason.set('restore', tx);
			fixture.shown.view.set(LocalChatSessionUri.forSession('restored-local-chat'), tx);
		});
		assert.deepStrictEqual({
			restoredSessionsOnly: fixture.sessionsOnly.get(),
			newLocalChatOffered: isEditorLocalAgentEnabled(fixture.configurationService, TestWorkspace, false, fixture.localChatAvailability.hidden.get()),
		}, { restoredSessionsOnly: true, newLocalChatOffered: false });
	});

	test('switching back to Chat Panel cancels an Editor Area move already preparing to open', async () => {
		const started = new DeferredPromise<void>();
		const finish = new DeferredPromise<void>();
		const fixture = setup({
			chatViewShows: URI.parse('agent-host-copilot:/session-1'),
			prepareEditorOpen: async () => {
				await started.complete();
				await finish.p;
			},
		});
		await fixture.setLocation(ChatViewSessionsOpenChatIn.EditorArea);
		await started.p;
		await fixture.setLocation(ChatViewSessionsOpenChatIn.ChatPanel);
		await finish.complete();
		await timeout(0);
		assert.deepStrictEqual(fixture.editorOpens, []);
	});

	test('editorArea opens the chats of sessions as editors, revealing one that is open, and does not use the chat part', async () => {
		const chat = URI.parse('agent-host-copilot:/session-1');
		const session = upcastPartial<ISession>({ mainChat: constObservable(upcastPartial<IChat>({ resource: chat })) });
		const run = async (value: string, window?: { remote?: boolean; sessionsWindow?: boolean }) => {
			const fixture = setup({ ...window });
			await fixture.configurationService.setUserConfiguration(ChatConfiguration.ChatViewSessionsOpenChatIn, value);
			fixture.configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([ChatConfiguration.ChatViewSessionsOpenChatIn]), affectsConfiguration: key => key === ChatConfiguration.ChatViewSessionsOpenChatIn }));
			await fixture.presenters.at(-1)?.openChat(session, undefined);
			await fixture.presenters.at(-1)?.openChat(session, undefined, { sideBySide: true });
			return { presenters: fixture.presenters.length, chatPartOn: fixture.chatPartOptions[0].enabled.get(), opens: fixture.editorOpens.map(open => `${open.resource.path} ${open.target === SIDE_GROUP ? 'side' : open.target === ACTIVE_GROUP ? 'active' : 'other'} ${open.revealIfOpened}`) };
		};
		assert.deepStrictEqual({
			editorArea: await run('editorArea'),
			chatArea: await run('chatArea'),
			chatPanel: await run('chatPanel'),
		}, {
			editorArea: { presenters: 1, chatPartOn: false, opens: ['/session-1 active true', '/session-1 side false'] },
			chatArea: { presenters: 0, chatPartOn: true, opens: [] },
			chatPanel: { presenters: 0, chatPartOn: false, opens: [] },
		});
	});

	test('switching to Editor Area opens a new composer in an editor without opening one in the Chat view', async () => {
		const fixture = setup();
		const panel = fixture.sessionsOnly.get();
		await fixture.setLocation(ChatViewSessionsOpenChatIn.ChatArea);
		const area = fixture.sessionsOnly.get();
		await fixture.setLocation(ChatViewSessionsOpenChatIn.EditorArea);
		const editor = fixture.sessionsOnly.get();
		const beforeNew = fixture.handovers.length;
		await fixture.presenters.at(-1)?.openComposer(undefined);
		const viewNewChats = fixture.handovers.slice(beforeNew);
		await fixture.setLocation(ChatViewSessionsOpenChatIn.ChatPanel);
		assert.deepStrictEqual({
			visibility: [panel, area, editor, fixture.sessionsOnly.get()],
			viewNewChats,
			editorTargets: fixture.editorOpens.map(open => open.target),
		}, {
			visibility: [false, true, true, false],
			viewNewChats: [],
			editorTargets: [ACTIVE_GROUP],
		});
	});

	test('Editor Area resolves default and provider drafts, and sets the explicit folder before opening', async () => {
		const fixture = setup({ chatOpenIn: 'editorArea' });
		const presenter = fixture.presenters[0];
		await presenter.openComposer(undefined);
		await presenter.openComposer({ providerId: 'local-agent-host', sessionTypeId: 'claude' });
		await presenter.openComposer({ folderUri: fixture.composerFolder });
		await presenter.openComposer(undefined);
		assert.deepStrictEqual(fixture.editorOpens.map(({ resource }) => [resource.scheme, fixture.foldersAtOpen.get(resource.toString())?.path]), [
			[SessionType.AgentHostCopilot, fixture.defaultFolder.path],
			[SessionType.AgentHostClaude, fixture.defaultFolder.path],
			[SessionType.AgentHostCopilot, fixture.composerFolder.path],
			[SessionType.AgentHostCopilot, fixture.defaultFolder.path],
		]);
	});

	test('Editor Area opens the remembered Cloud chat from plain New, but rejects an explicitly requested folder', async () => {
		const fixture = setup({ chatOpenIn: 'editorArea' });
		fixture.chatSessionsService.setContributions([{ type: SessionType.CopilotCloud, name: 'cloud', displayName: 'Cloud', description: 'Cloud' }]);
		storeUserSelectedSessionType(fixture.storageService, SessionType.CopilotCloud);
		const sessionsService = store.add(fixture.instantiationService.createInstance(EditorWindowSessionsService));
		await sessionsService.openNewSession();
		await sessionsService.openNewSession({ folderUri: fixture.defaultFolder });
		assert.deepStrictEqual({
			opened: fixture.editorOpens.map(open => open.resource.scheme),
			errors: fixture.errors.map(message => message.includes(fixture.defaultFolder.path) && message.includes('does not accept a folder')),
		}, { opened: [SessionType.CopilotCloud], errors: [true] });
	});

	test('Editor Area reports unsupported folders, Dev Containers and chats without a workspace without opening a draft', async () => {
		const fixture = setup({ chatOpenIn: 'editorArea' });
		const presenter = fixture.presenters[0];
		await presenter.openComposer({ folderUri: URI.file('/outside/worktree') });
		await presenter.openComposer({ folderUri: fixture.composerFolder, requireDevContainer: true });
		await presenter.openComposer({ folderUri: fixture.composerFolder, sessionTypeId: SessionType.CopilotCloud });
		// A chat without a workspace, such as New Quick Chat's, which a chat editor cannot start
		await presenter.openComposer({ noWorkspace: true });
		assert.deepStrictEqual({
			opens: fixture.editorOpens,
			handovers: fixture.handovers,
			errors: fixture.errors.map((message, index) => [
				index === 3 || message.includes(index === 0 ? '/outside/worktree' : fixture.composerFolder.path),
				message.includes('Switch Show Chat In to Chat Area'),
				message.includes(['not a workspace folder', 'do not support Dev Containers', 'does not accept a folder', 'without a workspace'][index]),
			]),
		}, { opens: [], handovers: [], errors: [[true, true, true], [true, true, true], [true, true, true], [true, true, true]] });
	});

	test('editorArea shows the Chat view as chatArea does, only its sessions, and chatPanel keeps its chat', () => {
		const shows = (chatOpenIn: string) => {
			const fixture = setup({ chatOpenIn });
			return { registered: fixture.registered, sessionsOnly: fixture.sessionsOnly.get(), localChatHidden: fixture.localChatAvailability.hidden.get() };
		};
		const chatArea = shows('chatArea');
		assert.deepStrictEqual({ editorArea: shows('editorArea'), chatArea, chatPanel: shows('chatPanel') }, {
			editorArea: { registered: [{ chatsOpenElsewhere: true, newChatsOpenInEditor: true }], sessionsOnly: true, localChatHidden: true },
			chatArea: { registered: [{ chatsOpenElsewhere: true }], sessionsOnly: true, localChatHidden: true },
			chatPanel: { registered: [], sessionsOnly: false, localChatHidden: false },
		});
	});

	test('Editor Area keeps the legacy commit handover on Stable only', () => {
		const run = (chatOpenIn: string, stable = false) => {
			const { shown, viewHostsNewChat, viewReason, editorOpens } = setup({ chatOpenIn, stable });
			// New Chat shows the composer, whose first request commits the chat
			transaction(tx => {
				viewHostsNewChat.set(true, tx);
				shown.view.set(URI.parse('agent-host-copilot:/untitled-new'), tx);
			});
			transaction(tx => {
				viewHostsNewChat.set(false, tx);
				viewReason.set('commit', tx);
				shown.view.set(URI.parse('agent-host-copilot:/session-1'), tx);
			});
			// Run Prompt in New Chat: the composer is revealed, the Chat view showing only its sessions already, before its request commits
			transaction(tx => {
				viewReason.set('open', tx);
				shown.view.set(URI.parse('agent-host-copilot:/untitled-revealed'), tx);
			});
			transaction(tx => {
				viewReason.set('commit', tx);
				shown.view.set(URI.parse('agent-host-copilot:/session-2'), tx);
			});
			// A chat that the Chat view opens, rather than commits, stays where it shows
			transaction(tx => {
				viewReason.set('open', tx);
				shown.view.set(URI.parse('agent-host-copilot:/session-3'), tx);
			});
			return editorOpens.map(open => `${open.resource.path} ${open.target === ACTIVE_GROUP ? 'active' : 'other'} pinned=${open.pinned}`);
		};
		assert.deepStrictEqual({ editorArea: run('editorArea'), stableEditorArea: run('editorArea', true), chatArea: run('chatArea'), chatPanel: run('chatPanel') }, {
			editorArea: [],
			stableEditorArea: ['/session-1 active pinned=true', '/session-2 active pinned=true'],
			chatArea: [],
			chatPanel: [],
		});
	});

	test('editorArea shows the chat of the active chat editor as the window chat, and closes the editors of a chat', () => {
		const first = URI.parse('agent-host-copilot:/session-1');
		const second = URI.parse('agent-host-copilot:/session-2');
		const fixture = setup({ chatOpenIn: 'editorArea', chatViewShows: URI.parse('agent-host-copilot:/in-chat-view') });
		const shown = () => fixture.bindings.at(-1)?.shown.get()?.chat.resource.path;
		const states = [shown()];
		fixture.activateChatEditor(first);
		states.push(shown());
		fixture.activateChatEditor(undefined);
		states.push(shown());
		fixture.activateChatEditor(first);
		fixture.activateChatEditor(second);
		states.push(shown());
		return fixture.presenters[0].closeChat(first).then(() => {
			assert.deepStrictEqual({ states, options: fixture.bindings.map(binding => binding.options), isShowingFirst: fixture.presenters[0].isShowing(first), isShowingSecond: fixture.presenters[0].isShowing(second), closed: fixture.closedEditors }, {
				states: ['/in-chat-view', '/session-1', '/in-chat-view', '/session-2'],
				options: [{ override: true, priority: 1 }],
				isShowingFirst: true,
				isShowingSecond: true,
				closed: ['/session-1'],
			});
		});
	});

	test('editorArea does not take over from the presenter of a chat part that another feature enabled', () => {
		assert.deepStrictEqual({
			free: setup({ chatOpenIn: 'editorArea' }).presenters.length,
			chatPartEnabledByOther: setup({ chatOpenIn: 'editorArea', chatPartEnabledByOther: true }).presenters.length,
		}, { free: 1, chatPartEnabledByOther: 0 });
	});

	test('is on only while the setting is on and the configured orientation is side by side', async () => {
		const enabledFor = (setting: boolean, orientation: string) => setup({ setting, orientation }).chatPartOptions[0].enabled.get();
		assert.deepStrictEqual({
			onSideBySide: enabledFor(true, 'sideBySide'),
			onStacked: enabledFor(true, 'stacked'),
			offSideBySide: enabledFor(false, 'sideBySide'),
			onLegacyChatArea: enabledFor(true, 'chatArea'),
		}, { onSideBySide: true, onStacked: false, offSideBySide: false, onLegacyChatArea: true });
	});

	test('switching the configured orientation to stacked turns it off, and back to side by side turns it on', async () => {
		const { configurationService, chatPartOptions } = setup({ setting: true });
		const steps = [chatPartOptions[0].enabled.get()];
		for (const orientation of ['stacked', 'sideBySide']) {
			await configurationService.setUserConfiguration(ChatConfiguration.ChatViewSessionsOrientation, orientation);
			configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([ChatConfiguration.ChatViewSessionsOrientation]), affectsConfiguration: key => key === ChatConfiguration.ChatViewSessionsOrientation }));
			steps.push(chatPartOptions[0].enabled.get());
		}
		assert.deepStrictEqual(steps, [true, false, true]);
	});

	test('entering or leaving Agents mode leaves it off while the configured orientation is stacked', async () => {
		const { chatPartOptions, sessionsOnly, setAgentsMode } = setup({ setting: true, orientation: 'stacked' });
		const state = () => ({ enabled: chatPartOptions[0].enabled.get(), sessionsOnly: sessionsOnly.get() });
		const steps = [state()];
		await setAgentsMode(true);
		steps.push(state());
		await setAgentsMode(false);
		steps.push(state());
		assert.deepStrictEqual(steps, [
			{ enabled: false, sessionsOnly: false },
			{ enabled: false, sessionsOnly: false },
			{ enabled: false, sessionsOnly: false },
		]);
	});

	test('registers nothing in remote and Agents windows', () => {
		assert.deepStrictEqual({ remote: setup({ remote: true, setting: true }).state(), sessions: setup({ sessionsWindow: true, setting: true }).state() }, {
			remote: { anchors: [], runtime: [], runtimeHeld: 0 },
			sessions: { anchors: [], runtime: [], runtimeHeld: 0 },
		});
	});

	test('does nothing while the setting is off, and anchors beside the Chat view while it is on', () => {
		const off = setup({ setting: false }).state();
		const on = setup({ setting: true }).state();
		assert.deepStrictEqual({ off, on }, {
			off: { anchors: [{ anchorViewId: ChatViewId, anchorPriority: 1, enabled: false }], runtime: [], runtimeHeld: 0 },
			on: { anchors: [{ anchorViewId: ChatViewId, anchorPriority: 1, enabled: true }], runtime: [[ChatViewId]], runtimeHeld: 1 },
		});
	});

	test('registers sessions only with the Chat view once, and holds it while on', () => {
		const { registered, sessionsOnly } = setup({ setting: true });
		assert.deepStrictEqual({ registered, sessionsOnly: sessionsOnly.get() }, { registered: [{ chatsOpenElsewhere: true }], sessionsOnly: true });
	});

	test('takes New Chat of the Chat view into the chat part', () => {
		assert.strictEqual(setup({ setting: true }).chatPartOptions[0].ownsNewChat, undefined);
	});

	test('the Chat view shows only its sessions while it is on, and is unchanged while it is off', () => {
		const on = setup({ setting: true }).sessionsOnly.get();
		const off = setup({ setting: false }).sessionsOnly.get();
		assert.deepStrictEqual({ on, off }, { on: true, off: false });
	});

	test('local chat is hidden while it is on, and back once it is off', async () => {
		const { configurationService, localChatAvailability } = setup({ setting: false });
		const setSetting = async (value: boolean) => {
			await configurationService.setUserConfiguration(ChatConfiguration.ChatViewSessionsOpenChatIn, openChatIn(value));
			configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([ChatConfiguration.ChatViewSessionsOpenChatIn]), affectsConfiguration: key => key === ChatConfiguration.ChatViewSessionsOpenChatIn }));
		};
		const steps = [localChatAvailability.hidden.get()];
		await setSetting(true);
		steps.push(localChatAvailability.hidden.get());
		await setSetting(false);
		steps.push(localChatAvailability.hidden.get());
		assert.deepStrictEqual(steps, [false, true, false]);
	});

	test('holds a Maximize claim only while the Chat view shows only the sessions', async () => {
		const { contextKeyService, configurationService, maximizeClaims } = setup({ setting: false });
		ActiveAuxiliaryContext.bindTo(contextKeyService).set(ChatViewContainerId);
		const hidden = () => maximizeClaims() > 0;
		const steps = [hidden()];
		await configurationService.setUserConfiguration(ChatConfiguration.ChatViewSessionsOpenChatIn, openChatIn(true));
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([ChatConfiguration.ChatViewSessionsOpenChatIn]), affectsConfiguration: key => key === ChatConfiguration.ChatViewSessionsOpenChatIn }));
		steps.push(hidden());
		await configurationService.setUserConfiguration(ChatConfiguration.ChatViewSessionsOpenChatIn, openChatIn(false));
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([ChatConfiguration.ChatViewSessionsOpenChatIn]), affectsConfiguration: key => key === ChatConfiguration.ChatViewSessionsOpenChatIn }));
		steps.push(hidden());
		assert.deepStrictEqual(steps, [false, true, false]);
	});

	test('hides Maximize for the container that now holds the Chat view, not its default one', async () => {
		const { contextKeyService, moveChatView, maximizeClaims } = setup({ setting: true });
		const active = ActiveAuxiliaryContext.bindTo(contextKeyService);
		const hidden = () => maximizeClaims() > 0;
		active.set(ChatViewContainerId);
		const steps = [hidden()];
		moveChatView('other');
		steps.push(hidden());
		active.set('other');
		steps.push(hidden());
		assert.deepStrictEqual(steps, [true, false, true]);
	});

	test('is off while agents are disabled, as the chat part\'s host cannot show chats then', () => {
		assert.strictEqual(setup({ setting: true, agentEnabled: false }).chatPartOptions[0].enabled.get(), false);
	});

	test('follows the setting and AI features', async () => {
		const { state, configurationService, contextKeyService, chatPartOptions, sessionsOnly: sessionsOnlyState } = setup({ setting: false });
		const enabled = (): IObservable<boolean> => chatPartOptions[0].enabled;
		const steps: boolean[] = [enabled().get()];
		await configurationService.setUserConfiguration(ChatConfiguration.ChatViewSessionsOpenChatIn, openChatIn(true));
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([ChatConfiguration.ChatViewSessionsOpenChatIn]), affectsConfiguration: key => key === ChatConfiguration.ChatViewSessionsOpenChatIn }));
		steps.push(enabled().get());
		const sessionsOnly = [sessionsOnlyState.get()];
		ChatContextKeys.enabled.bindTo(contextKeyService).set(false);
		steps.push(enabled().get());
		sessionsOnly.push(sessionsOnlyState.get());
		assert.deepStrictEqual({ steps, sessionsOnly, runtimeHeld: state().runtimeHeld }, { steps: [false, true, false], sessionsOnly: [true, false], runtimeHeld: 0 });
	});

	suite('with the services of the chat part', () => {

		const agentSession = URI.parse('agent-host-copilot:/session-1');

		/** The contribution over the real chat part service and Chat view host service, recording where chats are opened. */
		function setupServices(options: { agentEnabled: boolean; setting?: boolean; orientation?: string; chatViewShows?: URI; chatViewNewChat?: () => Promise<void>; chatViewHasView?: boolean; localDefault?: boolean }) {
			const calls: string[] = [];
			const configurationService = new TestConfigurationService({ [ChatConfiguration.ChatViewSessionsOpenChatIn]: openChatIn(options.setting ?? true), [ChatConfiguration.ChatViewSessionsOrientation]: options.orientation ?? 'sideBySide', [ChatConfiguration.AgentEnabled]: options.agentEnabled, [ChatConfiguration.DefaultToCopilotHarness]: !options.localDefault });
			const contextKeyService = store.add(new ContextKeyService(configurationService));
			ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
			RemoteNameContext.bindTo(contextKeyService).set('');
			const instantiationService = store.add(new TestInstantiationService());
			const stub = <T extends object>(id: { toString(): string }, service: Partial<T>) => { instantiationService.stub(id as never, upcastPartial<T>(service)); };

			const shown = observableValue<{ readonly resource: URI; readonly reason: 'open' } | undefined>('shown', options.chatViewShows && { resource: options.chatViewShows, reason: 'open' as const });
			// The Chat view's widget, and the widgets of chats by their resource
			const chatViewWidget = new FakeChatWidget();
			const widgets = new Map<string, FakeChatWidget>();
			const chatView = {
				loadSession: async (resource: URI) => { calls.push(`chat view loads ${resource.scheme}`); },
				newChat: async () => {
					await options.chatViewNewChat?.();
					calls.push('chat view new chat');
					shown.set({ resource: LocalChatSessionUri.forSession('draft'), reason: 'open' }, undefined);
					return true;
				},
				shownSession: shown, reportShown: () => { }, focusInput: () => { }, widget: chatViewWidget as unknown as IChatWidget,
			};
			stub(IViewsService, { openView: (async () => chatView) as unknown as IViewsService['openView'], isViewVisible: () => false, onDidChangeViewVisibility: Event.None, getViewWithId: (() => options.chatViewShows || options.chatViewHasView ? chatView : null) as IViewsService['getViewWithId'] });
			stub(IViewDescriptorService, { getViewLocationById: () => null, getViewContainerByViewId: () => null, onDidChangeContainer: Event.None });
			stub(IWorkbenchLayoutService, { setChatPartAnchor: () => { }, onDidChangePartVisibility: Event.None, isVisible: () => false, setPartHidden: () => { } });
			stub(IProgressService, {});
			stub(IContextKeyService, contextKeyService);
			stub(IConfigurationService, configurationService);
			stub<IProductService>(IProductService, { quality: 'insider' });
			stub(IWorkbenchEnvironmentService, { remoteAuthority: undefined, isSessionsWindow: false });
			stub(IAgentsModeService, { isActive: false, onWillChange: Event.None, onDidChange: Event.None });
			stub(ILifecycleService, { when: () => new Promise<void>(() => { }) });
			stub(IEditorWindowSessionsRuntime, { enable: () => toDisposable(() => { }) });
			stub(IEditorWindowSessionsPresenterService, { registerPresenter: () => toDisposable(() => { }), registerComposerHolder: () => toDisposable(() => { }) });
			stub(IAgentsChatPartFrame, { get part() { return undefined!; }, contentCreated: constObservable(false) });
			stub(ILocalChatAvailabilityService, store.add(new LocalChatAvailabilityService()));
			const owner = { session: { resource: agentSession }, chat: { resource: agentSession } };
			stub(IAgentsChatPartService, { openChat: async () => { calls.push('chat part opens'); }, openComposer: async () => { calls.push('chat part composer'); }, activeChat: constObservable(undefined), isShowing: () => false });
			stub(ISessionsManagementService, { getSessionForChatResource: (resource: URI) => resource.scheme === agentSession.scheme ? owner as never : undefined, getSession: () => undefined, getAllSessionTypes: () => [], getSessions: () => [], onDidChangeSession: () => toDisposable(() => { }) });
			stub(IChatWidgetService, { getAllWidgets: () => [upcastPartial<IChatWidget>({ viewModel: upcastPartial<NonNullable<IChatWidget['viewModel']>>({ sessionResource: agentSession }) })], getWidgetBySessionResource: (resource: URI) => widgets.get(resource.toString()) as IChatWidget | undefined });
			stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) as never });
			stub(IAgentsViewProvidersService, { acquire: () => toDisposable(() => { }) });
			// What the chat part shows: an unsent new session's draft, where a test says
			const partShows = observableValue<IEditorWindowShownChat | undefined>('partShows', undefined);
			stub(IEditorWindowShownChatService, { shown: partShows });
			stub(IEditorService, { activeEditor: undefined });
			// What the default type of new chats resolves from: local chat, unless the Copilot agent is the default
			const chatSessionsService = new MockChatSessionsService();
			chatSessionsService.setContributions([{ type: SessionType.AgentHostClaude, name: 'claude', displayName: 'Claude', description: 'Claude' }]);
			instantiationService.stub(IChatSessionsService, chatSessionsService);
			instantiationService.stub(IStorageService, store.add(new TestStorageService()));
			stub(IAgentHostEnablementService, { enabled: constObservable(true), managedSandboxEnforced: constObservable(false) });
			instantiationService.stub(IManagedSettingsService, new NullManagedSettingsService());
			const loadingModel = new DeferredPromise<void>();
			stub(IChatService, { acquireOrLoadSession: async () => { await loadingModel.p; return { dispose: () => { } } as never; } });
			// The shared chat part contribution can create toolbars that register action view items, depending on what else is merged in
			stub(IActionViewItemService, { onDidChange: Event.None, register: () => toDisposable(() => { }), lookUp: () => undefined });
			stub(INotificationService, { info: () => undefined! });

			// Without the Changes editor's own services
			const createInstance = instantiationService.createInstance.bind(instantiationService) as (ctor: unknown, ...args: unknown[]) => unknown;
			instantiationService.createInstance = ((ctor: unknown, ...args: unknown[]) => ctor === ChangesMultiDiffSourceResolver ? Disposable.None : createInstance(ctor, ...args)) as typeof instantiationService.createInstance;

			stubChatViewHostServiceDependencies(instantiationService, { environmentStubbed: true });
			const hostService = instantiationService.createInstance(ChatViewHostService);
			stub(IChatViewHostService, hostService);
			const chatPartService = store.add(instantiationService.createInstance(EditorWindowChatPartService));
			stub(IEditorWindowChatPartService, chatPartService);
			store.add(instantiationService.createInstance(ChatViewOpenInChatPartContribution));
			// The host service goes last, as the hosts that registered in it unregister first
			store.add(hostService);
			const setSetting = async (value: boolean) => {
				await configurationService.setUserConfiguration(ChatConfiguration.ChatViewSessionsOpenChatIn, openChatIn(value));
				configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([ChatConfiguration.ChatViewSessionsOpenChatIn]), affectsConfiguration: key => key === ChatConfiguration.ChatViewSessionsOpenChatIn }));
			};
			return { hostService, calls, loadingModel, setSetting, chatViewWidget, widgets, partShows, instantiationService };
		}

		test('with agents disabled, no chat part host takes the chats, so an agent session opens in the Chat view', async () => {
			const { hostService, calls } = setupServices({ agentEnabled: false });

			await hostService.openSession(agentSession);

			assert.deepStrictEqual(calls, ['chat view loads agent-host-copilot']);
		});

		test('with agents enabled, the chat part host takes the chats', async () => {
			const { hostService, calls } = setupServices({ agentEnabled: true });

			await hostService.openSession(agentSession);

			assert.deepStrictEqual(calls, ['chat part opens']);
		});

		test('New Chat of the Chat view opens a new chat in the chat part, and stays in the Chat view while the setting is off', async () => {
			const { hostService, calls, setSetting } = setupServices({ agentEnabled: true });

			const on = await hostService.newChat();
			await setSetting(false);
			const off = await hostService.newChat();

			assert.deepStrictEqual({ on, off, calls }, { on: true, off: false, calls: ['chat part composer'] });
		});

		test('with local chats on by their setting, New Chat opens the chat part\'s composer and new chats are not local, so that the Chat view shows only its sessions', async () => {
			const { hostService, calls, instantiationService } = setupServices({ agentEnabled: true, localDefault: true });

			await instantiationService.invokeFunction(accessor => new NewChatAction().run(accessor));
			const defaultType = instantiationService.invokeFunction(accessor => getDefaultNewChatSessionTypeAndReason(accessor).sessionType);

			assert.deepStrictEqual({ calls, sessionsOnly: hostService.sessionsOnly.get(), localDefault: defaultType === localChatSessionType }, { calls: ['chat part composer'], sessionsOnly: true, localDefault: false });
		});

		test('a chat that the chat part leaves to the Chat view shows there, not only its sessions, until a chat of the chat part opens or New Chat starts', async () => {
			const { hostService, calls } = setupServices({ agentEnabled: true });
			const localChat = LocalChatSessionUri.forSession('legacy');

			const steps = [hostService.sessionsOnly.get()];
			await hostService.openSession(localChat);
			steps.push(hostService.sessionsOnly.get());
			await hostService.openSession(agentSession);
			steps.push(hostService.sessionsOnly.get());
			await hostService.openSession(localChat);
			await hostService.newChat();
			steps.push(hostService.sessionsOnly.get());

			assert.deepStrictEqual({ steps, calls }, { steps: [true, false, true, true], calls: ['chat view loads vscode-chat-session', 'chat part opens', 'chat view loads vscode-chat-session', 'chat part composer'] });
		});

		test('turning the setting on closes the local chat that the Chat view shows: the Chat view shows only its sessions, and the chat part a new chat', async () => {
			const localChat = LocalChatSessionUri.forSession('legacy');
			const { hostService, calls, setSetting } = setupServices({ agentEnabled: true, setting: false, chatViewShows: localChat });

			const steps = [hostService.sessionsOnly.get()];
			await setSetting(true);
			await timeout(0);
			steps.push(hostService.sessionsOnly.get());

			assert.deepStrictEqual({ steps, calls }, { steps: [false, true], calls: ['chat part composer'] });
		});

		test('the input of an unsent new chat does not move into the Chat view once the user opens a chat while it starts its new chat', async () => {
			const opening = new DeferredPromise<void>();
			const { hostService, calls, setSetting, chatViewWidget, widgets, partShows } = setupServices({ agentEnabled: true, chatViewNewChat: () => opening.p });
			const draftChat = URI.parse('agent-host-copilot:/untitled-draft');
			const source = new FakeChatWidget('hello');
			widgets.set(draftChat.toString(), source);
			partShows.set(upcastPartial<IEditorWindowShownChat>({ session: upcastPartial<ISession>({ status: constObservable(SessionStatus.Untitled) }), chat: upcastPartial<IChat>({ resource: draftChat }) }), undefined);

			await setSetting(false);
			await timeout(0);
			await hostService.openSession(agentSession);
			opening.complete();
			await timeout(0);

			assert.deepStrictEqual({ calls, source: source.state, target: chatViewWidget.state }, {
				calls: ['chat view loads agent-host-copilot', 'chat view new chat'],
				source: { input: 'hello', attachments: [] },
				target: { input: '', attachments: [] },
			});
		});

		test('a session that starts while the setting turns off does not reopen the chat part', async () => {
			const { hostService, calls, loadingModel, setSetting } = setupServices({ agentEnabled: true });

			const starting = hostService.startSession(agentSession, { local: false, importingConversation: false });
			await setSetting(false);
			loadingModel.complete();
			let cancelled = false;
			try {
				await starting;
			} catch (error) {
				cancelled = isCancellationError(error);
			}

			// The Chat view starts a new chat in its place, as the chat part showed none
			assert.deepStrictEqual({ cancelled, calls }, { cancelled: true, calls: ['chat view new chat'] });
		});
	});
	suite('while the window runs, it moves the chat shown to the other host as it turns on or off', () => {

		const session = URI.parse('agent-host-copilotcli:/session-a');
		const draft = URI.parse('agent-host-copilotcli:/untitled-draft');
		const attachment = upcastPartial<IChatRequestVariableEntry>({ id: 'file-a' });

		test('a session moves from the Chat view to the chat part as it turns on, and the chat part\'s active one back as it turns off, which the chat part then no longer keeps', async () => {
			const { setSetting, handovers, shown } = setup({ chatViewShows: session });
			await setSetting(true);
			const onPart = shown.part.get()?.path;
			shown.part.set(URI.parse('agent-host-copilotcli:/session-b'), undefined);
			await setSetting(false);

			assert.deepStrictEqual({ handovers, onPart, onView: shown.view.get()?.path }, {
				handovers: ['part opens /session-a', 'view opens /session-b', 'part closes /session-b'],
				onPart: '/session-a',
				onView: '/session-b',
			});
		});

		test('with no chat shown, the other host shows a new chat; a local chat gives way to a new chat of the chat part; a chat the target shows already is not opened again', async () => {
			const none = setup();
			await none.setSetting(true);
			const local = setup({ chatViewShows: LocalChatSessionUri.forSession('local-a') });
			await local.setSetting(true);
			// The Chat view shows the chat part's chat already, as it showed it before the chat part did
			const already = setup({ chatViewShows: session, setting: true });
			already.shown.part.set(session, undefined);
			await already.setSetting(false);

			assert.deepStrictEqual({ none: none.handovers, local: local.handovers, already: already.handovers }, {
				none: ['part new chat'],
				local: ['part new chat'],
				already: ['part closes /session-a'],
			});
		});

		test('the input typed in a local chat moves to the new chat of the chat part as it turns on', async () => {
			const localChat = LocalChatSessionUri.forSession('local-a');
			const { setSetting, handovers, widgets, shown } = setup({ chatViewShows: localChat });
			const source = new FakeChatWidget('hello', [attachment]);
			widgets.set(localChat.toString(), source);
			await setSetting(true);

			assert.deepStrictEqual({ handovers, source: source.state, onPart: widgets.get(shown.part.get()!.toString())!.state }, {
				handovers: ['part new chat'],
				source: { input: '', attachments: [] },
				onPart: { input: 'hello', attachments: ['file-a'] },
			});
		});

		test('an unsent new chat moves with its input and attachments, which leave its source only once the target holds them, both ways', async () => {
			const { setSetting, handovers, widgets, shown } = setup({ chatViewShows: draft });
			const source = new FakeChatWidget('hello', [attachment]);
			widgets.set(draft.toString(), source);
			await setSetting(true);
			const onPart = widgets.get(shown.part.get()!.toString())!.state;
			const afterOn = { source: source.state, onPart };
			await setSetting(false);

			assert.deepStrictEqual({ handovers, afterOn, onView: widgets.get(shown.view.get()!.toString())!.state, partDraft: onPart }, {
				handovers: ['part new chat', 'view new chat'],
				afterOn: { source: { input: '', attachments: [] }, onPart: { input: 'hello', attachments: ['file-a'] } },
				onView: { input: 'hello', attachments: ['file-a'] },
				partDraft: { input: 'hello', attachments: ['file-a'] },
			});
		});

		test('a local chat stays in the Chat view with its input while local chats are not hidden', async () => {
			const localChat = LocalChatSessionUri.forSession('local-a');
			const { setSetting, handovers, widgets, shown } = setup({ chatViewShows: localChat, localChatsShown: true });
			const source = new FakeChatWidget('hello', [attachment]);
			widgets.set(localChat.toString(), source);
			await setSetting(true);

			assert.deepStrictEqual({ handovers, source: source.state, onPart: shown.part.get() }, { handovers: [], source: { input: 'hello', attachments: ['file-a'] }, onPart: undefined });
		});

		test('as it turns on, it waits for the chat part\'s host to be in use, and does not take the Chat view\'s chat for the chat part\'s', async () => {
			const { setSetting, handovers, hostReady } = setup({ chatViewShows: session, lateHost: true });
			await setSetting(true);
			const beforeHost = [...handovers];
			hostReady.set(true, undefined);
			await timeout(0);

			assert.deepStrictEqual({ beforeHost, afterHost: handovers }, { beforeHost: [], afterHost: ['part opens /session-a'] });
		});

		test('turning on, the newer draft of the Chat view takes the chat part\'s composer, which parks its older one; neither moves where it cannot park, nor once a later request superseded the move', async () => {
			const newer = async (partParks: boolean) => {
				const fixture = setup({ chatViewShows: draft, partComposerInput: 'D', partParks });
				const source = new FakeChatWidget('E', [attachment]);
				fixture.widgets.set(draft.toString(), source);
				await fixture.setSetting(true);
				return { handovers: fixture.handovers, composer: fixture.partComposer!.state, source: source.state };
			};
			const parked = await newer(true);
			const notParked = await newer(false);

			// The user opens a chat while the chat part starts its new chat
			const superseding = { request: () => { } };
			const superseded = setup({ chatViewShows: draft, duringNewChat: () => superseding.request() });
			superseding.request = superseded.request;
			const sourceS = new FakeChatWidget('hello', [attachment]);
			superseded.widgets.set(draft.toString(), sourceS);
			await superseded.setSetting(true);

			assert.deepStrictEqual({
				parked,
				notParked,
				superseded: { handovers: superseded.handovers, target: superseded.widgets.get(superseded.shown.part.get()!.toString())!.state, source: sourceS.state },
			}, {
				parked: { handovers: ['part new chat', 'part parks its composer input'], composer: { input: 'E', attachments: ['file-a'] }, source: { input: '', attachments: [] } },
				notParked: { handovers: ['part new chat', 'part keeps its composer input'], composer: { input: 'D', attachments: [] }, source: { input: 'E', attachments: ['file-a'] } },
				superseded: { handovers: ['part new chat'], target: { input: '', attachments: [] }, source: { input: 'hello', attachments: ['file-a'] } },
			});
		});

		test('an unsent new chat does not move once its attachments changed meanwhile, also with the same text: its source keeps its current ones', async () => {
			const resolved = upcastPartial<IChatRequestVariableEntry>({ id: 'image-a' });
			const run = async (change: (source: FakeChatWidget) => void, during: 'newChat' | 'reveal') => {
				const source = new FakeChatWidget('hello', [attachment]);
				const fixture = setup({ chatViewShows: draft, [during === 'newChat' ? 'duringNewChat' : 'duringReveal']: () => change(source) });
				fixture.widgets.set(draft.toString(), source);
				await fixture.setSetting(true);
				return { source: source.state, target: fixture.widgets.get(fixture.shown.part.get()!.toString())!.state };
			};

			assert.deepStrictEqual({
				added: await run(source => source.attachmentModel.addContext(resolved), 'newChat'),
				removed: await run(source => source.attachmentModel.clear(), 'reveal'),
				// The same attachment, as it resolves to another value
				updated: await run(source => source.attachmentModel.clearAndSetContext(upcastPartial<IChatRequestVariableEntry>({ id: 'file-a' })), 'reveal'),
			}, {
				added: { source: { input: 'hello', attachments: ['file-a', 'image-a'] }, target: { input: '', attachments: [] } },
				removed: { source: { input: 'hello', attachments: [] }, target: { input: '', attachments: [] } },
				updated: { source: { input: 'hello', attachments: ['file-a'] }, target: { input: '', attachments: [] } },
			});
		});

		test('leaving Agents mode, the chat stays in the chat part, so that the Chat view does not open the secondary side bar the mode hides; changing the setting in the mode still moves it', async () => {
			const leaving = setup({ chatViewShows: session });
			await leaving.setAgentsMode(true, { setting: true });
			leaving.shown.part.set(URI.parse('agent-host-copilotcli:/session-b'), undefined);
			await leaving.setAgentsMode(false, { setting: false });
			await timeout(0);

			const inMode = setup({ chatViewShows: session, agentsMode: true });
			await inMode.setSetting(true);
			inMode.shown.part.set(URI.parse('agent-host-copilotcli:/session-b'), undefined);
			await inMode.setSetting(false);

			assert.deepStrictEqual({ leaving: leaving.handovers, inMode: inMode.handovers }, {
				leaving: ['part opens /session-a'],
				inMode: ['part opens /session-a', 'view opens /session-b', 'part closes /session-b'],
			});
		});

		test('entering or leaving Agents mode with the setting as the user configured it: a stacked orientation turns the chat part off also in the mode, leaving with the chat part keeps the chat in it, and a later change outside the mode moves it', async () => {
			const setOrientation = async (fixture: ReturnType<typeof setup>, value: string) => {
				await fixture.configurationService.setUserConfiguration(ChatConfiguration.ChatViewSessionsOrientation, value);
				fixture.configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([ChatConfiguration.ChatViewSessionsOrientation]), affectsConfiguration: key => key === ChatConfiguration.ChatViewSessionsOrientation }));
				await timeout(0);
			};

			// Configured to the chat part before the mode; stacked in the mode, which turns it off there as outside the mode
			const stackedInMode = setup({ setting: true, chatViewShows: session });
			await stackedInMode.setAgentsMode(true);
			stackedInMode.shown.part.set(URI.parse('agent-host-copilotcli:/session-b'), undefined);
			await setOrientation(stackedInMode, 'stacked');
			await stackedInMode.setAgentsMode(false);
			await timeout(0);

			// Configured to the chat part in the mode, so leaving does not change it: turning it off later moves the chat
			const configuredInMode = setup({ chatViewShows: session });
			await configuredInMode.setAgentsMode(true, { setting: true });
			await configuredInMode.setAgentsMode(false);
			configuredInMode.shown.part.set(URI.parse('agent-host-copilotcli:/session-b'), undefined);
			await configuredInMode.setSetting(false);

			assert.deepStrictEqual({ stackedInMode: stackedInMode.handovers, configuredInMode: configuredInMode.handovers }, {
				stackedInMode: ['view opens /session-b', 'part closes /session-b'],
				configuredInMode: ['part opens /session-a', 'view opens /session-b', 'part closes /session-b'],
			});
		});

		test('with the chat part turned on after the window started and the configured orientation stacked, entering and leaving Agents mode moves no chat', async () => {
			const lateChatArea = setup({ chatViewShows: session, orientation: 'stacked' });
			await lateChatArea.setSetting(true);
			await lateChatArea.setAgentsMode(true);
			lateChatArea.shown.part.set(URI.parse('agent-host-copilotcli:/session-b'), undefined);
			await lateChatArea.setAgentsMode(false);
			await timeout(0);

			// Stacked keeps the chat part off, in the mode as outside it
			assert.deepStrictEqual(lateChatArea.handovers, []);
		});

		test('leaving Agents mode right after entering it, the move into the chat part that is still on its way stops; returning to the mode, the chat part shows again the chat that stayed in it, which leaving hid, unless the user opened another chat in the Chat view meanwhile', async () => {
			// The window leaves the mode while the chat part starts the new chat the move takes the draft to: revealing the host in
			// use then would open the Chat view, and with it the secondary side bar that leaving hides
			let leaving: Promise<void> | undefined;
			let reveals = 0;
			const quick = setup({ chatViewShows: draft, duringNewChat: () => { leaving = quick.setAgentsMode(false, { setting: false }); }, duringReveal: () => reveals++ });
			const source = new FakeChatWidget('hello', [attachment]);
			quick.widgets.set(draft.toString(), source);
			await quick.setAgentsMode(true, { setting: true });
			await leaving;
			await timeout(0);

			// Leaving hid the chat part: returning reveals it with the chat that stayed in it
			let stayedReveals = 0;
			const stayed = setup({ chatViewShows: session, duringReveal: () => stayedReveals++ });
			await stayed.setAgentsMode(true, { setting: true });
			stayed.shown.part.set(URI.parse('agent-host-copilotcli:/session-b'), undefined);
			await stayed.setAgentsMode(false, { setting: false });
			await stayed.setAgentsMode(true, { setting: true });
			await timeout(0);

			// The user opened another chat in the Chat view outside the mode, such as a session the window follows into its
			// worktree: the mode returns with that chat
			let returningReveals = 0;
			const returning = setup({ chatViewShows: session, duringReveal: () => returningReveals++ });
			await returning.setAgentsMode(true, { setting: true });
			returning.shown.part.set(URI.parse('agent-host-copilotcli:/session-b'), undefined);
			await returning.setAgentsMode(false, { setting: false });
			returning.shown.view.set(URI.parse('agent-host-copilotcli:/session-c'), undefined);
			await returning.setAgentsMode(true, { setting: true });
			await timeout(0);

			// The user picked again the chat that the Chat view shows already: the mode returns with it. Not with one it restored
			const repicked = setup({ chatViewShows: session });
			await repicked.setAgentsMode(true, { setting: true });
			repicked.shown.part.set(URI.parse('agent-host-copilotcli:/session-b'), undefined);
			await repicked.setAgentsMode(false, { setting: false });
			repicked.reportView('restore');
			repicked.shown.view.set(URI.parse('agent-host-copilotcli:/session-c'), undefined);
			repicked.reportView('open');
			await repicked.setAgentsMode(true, { setting: true });
			await timeout(0);
			const restored = setup({ chatViewShows: session });
			await restored.setAgentsMode(true, { setting: true });
			restored.shown.part.set(URI.parse('agent-host-copilotcli:/session-b'), undefined);
			await restored.setAgentsMode(false, { setting: false });
			restored.reportView('restore');
			await restored.setAgentsMode(true, { setting: true });
			await timeout(0);

			// The chat that stayed in the chat part was closed outside the mode: the chat part takes the Chat view's
			let emptiedReveals = 0;
			const emptied = setup({ chatViewShows: session, duringReveal: () => emptiedReveals++ });
			await emptied.setAgentsMode(true, { setting: true });
			emptied.shown.part.set(URI.parse('agent-host-copilotcli:/session-b'), undefined);
			await emptied.setAgentsMode(false, { setting: false });
			emptied.shown.part.set(undefined, undefined);
			emptied.shown.view.set(URI.parse('agent-host-copilotcli:/session-c'), undefined);
			await emptied.setAgentsMode(true, { setting: true });
			await timeout(0);

			assert.deepStrictEqual({
				quick: { handovers: quick.handovers, reveals, source: source.state },
				stayed: { handovers: stayed.handovers, reveals: stayedReveals, part: stayed.shown.part.get()?.path },
				returning: { handovers: returning.handovers, reveals: returningReveals, part: returning.shown.part.get()?.path },
				repicked: { handovers: repicked.handovers, part: repicked.shown.part.get()?.path },
				restored: { handovers: restored.handovers, part: restored.shown.part.get()?.path },
				emptied: { handovers: emptied.handovers, reveals: emptiedReveals, part: emptied.shown.part.get()?.path },
			}, {
				quick: { handovers: ['part new chat'], reveals: 0, source: { input: 'hello', attachments: ['file-a'] } },
				stayed: { handovers: ['part opens /session-a'], reveals: 1, part: '/session-b' },
				returning: { handovers: ['part opens /session-a', 'part opens /session-c'], reveals: 0, part: '/session-c' },
				repicked: { handovers: ['part opens /session-a', 'part opens /session-c'], part: '/session-c' },
				restored: { handovers: ['part opens /session-a'], part: '/session-b' },
				emptied: { handovers: ['part opens /session-a', 'part opens /session-c'], reveals: 0, part: '/session-c' },
			});
		});

		test('as it turns off, the chat part keeps the chat that moves until the Chat view shows it: not when opening it failed or another chat shows', async () => {
			const run = async (viewOpenShows: URI | null) => {
				const fixture = setup({ setting: true, viewOpenShows });
				fixture.shown.part.set(URI.parse('agent-host-copilotcli:/session-b'), undefined);
				await fixture.setSetting(false);
				return fixture.handovers;
			};

			assert.deepStrictEqual({ failed: await run(null), other: await run(URI.parse('agent-host-copilotcli:/session-c')) }, {
				failed: ['view opens /session-b'],
				other: ['view opens /session-b'],
			});
		});

		test('an unsent new chat that the chat part declines to take stays in the Chat view with its input', async () => {
			const { setSetting, handovers, widgets } = setup({ chatViewShows: draft, partDeclinesNewChat: true });
			const source = new FakeChatWidget('hello', [attachment]);
			widgets.set(draft.toString(), source);
			await setSetting(true);

			assert.deepStrictEqual({ handovers, source: source.state }, { handovers: ['part declines new chat'], source: { input: 'hello', attachments: ['file-a'] } });
		});

		test('moves nothing as the window starts, nor as chat itself goes or comes', async () => {
			const atStart = setup({ chatViewShows: session, setting: true });
			await timeout(0);
			const chatGoes = setup({ chatViewShows: session, setting: true });
			chatGoes.shown.part.set(session, undefined);
			ChatContextKeys.enabled.bindTo(chatGoes.contextKeyService).set(false);
			await timeout(0);

			// Chat comes once the window started, such as as its entitlement resolves: not a move
			const chatComes = setup({ chatViewShows: session, setting: true, chatEnabled: false });
			ChatContextKeys.enabled.bindTo(chatComes.contextKeyService).set(true);
			await timeout(0);

			assert.deepStrictEqual({ atStart: atStart.handovers, chatGoes: chatGoes.handovers, chatComes: chatComes.handovers }, { atStart: [], chatGoes: [], chatComes: [] });
		});
	});
});

suite('Sessions orientation submenu', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('lists only Stacked and Side by Side, toggled by the configured value', async () => {
		const registrations = [registerAction2(SetAgentSessionsOrientationStackedAction), registerAction2(SetAgentSessionsOrientationSideBySideAction)];
		const items = MenuRegistry.getMenuItems(agentSessionsOrientationSubmenu).filter(isIMenuItem);
		registrations.forEach(registration => registration.dispose());
		const toggledFor = (orientation: string) => {
			const service = new ContextKeyService(new TestConfigurationService({ [ChatConfiguration.ChatViewSessionsOrientation]: orientation }));
			const result = items.map(item => [typeof item.command.title === 'string' ? item.command.title : item.command.title.original, service.contextMatchesRules(item.command.toggled as ContextKeyExpression)]);
			service.dispose();
			return result.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
		};

		assert.deepStrictEqual({ stacked: toggledFor('stacked'), sideBySide: toggledFor('sideBySide'), legacy: toggledFor('chatArea') }, {
			stacked: [['Side by Side', false], ['Stacked', true]],
			sideBySide: [['Side by Side', true], ['Stacked', false]],
			legacy: [['Side by Side', false], ['Stacked', false]]
		});
	});

	test('hides the orientation submenu and disables the commands that change the sessions layout in Agents mode, which ignores it', () => {
		const actions = [SetAgentSessionsOrientationStackedAction, SetAgentSessionsOrientationSideBySideAction, ShowAgentSessionsSidebar, HideAgentSessionsSidebar, ToggleAgentSessionsSidebar];
		const registrations = actions.map(action => registerAction2(action));
		const ids = ['workbench.action.chat.setAgentSessionsOrientationStacked', 'workbench.action.chat.setAgentSessionsOrientationSideBySide', ShowAgentSessionsSidebar.ID, HideAgentSessionsSidebar.ID, ToggleAgentSessionsSidebar.ID];
		// The orientation commands are only in their submenu, the sidebar commands in the Command Palette
		const orientationItems = MenuRegistry.getMenuItems(agentSessionsOrientationSubmenu).filter(isIMenuItem);
		const preconditions = ids.map(id => [id, (orientationItems.find(item => item.command.id === id)?.command ?? MenuRegistry.getCommand(id))?.precondition] as const);
		registrations.forEach(registration => registration.dispose());
		const submenu = MenuRegistry.getMenuItems(MenuId.ChatWelcomeContext).find(item => isISubmenuItem(item) && item.submenu === agentSessionsOrientationSubmenu);
		const available = (agentsMode: boolean) => {
			// Each command where it otherwise applies: the sidebar shows from stacked and hides from side by side
			const enabled = Object.fromEntries(preconditions.map(([id, precondition]) => [id, [AgentSessionsViewerOrientation.Stacked, AgentSessionsViewerOrientation.SideBySide].some(orientation => {
				const service = new ContextKeyService(new TestConfigurationService({ [ChatConfiguration.ChatViewSessionsEnabled]: true }));
				ChatContextKeys.enabled.bindTo(service).set(true);
				ChatContextKeys.agentSessionsViewerOrientation.bindTo(service).set(orientation);
				AgentsModeActive.bindTo(service).set(agentsMode);
				const result = service.contextMatchesRules(precondition);
				service.dispose();
				return result;
			})]));
			const service = new ContextKeyService(new TestConfigurationService());
			AgentsModeActive.bindTo(service).set(agentsMode);
			const submenuShown = service.contextMatchesRules(submenu?.when);
			service.dispose();
			return { submenuShown, enabled };
		};

		const all = (value: boolean) => Object.fromEntries(ids.map(id => [id, value]));
		assert.deepStrictEqual({ outside: available(false), agentsMode: available(true) }, {
			outside: { submenuShown: true, enabled: all(true) },
			agentsMode: { submenuShown: false, enabled: all(false) },
		});
	});

});
