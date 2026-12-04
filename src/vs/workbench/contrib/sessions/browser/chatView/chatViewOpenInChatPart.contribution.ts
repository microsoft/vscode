/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { structuralEquals } from '../../../../../base/common/equals.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, derivedOpts, IObservable, observableFromEvent, observableSignalFromEvent, runOnChange, waitForState } from '../../../../../base/common/observable.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { extUri, isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { localize } from '../../../../../nls.js';
import { IAgentHostEnablementService } from '../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IManagedSettingsService, requiresCopilotAgentHost } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import { ActiveAuxiliaryContext } from '../../../../common/contextkeys.js';
import { IViewDescriptorService } from '../../../../common/views.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { ChatViewId, IChatWidget, IChatWidgetService } from '../../../chat/browser/chat.js';
import { IChatRequestVariableEntry } from '../../../chat/common/attachments/chatVariableEntries.js';
import { IChatSessionsService, isAgentHostTarget, isRemoteAgentHostTarget, localChatSessionType } from '../../../chat/common/chatSessionsService.js';
import { ILanguageModelsService } from '../../../chat/common/languageModels.js';
import { getChatSessionType, getNewChatSessionResource, isUntitledChatSession } from '../../../chat/common/model/chatUri.js';
import { ISession, isSessionCreated } from '../../../../services/sessions/common/session.js';
import { IEditorWindowShownChat, IEditorWindowShownChatService } from '../agentsView/editorWindowMainSessionHost.js';
import { IChatViewHostService, IChatViewHostShownSession } from '../../../chat/browser/chatViewHost.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { ChatConfiguration, ChatViewSessionsOpenChatIn, getDefaultNewChatSessionTypeAndReasonFromServices } from '../../../chat/common/constants.js';
import { ILocalChatAvailabilityService } from '../../../chat/common/localChatAvailability.js';
import { IEditorWindowSessionsRuntime } from '../editorWindow/editorWindowSessionsRuntime.js';
import { AgentsViewAvailable } from '../agentsView/agentsChatPartContext.js';
import { IEditorWindowChatPartService } from '../agentsView/agentsChatPartContribution.js';
import { IEditorWindowPresentedChat, IEditorWindowPresenterOpenOptions, IEditorWindowSessionsPresenter, IEditorWindowSessionsPresenterService } from '../editorWindow/editorWindowSessionsPresenter.js';
import { shouldRevealSessionEditor } from '../../../chat/browser/agentSessions/agentSessionsOpener.js';
import { IAgentHostNewSessionFolderService } from '../../../chat/browser/agentSessions/agentHost/agentHostNewSessionFolderService.js';
import { INewSessionTarget } from '../parts/chatView.js';
import { ACTIVE_GROUP, IEditorService, SIDE_GROUP } from '../../../../services/editor/common/editorService.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { EditorsOrder } from '../../../../common/editor.js';
import { ChatEditorInput } from '../../../chat/browser/widgetHosts/editor/chatEditorInput.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ShownChatReadMarker } from '../shownChatReadMarker.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { registerChatViewShowChatInActions } from './chatViewShowChatInActions.js';

registerChatViewShowChatInActions();

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chat',
	properties: {
		[ChatConfiguration.ChatViewSessionsOpenChatIn]: {
			type: 'string',
			enum: [ChatViewSessionsOpenChatIn.ChatPanel, ChatViewSessionsOpenChatIn.ChatArea, ChatViewSessionsOpenChatIn.EditorArea],
			enumDescriptions: [
				localize('chat.viewSessions.openChatIn.chatPanel', "Open the chat of a session in the Chat view."),
				localize('chat.viewSessions.openChatIn.chatArea', "Open the chat of a session in the chat area beside the Chat view, which then shows only its sessions. Applies while {0} is `sideBySide`.", '`#chat.viewSessions.orientation#`'),
				localize('chat.viewSessions.openChatIn.editorArea', "Open the chat of a session as an editor in the editor area, also from a session link. A chat that is already open is revealed instead of opened again. In VS Code Insiders, new chats also open as editors, and the Chat view shows only its sessions."),
			],
			default: ChatViewSessionsOpenChatIn.ChatPanel,
			tags: ['experimental'],
			experiment: { mode: 'startup' },
			markdownDescription: localize('chat.viewSessions.openChatIn', "Controls where the chat of a session opens when it is selected in the sessions of the Chat view."),
		},
	},
});

/** The input of a new chat that moves, and the widget it was taken from (`source`), with the chat it showed (`sourceResource`). */
type ChatDraftHandover = { readonly kind: 'draft'; readonly source: IChatWidget | undefined; readonly sourceResource: URI | undefined; readonly input: string; readonly attachments: readonly IChatRequestVariableEntry[] };

/**
 * What moves to the other host as the chat part turns on or off: a session, a new chat with the input of the one it took
 * (`draft`), or a new chat (`none`). A local chat of the Chat view (`local`) leaves it for a new chat of the chat part
 * (`then`) only while local chats are hidden. Returning to Agents mode, the chat part shows again the chat that stayed in it
 * (`stayed`), which leaving hid, unless the user brought up another chat in the Chat view meanwhile.
 */
type ChatHandover =
	| { readonly kind: 'session'; readonly resource: URI }
	| ChatDraftHandover
	| { readonly kind: 'none' }
	| { readonly kind: 'local'; readonly then: ChatDraftHandover }
	| { readonly kind: 'stayed' };

/** The chat part docks beside the Chat view: the Agents viewlet docks it beside its own view, over this. */
const CHAT_VIEW_ANCHOR_PRIORITY = 1;

/** Shows the chats of sessions as editors in the editor area, while the setting is `editorArea`; an open one is revealed. */
class EditorAreaSessionsPresenter implements IEditorWindowSessionsPresenter {

	constructor(
		readonly activeChat: IObservable<IEditorWindowPresentedChat | undefined>,
		private readonly _openComposerInEditor: boolean,
		@IChatWidgetService private readonly _chatWidgetService: IChatWidgetService,
		@IChatViewHostService private readonly _chatViewHostService: IChatViewHostService,
		@IEditorService private readonly _editorService: IEditorService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IChatSessionsService private readonly _chatSessionsService: IChatSessionsService,
		@IStorageService private readonly _storageService: IStorageService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IAgentHostEnablementService private readonly _agentHostEnablementService: IAgentHostEnablementService,
		@ILocalChatAvailabilityService private readonly _localChatAvailabilityService: ILocalChatAvailabilityService,
		@IManagedSettingsService private readonly _managedSettingsService: IManagedSettingsService,
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@IAgentHostNewSessionFolderService private readonly _draftFolders: IAgentHostNewSessionFolderService,
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
		@ILabelService private readonly _labelService: ILabelService,
		@INotificationService private readonly _notificationService: INotificationService,
	) { }

	async openChat(session: ISession, chatResource: URI | undefined, options?: IEditorWindowPresenterOpenOptions): Promise<void> {
		const resource = chatResource ?? session.mainChat.get().resource;
		await this._chatWidgetService.openSession(resource, options?.sideBySide ? SIDE_GROUP : ACTIVE_GROUP, { preserveFocus: options?.preserveFocus, revealIfOpened: !options?.sideBySide && shouldRevealSessionEditor(this._chatWidgetService, resource) });
	}

	async openComposer(target: INewSessionTarget | undefined, options?: IEditorWindowPresenterOpenOptions): Promise<void> {
		if (this._openComposerInEditor) {
			const folder = target?.folderUri;
			if (target?.noWorkspace) {
				this._notificationService.error(localize('editorArea.noWorkspace', "Cannot start a chat without a workspace in Editor Area. Chat editors work in a folder. Switch Show Chat In to Chat Area to start it there."));
				return;
			}
			if (target?.requireDevContainer) {
				this._notificationService.error(folder
					? localize('editorArea.devContainerFolder', "Cannot start a Dev Container chat for {0} in Editor Area. Chat editors do not support Dev Containers. Switch Show Chat In to Chat Area to start it there.", this._labelService.getUriLabel(folder))
					: localize('editorArea.devContainer', "Cannot start a Dev Container chat in Editor Area. Chat editors do not support Dev Containers. Switch Show Chat In to Chat Area to start it there."));
				return;
			}
			const workspace = this._workspaceContextService.getWorkspace();
			const folderInWorkspace = folder && workspace.folders.some(candidate => this._uriIdentityService.extUri.isEqual(candidate.uri, folder));
			if (folder && !folderInWorkspace && !options?.implicitFolder) {
				this._notificationService.error(localize('editorArea.folderOutsideWorkspace', "Cannot start a chat in {0} in Editor Area because it is not a workspace folder in this window. Switch Show Chat In to Chat Area to use another folder.", this._labelService.getUriLabel(folder)));
				return;
			}
			const offered = target?.providerId && this._sessionsManagementService.getAllProviderSessionTypes()
				.find(({ providerId, sessionType }) => providerId === target.providerId && (!target.sessionTypeId || sessionType.id === target.sessionTypeId));
			const explicitOverride = offered ? offered.sessionType.chatSessionType ?? offered.sessionType.id : target?.sessionTypeId;
			const resolved = getDefaultNewChatSessionTypeAndReasonFromServices(
				this._configurationService, this._chatSessionsService, this._storageService, workspace,
				this._agentHostEnablementService.enabled.get(), { explicitOverride, localChatHidden: this._localChatAvailabilityService.hidden.get() },
				this._agentHostEnablementService.managedSandboxEnforced.get(), requiresCopilotAgentHost(this._managedSettingsService, this._configurationService),
			);
			const editorSupportsFolder = isAgentHostTarget(resolved.sessionType) && !isRemoteAgentHostTarget(resolved.sessionType);
			if (folder && !editorSupportsFolder && !options?.implicitFolder) {
				const provider = offered ? offered.sessionType.label : this._chatSessionsService.getChatSessionContribution(resolved.sessionType)?.displayName ?? resolved.sessionType;
				this._notificationService.error(localize('editorArea.providerFolder', "Cannot start a chat in {0} in Editor Area because the {1} chat editor does not accept a folder. Switch Show Chat In to Chat Area to choose a folder and a supported provider.", this._labelService.getUriLabel(folder), provider));
				return;
			}
			const resource = getNewChatSessionResource(resolved.sessionType);
			if (folder && folderInWorkspace && editorSupportsFolder) {
				this._draftFolders.setFolder(resource, folder, { updateDefault: false });
			}
			const widget = await this._chatWidgetService.openSession(resource, options?.sideBySide ? SIDE_GROUP : ACTIVE_GROUP, {
				pinned: true, preserveFocus: options?.preserveFocus, sessionTypeSelectionReason: resolved.selectionReason,
				explicitSessionType: resolved.selectionReason === 'explicitOverride' ? resolved.sessionType : undefined,
			});
			if (widget && target?.modeId) {
				widget.input.setChatMode(target.modeId, false);
			}
			if (widget && target?.modelId) {
				const metadata = this._languageModelsService.lookupLanguageModel(target.modelId);
				if (metadata && (!metadata.targetChatSessionType || metadata.targetChatSessionType === resolved.sessionType)) {
					widget.input.setCurrentLanguageModel({ identifier: target.modelId, metadata }, true, false);
				}
			}
			return;
		}
		const aimed = target && { folder: target.folderUri, providerId: target.providerId, sessionType: target.sessionTypeId, modelId: target.modelId, modeId: target.modeId, requireDevContainer: target.requireDevContainer, ...(target.noWorkspace ? { noWorkspace: true } : {}) };
		await this._chatViewHostService.newChat(aimed, { ownChat: true, preserveFocus: options?.preserveFocus });
	}

	async closeChat(chatResource: URI): Promise<void> {
		await this._editorService.closeEditors(this._editorService.getEditors(EditorsOrder.SEQUENTIAL).filter(({ editor }) => editor instanceof ChatEditorInput && isEqual(editor.sessionResource, chatResource)));
	}

	async closeAllChats(): Promise<void> {
		await this._editorService.closeEditors(this._editorService.getEditors(EditorsOrder.SEQUENTIAL).filter(({ editor }) => editor instanceof ChatEditorInput));
	}

	isShowing(chatResource: URI): boolean {
		return this._editorService.getEditors(EditorsOrder.SEQUENTIAL).some(({ editor }) => editor instanceof ChatEditorInput && isEqual(editor.sessionResource, chatResource));
	}

	focus(): void {
		void this._chatViewHostService.reveal(false);
	}
}

/**
 * Opens the chats of agent sessions in the chat part beside the Chat view while {@link ChatConfiguration.ChatViewSessionsOpenChatIn}
 * is `chatArea` and the configured sessions orientation is side by side (not the width-based layout),
 * in local editor windows: what would show a chat in the Chat view, such as opening a session or New Chat, shows it in
 * the chat part, as the Agents viewlet does, and the Chat view shows only its sessions. While it is off, the chat part does not
 * show and the Chat view is unchanged.
 */
export class ChatViewOpenInChatPartContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.chatViewOpenInChatPart';

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IEditorWindowChatPartService private readonly _chatPartService: IEditorWindowChatPartService,
		@IEditorWindowSessionsRuntime sessionsRuntime: IEditorWindowSessionsRuntime,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IChatViewHostService private readonly _chatViewHostService: IChatViewHostService,
		@ILocalChatAvailabilityService private readonly _localChatAvailabilityService: ILocalChatAvailabilityService,
		@IViewDescriptorService private readonly _viewDescriptorService: IViewDescriptorService,
		@IWorkbenchLayoutService private readonly _layoutService: IWorkbenchLayoutService,
		@IEditorGroupsService private readonly _editorGroupsService: IEditorGroupsService,
		@IChatWidgetService private readonly _chatWidgetService: IChatWidgetService,
		@IEditorWindowShownChatService private readonly _shownChatService: IEditorWindowShownChatService,
		@IEditorService private readonly _editorService: IEditorService,
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@IEditorWindowSessionsPresenterService presenterService: IEditorWindowSessionsPresenterService,
		@IAgentsModeService agentsModeService: IAgentsModeService,
		@IProductService productService: IProductService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();

		if (environmentService.remoteAuthority || environmentService.isSessionsWindow) {
			return;
		}

		const openChatIn = observableConfigValue<string>(ChatConfiguration.ChatViewSessionsOpenChatIn, ChatViewSessionsOpenChatIn.ChatPanel, configurationService);
		const orientation = observableConfigValue<unknown>(ChatConfiguration.ChatViewSessionsOrientation, 'sideBySide', configurationService);
		// Side by side as configured, also in Agents mode: entering or leaving the mode does not change the layout
		const sideBySide = derived(this, reader => orientation.read(reader) !== 'stacked');
		const agentsMode = observableFromEvent(this, agentsModeService.onDidChange, () => agentsModeService.isActive);
		// What the chat part's host needs to show chats: not with AI features disabled, nor with agents disabled
		const available = ContextKeyExpr.and(ChatContextKeys.enabled, AgentsViewAvailable)!;
		const availableKeys = new Set(available.keys());
		const chatAvailable = observableFromEvent(this, Event.filter(_contextKeyService.onDidChangeContext, e => e.affectsSome(availableKeys)), () => _contextKeyService.contextMatchesRules(available));
		// As configured: its setting, with the sessions side by side (not the width-based layout)
		const configured = derived(this, reader => openChatIn.read(reader) === ChatViewSessionsOpenChatIn.ChatArea && sideBySide.read(reader));
		const enabled = derived(this, reader => configured.read(reader) && chatAvailable.read(reader));
		const editorArea = derived(this, reader => openChatIn.read(reader) === ChatViewSessionsOpenChatIn.EditorArea && chatAvailable.read(reader) && !this._chatPartService.enabled.read(reader));
		const openComposerInEditor = productService.quality !== 'stable';
		const newChatsOpenInEditor = ChatContextKeys.chatViewNewChatsOpenInEditor.bindTo(this._contextKeyService);
		this._register(toDisposable(() => newChatsOpenInEditor.reset()));
		this._register(autorun(reader => {
			const opensInEditor = openComposerInEditor && editorArea.read(reader);
			newChatsOpenInEditor.set(opensInEditor);
			if (opensInEditor) {
				reader.store.add(this._chatViewHostService.register({ chatsOpenElsewhere: true, newChatsOpenInEditor: true }));
			}
		}));
		// The chat of the active chat editor, with its session
		const activeEditor = observableFromEvent(this, this._editorService.onDidActiveEditorChange, () => this._editorService.activeEditor);
		const sessionsChanged = observableSignalFromEvent(this, this._sessionsManagementService.onDidChangeSession);
		const editorChat = derived(this, reader => {
			const editor = activeEditor.read(reader);
			const resource = editor instanceof ChatEditorInput ? editor.sessionResource : undefined;
			sessionsChanged.read(reader);
			return resource && this._sessionsManagementService.getSessionForChatResource(resource);
		});
		this._register(autorun(reader => {
			// Not over the presenter of the chat part, which the Agents viewlet enables: its chats open there
			if (editorArea.read(reader)) {
				reader.store.add(presenterService.registerPresenter(instantiationService.createInstance(EditorAreaSessionsPresenter, editorChat, openComposerInEditor)));
				// The window shows the chat of the active chat editor, in place of the chat of the Chat view while there is one
				const shown = derived(this, reader => {
					const chat = editorChat.read(reader);
					if (chat) {
						return chat;
					}
					const shownSession = this._chatViewHostService.shownSession.read(reader);
					sessionsChanged.read(reader);
					return shownSession && this._sessionsManagementService.getSessionForChatResource(shownSession.resource);
				});
				reader.store.add(this._shownChatService.bind(shown, { override: true, priority: 1 }));
				if (!openComposerInEditor) {
					reader.store.add(runOnChange(this._chatViewHostService.shownSession, shownSession => {
						if (shownSession?.reason === 'commit' && !isUntitledChatSession(shownSession.resource) && this._chatViewHostService.chatViewHosts.read(undefined)) {
							this._chatWidgetService.openSession(shownSession.resource, ACTIVE_GROUP, { pinned: true }).catch(onUnexpectedError);
						}
					}));
				}
				// A chat that shows in an editor is read, as one that shows in the Chat view is
				const readMarker = new ShownChatReadMarker(this._sessionsManagementService, extUri);
				reader.store.add(autorun(reader => {
					const chat = editorChat.read(reader);
					if (chat) {
						readMarker.update(chat.session, chat.chat, reader);
					} else {
						readMarker.reset();
					}
				}));
			}
		}));
		this._register(this._chatPartService.enable({ anchorViewId: ChatViewId, anchorPriority: CHAT_VIEW_ANCHOR_PRIORITY, enabled }));
		// The sessions that the chat part shows are known while the Chat view lists them
		this._register(autorun(reader => {
			if (enabled.read(reader)) {
				reader.store.add(sessionsRuntime.enable({ viewIds: [ChatViewId] }));
			}
		}));
		const chatsOpenElsewhere = derived(this, reader => {
			const setting = openChatIn.read(reader);
			return (setting === ChatViewSessionsOpenChatIn.ChatArea || (!openComposerInEditor && setting === ChatViewSessionsOpenChatIn.EditorArea)) && sideBySide.read(reader) && chatAvailable.read(reader);
		});
		this._register(autorun(reader => {
			if (chatsOpenElsewhere.read(reader) || (openComposerInEditor && editorArea.read(reader))) {
				reader.store.add(this._localChatAvailabilityService.hide());
			}
		}));
		this._register(autorun(reader => {
			if (chatsOpenElsewhere.read(reader)) {
				reader.store.add(this._chatViewHostService.register({ chatsOpenElsewhere: true }));
			}
		}));

		// Capture each source while it still owns the chat; the editor presenter can replace the shown-chat binding as the chat part turns off.
		let chatViewShown: URI | undefined;
		let chatPartShown: IEditorWindowShownChat | undefined;
		this._register(autorun(reader => {
			if (enabled.read(reader)) {
				chatPartShown = this._shownChatService.shown.read(reader);
			} else {
				chatViewShown = this._chatViewHostService.shownSession.read(reader)?.resource;
			}
		}));
		// As it is configured on or off while the window runs, the chat shown moves to the other host: not as the window starts,
		// which restores each, nor as chat itself comes or goes
		const handover = this._register(new MutableDisposable());
		const editorHandover = this._register(new MutableDisposable());
		// An editor the user asked for in or outside the mode does not open once the mode comes or goes meanwhile
		this._register(agentsModeService.onWillChange(() => editorHandover.clear()));
		// Whether chats moved to the chat part in Agents mode, such as by the mode's default of the setting. The mode's settings
		// change before it reports the change, so this reads whether the window is in the mode, not its change event
		let chatPartForAgentsMode = agentsModeService.isActive;
		// Whether the chat stayed in the chat part as the window left Agents mode
		let chatStayedForAgentsMode = false;
		// Whether the user brought up a chat in the Chat view since the window left Agents mode, such as by picking a session in
		// its sessions list, also the one it shows already, which it reports again: the mode then returns with that chat rather
		// than the one that stayed in the chat part. Only while the Chat view hosts before and after, not as the host in use
		// changes back to it, and not for a chat it restores
		let chatOpenedOutsideAgentsMode = false;
		const chatViewShownState = derivedOpts<{ hosts: boolean; shownSession: IChatViewHostShownSession | undefined }>({ owner: this, equalsFn: (a, b) => a.hosts === b.hosts && a.shownSession === b.shownSession }, reader => ({
			hosts: this._chatViewHostService.chatViewHosts.read(reader),
			shownSession: this._chatViewHostService.shownSession.read(reader),
		}));
		this._register(runOnChange(chatViewShownState, (value, previous) => {
			const reason = value.shownSession?.reason;
			if (chatStayedForAgentsMode && value.hosts && previous.hosts && value.shownSession !== previous.shownSession && (reason === 'open' || reason === 'keepFolder')) {
				chatOpenedOutsideAgentsMode = true;
			}
		}));
		const moveChat = async (toChatPart: boolean, taken: ChatHandover) => {
			const leavingAgentsMode = !toChatPart && chatPartForAgentsMode && !agentsModeService.isActive;
			const returningToAgentsMode = toChatPart && chatStayedForAgentsMode && agentsModeService.isActive;
			const chatOpenedSinceLeaving = chatOpenedOutsideAgentsMode;
			chatPartForAgentsMode = toChatPart && agentsModeService.isActive;
			chatStayedForAgentsMode = leavingAgentsMode;
			chatOpenedOutsideAgentsMode = false;
			// Leaving Agents mode, the chat stays in the chat part, which shows it as the mode returns: the Chat view taking it
			// would open the secondary side bar that the mode hides as it leaves. So would a move into the chat part that is
			// still on its way, as the window leaves the mode right after it entered it
			if (leavingAgentsMode) {
				handover.clear();
				return;
			}
			if (!this._contextKeyService.contextMatchesRules(available)) {
				return;
			}
			// Returning to Agents mode, the chat part shows again the chat that stayed in it, not the Chat view's: unless it no longer
			// has one, or the user brought up the Chat view's chat since the window left the mode
			const chat: ChatHandover = returningToAgentsMode && !chatOpenedSinceLeaving && this._chatPartService.hasChat() ? { kind: 'stayed' } : taken;
			// A later move supersedes this one
			const cts = new CancellationTokenSource();
			handover.value = toDisposable(() => cts.dispose(true));
			await this._handOver(chat, toChatPart, cts.token);
		};
		// One state of both, so that a change of the mode is handled after the change of the setting it comes with, however late
		// the setting turned on: the window can also enter or leave the mode with the setting as the user configured it, which then
		// does not change, so the chats stay where they are, and what the window did in or for the mode no longer applies
		const state = derivedOpts<{ configured: boolean; agentsMode: boolean; editorArea: boolean }>({ owner: this, equalsFn: structuralEquals }, reader => ({
			configured: configured.read(reader),
			agentsMode: agentsMode.read(reader),
			editorArea: productService.quality !== 'stable' && openChatIn.read(reader) === ChatViewSessionsOpenChatIn.EditorArea,
		}));
		this._register(runOnChange(state, (value, previous) => {
			const fromChatPart = previous.configured && !value.configured;
			// Only as the user changes the setting, such as with Show Chat In, also in the mode: not as the mode comes or goes with its
			// settings, which change before the mode reports the change
			const inAgentsMode = agentsModeService.isActive;
			const modeUnchanged = value.agentsMode === inAgentsMode && previous.agentsMode === inAgentsMode;
			const toEditorArea = value.editorArea && !previous.editorArea && modeUnchanged && (fromChatPart || !this._chatPartService.enabled.get());
			const taken = fromChatPart ? this._takeFromChatPart(toEditorArea ? chatPartShown : this._shownChatService.shown.get())
				: value.configured && !previous.configured ? this._takeFromChatView(chatViewShown) : undefined;
			const chatPartMove = taken && moveChat(value.configured, taken);
			if (previous.editorArea && (!value.editorArea || value.agentsMode)) {
				editorHandover.clear();
			}
			const editorResource = toEditorArea && chatAvailable.get() ? (fromChatPart ? (taken?.kind === 'session' ? taken.resource : undefined) : chatViewShown) : undefined;
			const move = async () => {
				if (!editorResource) {
					await chatPartMove;
					return;
				}
				const cts = new CancellationTokenSource();
				editorHandover.value = toDisposable(() => cts.dispose(true));
				await chatPartMove;
				if (!cts.token.isCancellationRequested && chatAvailable.get()) {
					await this._moveToEditorArea(editorResource, cts.token);
				}
			};
			move().catch(error => {
				if (!isCancellationError(error)) {
					onUnexpectedError(error);
				}
			});
			if (value.agentsMode !== previous.agentsMode) {
				chatPartForAgentsMode = value.agentsMode && value.configured;
				if (value.agentsMode) {
					chatStayedForAgentsMode = false;
					chatOpenedOutsideAgentsMode = false;
				}
			}
		}));
		this._hideMaximizeWhileSessionsOnly();
		this._focusEditorAreaAsChatPartHides(editorArea);
	}

	/**
	 * As the chat part hides for Editor Area while it has focus, the editor area takes the focus, as it does as the window
	 * leaves Agents mode: the chat part, which is an editor part, would otherwise stay the active one, and the chats that
	 * open in the active group, such as the one that moves and those of New, would open in it, out of sight.
	 */
	private _focusEditorAreaAsChatPartHides(editorArea: IObservable<boolean>): void {
		// Where the chat part filled the editor area's place, the editor area shows again only after the chat part hid, which
		// it can report more than once, the focus gone from it by then
		let focusOnceEditorAreaShows = false;
		this._register(this._layoutService.onDidChangePartVisibility(({ partId, visible }) => {
			if (partId === Parts.CHAT_PART) {
				if (visible) {
					focusOnceEditorAreaShows = false;
				} else if (editorArea.get() && this._layoutService.hasFocus(Parts.CHAT_PART)) {
					focusOnceEditorAreaShows = true;
				}
			} else if (partId !== Parts.EDITOR_PART || !visible) {
				return;
			}
			if (!focusOnceEditorAreaShows || !this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
				return;
			}
			focusOnceEditorAreaShows = false;
			// Not once the focus moved on to another part meanwhile
			const focusMovedOn = [Parts.SIDEBAR_PART, Parts.PANEL_PART, Parts.AUXILIARYBAR_PART].some(part => this._layoutService.hasFocus(part));
			if (editorArea.get() && !focusMovedOn) {
				this._editorGroupsService.mainPart.activeGroup.focus();
			}
		}));
	}

	private async _moveToEditorArea(resource: URI, token: CancellationToken): Promise<void> {
		if (isUntitledChatSession(resource) || getChatSessionType(resource) === localChatSessionType) {
			return;
		}
		await waitForState(this._chatViewHostService.replaced, replaced => !replaced, undefined, token);
		if (token.isCancellationRequested || this._chatPartService.enabled.get() || !this._chatViewHostService.chatViewHosts.get()
			|| !isEqual(this._chatViewHostService.shownSession.get()?.resource, resource)) {
			return;
		}
		await this._chatWidgetService.openSession(resource, ACTIVE_GROUP, {
			pinned: true,
			// When moving from the view, let the widget service detach it first and then reveal an existing editor.
			revealIfOpened: shouldRevealSessionEditor(this._chatWidgetService, resource) || undefined,
		}, token);
	}

	/**
	 * What the Chat view shows, to show in the chat part: its session, or the input of its new chat. A local chat, which the
	 * chat part does not show, gives way to a new chat of the chat part, which takes the input typed in it.
	 */
	private _takeFromChatView(resource: URI | undefined): ChatHandover {
		if (!resource) {
			return { kind: 'none' };
		}
		if (getChatSessionType(resource) === localChatSessionType) {
			return { kind: 'local', then: this._takeDraft(this._chatWidgetService.getWidgetBySessionResource(resource)) };
		}
		return isUntitledChatSession(resource) ? this._takeDraft(this._chatWidgetService.getWidgetBySessionResource(resource)) : { kind: 'session', resource };
	}

	/** What the chat part shows, to show in the Chat view: its session, or the input of its new session. */
	private _takeFromChatPart(shown: IEditorWindowShownChat | undefined): ChatHandover {
		if (!shown) {
			return { kind: 'none' };
		}
		return isSessionCreated(shown.session) ? { kind: 'session', resource: shown.chat.resource } : this._takeDraft(this._chatWidgetService.getWidgetBySessionResource(shown.chat.resource));
	}

	private _takeDraft(widget: IChatWidget | undefined): ChatDraftHandover {
		return { kind: 'draft', source: widget, sourceResource: widget?.viewModel?.sessionResource, input: widget?.getInput() ?? '', attachments: [...widget?.attachmentModel.attachments ?? []] };
	}

	/**
	 * Shows what `handover` took in the other host, once that host is in use: its session, unless it shows it already, which
	 * a session taken from the chat part then leaves once the Chat view shows it; else a new chat there, with the input it
	 * took, which leaves its source only once the new chat holds it. Never in the host it took it from, nor after a later
	 * request, such as an open by the user; over the input of the new chat only as the chat part's composer parks it. A local chat leaves the Chat view only while local
	 * chats are hidden: the chat part's new chat then takes the Chat view, which shows only its sessions, and the local chat
	 * stays in its history.
	 */
	private async _handOver(handover: ChatHandover, toChatPart: boolean, token: CancellationToken): Promise<void> {
		await waitForState(this._chatViewHostService.replaced, replaced => replaced === toChatPart, undefined, token);
		if (token.isCancellationRequested) {
			return;
		}
		if (handover.kind === 'stayed') {
			await this._chatViewHostService.reveal(true);
			return;
		}
		if (handover.kind === 'local') {
			if (!this._localChatAvailabilityService.hidden.get()) {
				return;
			}
			handover = handover.then;
		}
		if (handover.kind === 'session') {
			// The seam shows what the host in use shows: the target's
			if (!isEqual(this._chatViewHostService.shownSession.get()?.resource, handover.resource)) {
				await this._chatViewHostService.openSession(handover.resource, { preserveFocus: true });
			}
			// The chat part keeps its other chats, for as it turns on again, but not the one the Chat view shows now: only once
			// it does, not when it failed to open it, or a later request showed another chat
			if (!toChatPart && !token.isCancellationRequested && this._chatViewHostService.chatViewHosts.get() && isEqual(this._chatViewHostService.shownSession.get()?.resource, handover.resource)) {
				await this._chatPartService.closeChat(handover.resource);
			}
			return;
		}
		// What the user asks for meanwhile, such as an open, supersedes the move: the new chat it starts is the only request
		let requests = this._chatViewHostService.requests.get() + 1;
		// Only the chat part's own new chat as it turns on, never the Chat view's in its place; the Chat view's own as it turns off
		if (!await this._chatViewHostService.newChat(undefined, { ownChat: !toChatPart, preserveFocus: true }) || token.isCancellationRequested || this._chatViewHostService.requests.get() !== requests) {
			return;
		}
		if (handover.kind !== 'draft' || (!handover.input && !handover.attachments.length)) {
			return;
		}
		requests++;
		const target = await this._chatViewHostService.reveal(true);
		if (!target || target === handover.source || token.isCancellationRequested || this._chatViewHostService.requests.get() !== requests || !this._isUnchanged(handover)) {
			return;
		}
		if (target.getInput() || target.attachmentModel.attachments.length) {
			// The chat part's one unsent composer, with a draft typed before the chat part turned off: the newer one, typed in the
			// Chat view since, takes it, and the composer keeps the older one for its next new chat
			if (!toChatPart || !this._chatPartService.parkComposerInput()) {
				return;
			}
		}
		target.setInput(handover.input);
		target.attachmentModel.clearAndSetContext(...handover.attachments);
		handover.source?.setInput('');
		handover.source?.attachmentModel.clear();
	}

	/**
	 * Whether the source of `handover` still shows what it took: not once it shows another chat, or its text or attachments
	 * changed, such as an attachment that resolved meanwhile. It keeps its input then.
	 */
	private _isUnchanged(handover: ChatDraftHandover): boolean {
		const source = handover.source;
		if (!source) {
			return true;
		}
		const attachments = source.attachmentModel.attachments;
		return isEqual(source.viewModel?.sessionResource, handover.sourceResource) && source.getInput() === handover.input
			&& attachments.length === handover.attachments.length && attachments.every((attachment, index) => attachment === handover.attachments[index]);
	}

	/**
	 * While the Chat view shows only its sessions, as its sessions list says, the secondary side bar does not offer to
	 * maximize it.
	 */
	private _hideMaximizeWhileSessionsOnly(): void {
		const claim = this._register(new MutableDisposable());
		const activeAuxiliaryKeys = new Set([ActiveAuxiliaryContext.key]);
		const activeAuxiliary = observableFromEvent(this, Event.filter(this._contextKeyService.onDidChangeContext, e => e.affectsSome(activeAuxiliaryKeys)), () => this._contextKeyService.getContextKeyValue<string>(ActiveAuxiliaryContext.key));
		// The Chat view can live in another container than its default one
		const chatViewContainer = observableFromEvent(this, Event.filter(this._viewDescriptorService.onDidChangeContainer, e => e.views.some(view => view.id === ChatViewId)), () => this._viewDescriptorService.getViewContainerByViewId(ChatViewId)?.id);
		this._register(autorun(reader => {
			const sessionsOnly = this._chatViewHostService.sessionsOnly.read(reader);
			const container = chatViewContainer.read(reader);
			const hidden = sessionsOnly && container !== undefined && activeAuxiliary.read(reader) === container;
			if (hidden && !claim.value) {
				claim.value = this._layoutService.hideAuxiliaryBarMaximize();
			} else if (!hidden) {
				claim.clear();
			}
		}));
	}
}

registerWorkbenchContribution2(ChatViewOpenInChatPartContribution.ID, ChatViewOpenInChatPartContribution, WorkbenchPhase.BlockStartup);
