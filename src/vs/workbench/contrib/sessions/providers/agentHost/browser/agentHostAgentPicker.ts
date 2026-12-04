/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { BaseActionViewItem, IActionViewItemOptions } from '../../../../../../base/browser/ui/actionbar/actionViewItems.js';
import * as dom from '../../../../../../base/browser/dom.js';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { disposableTimeout } from '../../../../../../base/common/async.js';
import { autorun, derived, IObservable, IReader, observableFromEvent, observableSignalFromEvent } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { parseCopilotAgentSlashCommand } from '../../../../../../platform/agentHost/common/copilotAgentSlashCommand.js';
import { COPILOT_CLI_AGENT_PROVIDER_ID } from '../../../../../../platform/agentHost/common/agent.js';
import { toAgentHostChatHarness } from '../../../../../../platform/agentHost/common/agentHostChatProviders.js';
import * as nls from '../../../../../../nls.js';
import { IActionViewItemService } from '../../../../../../platform/actions/browser/actionViewItemService.js';
import { Action2, MenuId, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { agentHostAgentPickerStorageKey, resolveAgentHostAgent } from '../../../../../../platform/agentHost/common/customAgents.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope } from '../../../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution } from '../../../../../common/contributions.js';
import { IChatWidgetService } from '../../../../chat/browser/chat.js';
import { ChatSubmitRequestOutcome, IChatSubmitRequestHandlerService } from '../../../../chat/browser/chatSubmitRequestHandlerService.js';
import { registerAgentPickerSpotlight } from '../../../../chat/browser/onboarding/agentPickerSpotlight.js';
import { AgentsWindowUsage } from '../../../../chat/common/agentsWindowUsage.js';
import { ChatContextKeyExprs, ChatContextKeys } from '../../../../chat/common/actions/chatContextKeys.js';
import { ChatMode, IChatMode } from '../../../../chat/common/chatModes.js';
import { IChatService } from '../../../../chat/common/chatService/chatService.js';
import { logChangesToStateModel } from '../../../../chat/common/model/chatModel.js';
import { ChatConfiguration, ChatModeKind } from '../../../../chat/common/constants.js';
import { Menus } from '../../../browser/menus.js';
import { INewSessionComposerService } from '../../../browser/newSessionComposerService.js';
import { IAgentHostSessionsProvider, isAgentHostProvider, LOCAL_AGENT_HOST_PROVIDER_ID, REMOTE_AGENT_HOST_PROVIDER_RE } from '../../../common/agentHostSessionsProvider.js';
import { SessionProviderIdContext, IsPhoneLayoutContext, SessionActiveChatIsUntitledContext } from '../../../common/contextkeys.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { IsSessionsWindowContext } from '../../../../../common/contextkeys.js';
import { ISessionsProvidersService } from '../../../browser/sessionsProvidersService.js';
import { IChat, ISession, ISessionAgentRef, SessionStatus } from '../../../../../services/sessions/common/session.js';
import { ModePicker, ScopedModePickerModelCache } from '../../copilotChatSessions/browser/modePicker.js';
import { IFocusedSessionHostService, InSessionHostScopeContext, ISessionHost, SessionHostKind } from '../../../../../services/sessions/browser/sessionHost.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IAction } from '../../../../../../base/common/actions.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { AGENTS_PICKER_IN_ATTACH_CONTEXT_MENU_SETTING } from '../../../common/chatConstants.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { IChatContextPickService, IChatContextValueItem } from '../../../../chat/browser/attachments/chatContextPickService.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { logSettingExperimentTrigger } from '../../../../../../platform/telemetry/common/experimentTrigger.js';
import { getAgentHostAgentPickerState, setAgentHostAgent } from './agentHostAgentSelection.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { KeyCode, KeyMod } from '../../../../../../base/common/keyCodes.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../../../../platform/keybinding/common/keybindingsRegistry.js';

const IsActiveSessionAgentHost = ContextKeyExpr.or(
	ContextKeyExpr.equals(SessionProviderIdContext.key, LOCAL_AGENT_HOST_PROVIDER_ID),
	ContextKeyExpr.regex(SessionProviderIdContext.key, REMOTE_AGENT_HOST_PROVIDER_RE),
);

/** Session-starting Agents Window requests a user must have sent before the custom agents spotlight shows, so it does not overwhelm new users. */
const AGENT_PICKER_SPOTLIGHT_MIN_CREATED_SESSIONS = 3;

// -- Agent Host Agent Picker Action --

const AGENT_HOST_AGENT_PICKER_ACTION_ID = 'sessions.agentHost.agentPicker';
interface IAgentPickerActionContext {
	readonly anchor?: HTMLElement;
}
let openActiveAgentPicker: ((anchor?: HTMLElement) => boolean) | undefined;
/** Whether {@link openActiveAgentPicker} would find a rendered picker for the active session. */
let hasActiveAgentPicker: (() => boolean) | undefined;

export const OPEN_AGENT_HOST_AGENT_PICKER_COMMAND_ID = 'sessions.agentHost.openAgentPicker';

/**
 * Where the agent picker shortcut applies. The shared new-session composer
 * renders this picker instead of the workbench agent picker, so it owns the
 * agent picker shortcut there.
 */
export const AgentHostAgentPickerKeybindingContext = ContextKeyExpr.and(IsActiveSessionAgentHost, ChatContextKeys.inChatInput, SessionActiveChatIsUntitledContext);

/** Opens the agent picker of the active session's composer, if one is rendered. */
export function openActiveAgentHostAgentPicker(): void {
	openActiveAgentPicker?.();
}

/** What the Add Context "Agent..." pick needs from the Agents window. */
export interface IAgentContextPickDelegate {
	getActiveSession(): ISession | undefined;
	/** The chat of {@link getActiveSession} that the focused window shows. */
	getActiveChat(): IChat | undefined;
	/** Whether the Agent picker of the session and its chat can move into Add Context, in either experiment arm. */
	isEligible(session: ISession | undefined, chat: IChat | undefined): boolean;
	openPicker(anchor: HTMLElement | undefined): void;
}

/**
 * The Add Context "Agent..." pick, which opens the Agent picker while
 * {@link AGENTS_PICKER_IN_ATTACH_CONTEXT_MENU_SETTING} moves it out of the input
 * toolbar. Logs the experiment trigger for eligible sessions in every arm.
 */
export function createAgentContextPick(delegate: IAgentContextPickDelegate, configurationService: IConfigurationService, telemetryService: ITelemetryService): IChatContextValueItem {
	return {
		type: 'valuePick',
		label: nls.localize('agentHostAgentPicker.context', "Agent..."),
		icon: Codicon.agent,
		ordinal: 1000,
		isEnabled: widget => {
			const session = delegate.getActiveSession();
			if (!delegate.isEligible(session, delegate.getActiveChat())) {
				return false;
			}
			logSettingExperimentTrigger(telemetryService, AGENTS_PICKER_IN_ATTACH_CONTEXT_MENU_SETTING);
			return configurationService.getValue<boolean>(AGENTS_PICKER_IN_ATTACH_CONTEXT_MENU_SETTING)
				&& widget.viewModel?.sessionResource.toString() === delegate.getActiveChat()?.resource.toString();
		},
		asAttachment: async widget => {
			delegate.openPicker(widget.inputPart.attachContextButtonElement ?? widget.inputPart.inputToolbarElement);
			return undefined;
		},
	};
}

/** Whether `chat` runs a custom agent rather than the default one. */
export function isCustomAgentSelected(chat: Pick<IChat, 'mode'> | undefined, reader?: IReader): boolean {
	const modeId = chat?.mode.read(reader)?.id;
	return !!modeId && modeId !== ChatMode.Agent.id;
}

export class AgentHostAgentPickerAction extends Action2 {
	constructor() {
		super({
			id: AGENT_HOST_AGENT_PICKER_ACTION_ID,
			title: nls.localize2('agentHostAgentPicker', "Agent"),
			f1: false,
			menu: [{
				id: Menus.NewSessionControl,
				group: 'navigation',
				order: -1,
				when: ContextKeyExpr.and(
					ChatContextKeys.enabled, IsActiveSessionAgentHost, IsPhoneLayoutContext.negate(), ChatContextKeys.inAutomationsDialog.negate(),
				),
			}, {
				id: Menus.AutomationsDialogInputToolbar,
				group: 'navigation',
				order: -1,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeys.inAutomationsDialog, IsActiveSessionAgentHost, IsPhoneLayoutContext.negate()),
			}, {
				// Running-session input bar — only inside the dedicated
				// Agents Window. The regular VS Code chat editor uses the
				// built-in mode picker for Agent Host custom agents.
				id: MenuId.ChatInput,
				group: 'navigation',
				order: 0,
				// Hide the agent picker while a delegation (continue in) target is pending.
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeyExprs.isAgentHostSession, IsSessionsWindowContext, InSessionHostScopeContext, IsPhoneLayoutContext.negate(), ChatContextKeys.hasPendingDelegationTarget.negate()),
			}],
		});
	}
	override run(_accessor: unknown, context?: IAgentPickerActionContext): void {
		openActiveAgentPicker?.(context?.anchor);
	}
}

export class AgentHostModePickerActionViewItem extends BaseActionViewItem {
	private compact = false;

	constructor(
		private readonly picker: ModePicker,
		private readonly pickerInAttachContext: IObservable<boolean>,
		disposable: IDisposable,
		private readonly focusInput: () => void,
	) {
		super(undefined, { id: '', label: '', enabled: true, class: undefined, tooltip: '', run: () => { } });
		this._register(disposable);
	}

	override render(container: HTMLElement): void {
		this.element = container;
		container.classList.add('chat-input-picker-item', 'chat-agent-picker-item');
		container.classList.toggle('compact-picker', this.compact);
		this.picker.render(container);
		this._register(autorun(reader => {
			const hidden = this.pickerInAttachContext.read(reader);
			if (hidden && dom.isAncestorOfActiveElement(container)) {
				this.focusInput();
			}
			container.hidden = hidden;
			container.inert = hidden;
			if (hidden) {
				dom.hide(container);
			} else {
				dom.show(container);
			}
		}));
	}

	showPicker(anchor?: HTMLElement): void {
		this.picker.showPicker(anchor);
	}

	isCompact(): boolean {
		return this.compact;
	}

	setCompact(compact: boolean): void {
		this.compact = compact;
		this.element?.classList.toggle('compact-picker', compact);
	}

	override dispose(): void {
		this.picker.dispose();
		super.dispose();
	}
}

export class AgentHostAgentPickerContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.contrib.agentHostAgentPicker';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IFocusedSessionHostService focusedSessionHostService: IFocusedSessionHostService,
		@ISessionsProvidersService sessionsProvidersService: ISessionsProvidersService,
		@IChatService private readonly chatService: IChatService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChatContextPickService chatContextPickService: IChatContextPickService,
		@ITelemetryService telemetryService: ITelemetryService,
		@INewSessionComposerService private readonly newSessionComposerService: INewSessionComposerService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IProductService productService: IProductService,
		@IChatSubmitRequestHandlerService submitHandlers: IChatSubmitRequestHandlerService,
		@ISessionsManagementService sessionsManagement: ISessionsManagementService,
		@INotificationService notifications: INotificationService,
	) {
		super();
		this._register(submitHandlers.register({
			id: AgentHostAgentPickerContribution.ID,
			tryHandle: async ({ sessionResource, input: query, sessionId }) => {
				// `/agent <name>` is a host command; only a bare `/agent` opens this picker.
				const opensPicker = parseCopilotAgentSlashCommand(query)?.trim() === '';
				const focused = opensPicker ? focusedSessionHostService.focusedHost.get() : undefined;
				const focusedSession = focused?.session.get();
				const focusedChat = focused?.chat.get();
				const ownsFocusedChat = isEqual(focusedChat?.resource ?? focusedSession?.resource, sessionResource);
				const target = sessionsManagement.getSessionForChatResource(sessionResource) ?? (
					focusedSession?.sessionId === sessionId && focusedSession && ownsFocusedChat
						? { session: focusedSession, chat: focusedChat ?? focusedSession.mainChat.get() } : undefined
				);
				const session = target?.session;
				const provider = this._getProvider(session, sessionsProvidersService);
				if (opensPicker && session && provider?.id === LOCAL_AGENT_HOST_PROVIDER_ID
					&& (target.chat.harness ?? session.harness) === toAgentHostChatHarness(COPILOT_CLI_AGENT_PROVIDER_ID)
					&& contextKeyService.getContextKeyValue<boolean>(ChatContextKeys.enabled.key) !== false) {
					if (configurationService.getValue<boolean>(ChatConfiguration.AgentEnabled) === false) {
						notifications.warn(nls.localize('agentHostAgentPicker.disabled', "Agent mode is disabled."));
						return { outcome: ChatSubmitRequestOutcome.Cancelled };
					}
					if (!ownsFocusedChat || !hasActiveAgentPicker?.()) {
						notifications.warn(nls.localize('agentHostAgentPicker.unavailable', "The agent picker isn't available in this chat."));
						return { outcome: ChatSubmitRequestOutcome.Cancelled };
					}
					// Opened once the composer has cleared the handled command: clearing it would close the picker.
					disposableTimeout(() => openActiveAgentPicker?.(configurationService.getValue<boolean>(AGENTS_PICKER_IN_ATTACH_CONTEXT_MENU_SETTING)
						? this.chatWidgetService.getWidgetBySessionResource(sessionResource)?.inputPart.attachContextButtonElement : undefined), 0, this._store);
					return true;
				}
				if (!session || !provider || session.status.get() === SessionStatus.Untitled) {
					return false;
				}
				const selected = this.chatService.getSession(sessionResource)?.inputModel.state.get()?.mode.id ?? target?.chat.mode.get()?.id;
				if (!selected || selected === ChatMode.Agent.id || selected === ChatMode.Ask.id || selected === ChatMode.Edit.id) {
					return false;
				}
				const input = this.chatWidgetService.getWidgetBySessionResource(sessionResource)?.input;
				if (provider.resolveCustomAgent?.(session.sessionId, selected) && (!input || input.currentModeObs.get().id === selected)) {
					return false;
				}
				notifications.warn(nls.localize('agentHostAgentPicker.unavailableOnSend', "The selected custom agent is unavailable. Try sending again or choose another agent."));
				return { outcome: ChatSubmitRequestOutcome.Cancelled };
			},
		}));
		let settingAgentInternally = false;
		const configurationChanged = observableSignalFromEvent(this, configurationService.onDidChangeConfiguration);
		const isEligible = (session: ISession | undefined, chat: IChat | undefined): boolean => {
			if (!session || contextKeyService.getContextKeyValue<boolean>(IsPhoneLayoutContext.key) || !this._getProvider(session, sessionsProvidersService)) {
				return false;
			}
			return !isCustomAgentSelected(chat);
		};
		const shouldHidePicker = (chat: IChat | undefined, reader: IReader): boolean => configurationService.getValue<boolean>(AGENTS_PICKER_IN_ATTACH_CONTEXT_MENU_SETTING)
			&& !isCustomAgentSelected(chat, reader);

		if (environmentService.isSessionsWindow) {
			const usage = new AgentsWindowUsage(storageService);
			const hasEnoughRequests = observableFromEvent(this, usage.onDidChangeCreatedSessionCount(this._store), () => usage.createdSessionCount >= AGENT_PICKER_SPOTLIGHT_MIN_CREATED_SESSIONS);
			const widgetsChanged = observableSignalFromEvent(this, Event.any(
				chatWidgetService.onDidAddWidget,
				chatWidgetService.onDidRemoveWidget,
				chatWidgetService.onDidChangeWidgetVisibility,
				chatWidgetService.onDidChangeFocusedSession,
				Event.filter(contextKeyService.onDidChangeContext, event => event.affectsSome(new Set([IsPhoneLayoutContext.key]))),
			));
			this._register(registerAgentPickerSpotlight(derived(this, reader => {
				widgetsChanged.read(reader);
				configurationChanged.read(reader);
				if (!hasEnoughRequests.read(reader)) {
					return [];
				}
				const host = focusedSessionHostService.focusedHost.read(reader);
				const session = host.session.read(reader);
				const chat = host.chat.read(reader);
				if (!shouldHidePicker(chat, reader) || host.kind === SessionHostKind.AutomationDialog || !isEligible(session, chat)) {
					return [];
				}
				const widget = chat && chatWidgetService.getWidgetBySessionResource(chat.resource);
				return widget?.visible ? [widget] : [];
			}), productService, storageService));
		}

		const renderedPickers = new Set<{ readonly session: IObservable<ISession | undefined>; readonly item: AgentHostModePickerActionViewItem }>();
		const findActivePicker = () => {
			const activeSession = focusedSessionHostService.focusedHost.get().session.get();
			return [...renderedPickers].find(candidate => candidate.session.get()?.resource.toString() === activeSession?.resource.toString());
		};
		openActiveAgentPicker = anchor => {
			const rendered = findActivePicker();
			rendered?.item.showPicker(anchor);
			return rendered !== undefined;
		};
		hasActiveAgentPicker = () => findActivePicker() !== undefined;
		this._register({
			dispose: () => {
				openActiveAgentPicker = undefined;
				hasActiveAgentPicker = undefined;
			}
		});

		this._register(chatContextPickService.registerChatContextItem(createAgentContextPick({
			getActiveSession: () => focusedSessionHostService.focusedHost.get().session.get(),
			getActiveChat: () => focusedSessionHostService.focusedHost.get().chat.get(),
			isEligible,
			openPicker: anchor => openActiveAgentPicker?.(anchor),
		}, configurationService, telemetryService)));
		const modePickerModels = this._register(new ScopedModePickerModelCache(session => {
			const provider = sessionsProvidersService.getProvider(session.providerId, session.sessionId);
			return !!provider && isAgentHostProvider(provider);
		}));

		const initAgentFromActiveSession = () => {
			const host = focusedSessionHostService.focusedHost.get();
			const session = host.session.get();
			this._initAgent(session, host.chat.get()?.mode.get()?.id, session?.status.get() === SessionStatus.Untitled, sessionsProvidersService, () => settingAgentInternally = true, () => settingAgentInternally = false);
		};
		const syncChatInputModeFromActiveSession = () => {
			const host = focusedSessionHostService.focusedHost.get();
			const session = host.session.get();
			this._syncChatInputMode(session, host.chat.get(), session?.status.get() === SessionStatus.Untitled, sessionsProvidersService);
		};

		this._register(autorun(reader => {
			const host = focusedSessionHostService.focusedHost.read(reader);
			const session = host.session.read(reader);
			const chat = host.chat.read(reader);
			const selectedAgentUri = chat?.mode.read(reader)?.id;

			const isUntitled = session?.status.read(reader) === SessionStatus.Untitled;
			this._syncChatInputMode(session, chat, isUntitled, sessionsProvidersService);
			this._initAgent(session, selectedAgentUri, isUntitled, sessionsProvidersService, () => settingAgentInternally = true, () => settingAgentInternally = false);
		}));
		this._register(this.chatWidgetService.onDidAddWidget(() => {
			syncChatInputModeFromActiveSession();
		}));
		this._register(this.chatWidgetService.onDidChangeFocusedSession(() => {
			syncChatInputModeFromActiveSession();
		}));

		const customAgentsListener = this._register(new MutableDisposable());
		this._register(autorun(reader => {
			const session = focusedSessionHostService.focusedHost.read(reader).session.read(reader);
			const provider = this._getProvider(session, sessionsProvidersService);
			customAgentsListener.value = provider?.onDidChangeCustomAgents(() => {
				if (!settingAgentInternally) {
					initAgentFromActiveSession();
				}
			});
		}));

		const createFactory = (hideWhenMoved: boolean) => (_action: IAction, _options: IActionViewItemOptions, scopedInstantiationService: IInstantiationService) => {
			const host = scopedInstantiationService.invokeFunction(accessor => accessor.get(ISessionHost));
			const session = host.session;
			const disposableStore = new DisposableStore();
			const modePickerModel = disposableStore.add(modePickerModels.acquire(host, scopedInstantiationService));
			const picker = scopedInstantiationService.createInstance(ModePicker, modePickerModel.model, host);
			const pickerInAttachContext = derived(reader => {
				configurationChanged.read(reader);
				return hideWhenMoved && shouldHidePicker(host.chat.read(reader), reader);
			});

			disposableStore.add(picker.onDidSelect(mode => {
				this._selectMode(mode, session.get(), sessionsProvidersService);
			}));
			const item = scopedInstantiationService.createInstance(AgentHostModePickerActionViewItem, picker, pickerInAttachContext, disposableStore, () => {
				const resource = host.chat.get()?.resource;
				if (resource) {
					this.chatWidgetService.getWidgetBySessionResource(resource)?.focusInput();
				}
			});
			const renderedPicker = { session, item };
			renderedPickers.add(renderedPicker);
			disposableStore.add({ dispose: () => renderedPickers.delete(renderedPicker) });
			return item;
		};

		this._register(actionViewItemService.register(Menus.NewSessionChatInputToolbar, AGENT_HOST_AGENT_PICKER_ACTION_ID, createFactory(true)));
		this._register(actionViewItemService.register(Menus.NewSessionControl, AGENT_HOST_AGENT_PICKER_ACTION_ID, createFactory(true)));
		this._register(actionViewItemService.register(Menus.AutomationsDialogInputToolbar, AGENT_HOST_AGENT_PICKER_ACTION_ID, createFactory(false)));
		// The chat input's menu is the workbench's: its item shows only in session host scopes (InSessionHostScopeContext).
		this._register(actionViewItemService.register(MenuId.ChatInput, AGENT_HOST_AGENT_PICKER_ACTION_ID, createFactory(true)));
	}

	private _getProvider(session: ISession | undefined, sessionsProvidersService: ISessionsProvidersService): IAgentHostSessionsProvider | undefined {
		if (!session) {
			return undefined;
		}
		const provider = sessionsProvidersService.getProvider(session.providerId, session.sessionId);
		return provider && isAgentHostProvider(provider) ? provider : undefined;
	}

	private _syncChatInputMode(session: ISession | undefined, chat: IChat | undefined, isUntitled: boolean, sessionsProvidersService: ISessionsProvidersService): void {
		if (!session || !this._getProvider(session, sessionsProvidersService)) {
			return;
		}
		const resource = chat?.resource ?? session.resource;
		const inputModel = this.chatService.getSession(resource)?.inputModel;
		const selectedAgentUri = chat?.mode.get()?.id;
		if (inputModel) {
			const currentMode = inputModel.state.get()?.mode;
			// Carry a picked agent through the first send, but never clear a committed draft from the picker.
			const canSeedCustomAgent = !currentMode || currentMode.id === ChatMode.Agent.id;
			const modeId = isUntitled ? selectedAgentUri ?? ChatMode.Agent.id : canSeedCustomAgent ? selectedAgentUri : undefined;
			if (modeId && (currentMode?.id !== modeId || currentMode.kind !== ChatModeKind.Agent)) {
				inputModel.setState({ mode: { id: modeId, kind: ChatModeKind.Agent } });
			}
		}

		const widget = this.chatWidgetService.getWidgetBySessionResource(resource);
		const input = widget?.input;
		if (!widget || !input) {
			return;
		}

		const getModeId = () => this.chatService.getSession(resource)?.inputModel.state.get()?.mode.id ?? chat?.mode.get()?.id ?? ChatMode.Agent.id;
		if (input.currentModeObs.get().id === getModeId()) {
			return;
		}

		const apply = async () => {
			await input.currentChatModesObs.get().waitForPendingUpdates();
			if (this._store.isDisposed || widget.input !== input || !isEqual(widget.viewModel?.model.sessionResource, resource)) {
				return;
			}

			const modeId = getModeId();
			if (input.currentModeObs.get().id === modeId) {
				return;
			}
			const mode = input.currentChatModesObs.get().findModeById(modeId);
			if (!mode) {
				return;
			}

			const inputModel = this.chatService.getSession(resource)?.inputModel;
			logChangesToStateModel(inputModel, `[AGPK] _syncChatInputMode -> widget.input.setChatMode(${modeId}) for ${resource.toString()}`, undefined, inputModel?.state.get(), this.logService);
			input.setChatMode(modeId, false);
		};

		apply().catch(err => this.logService.error('[AgentHostAgentPickerProbe] sync visible chat input mode failed', err));
	}

	/** Seeds new sessions only; a restored chat can advertise its saved selection before its plugin is republished. */
	private _initAgent(
		session: ISession | undefined,
		selectedAgentUri: string | undefined,
		isUntitled: boolean,
		sessionsProvidersService: ISessionsProvidersService,
		beginInternalSet: () => void,
		endInternalSet: () => void,
	): void {
		const provider = this._getProvider(session, sessionsProvidersService);
		if (!session || !provider || !isUntitled || selectedAgentUri) {
			return;
		}

		const { agents, toPickerUri } = getAgentHostAgentPickerState(session.sessionId, provider);
		const storedUri = this.storageService.get(agentHostAgentPickerStorageKey(session.resource.scheme), StorageScope.PROFILE);
		const resolved = resolveAgentHostAgent(agents, undefined, toPickerUri(storedUri));

		if (resolved) {
			beginInternalSet();
			try {
				provider.setAgent?.(session.sessionId, { uri: resolved.uri, name: resolved.name });
			} finally {
				endInternalSet();
			}
		}
	}

	private _selectMode(mode: IChatMode, session: ISession | undefined, sessionsProvidersService: ISessionsProvidersService): void {
		if (!session) {
			return;
		}
		const provider = sessionsProvidersService.getProvider(session.providerId, session.sessionId);
		if (!provider || !isAgentHostProvider(provider)) {
			return;
		}
		const agent = mode.id === ChatMode.Agent.id ? undefined : { uri: mode.id, name: mode.name.get() };
		// Before the agent changes: what hosts the session's composer takes it as the user's choice.
		this.newSessionComposerService.notifyUserAgentSelection({ sessionId: session.sessionId, agent });
		this._setAgent(session, provider, agent);
	}

	private _setAgent(session: ISession, provider: IAgentHostSessionsProvider, agent: ISessionAgentRef | undefined): void {
		setAgentHostAgent(session, provider, agent, this.storageService);
	}
}

/**
 * Registers the agent picker of agent host sessions and its keybinding, until the returned disposable is disposed.
 *
 * Call it once per window, from the one module or contribution that owns these registrations: its registrations are
 * global, and registering them twice throws or duplicates them.
 */
export function registerAgentHostAgentPickerActions(): IDisposable {
	const store = new DisposableStore();

	store.add(KeybindingsRegistry.registerCommandAndKeybindingRule({
		id: OPEN_AGENT_HOST_AGENT_PICKER_COMMAND_ID,
		weight: KeybindingWeight.EditorContrib + 1,
		when: ContextKeyExpr.and(ChatContextKeys.enabled, AgentHostAgentPickerKeybindingContext),
		primary: KeyMod.CtrlCmd | KeyCode.Period,
		handler: () => openActiveAgentHostAgentPicker(),
	}));

	store.add(registerAction2(AgentHostAgentPickerAction));

	return store;
}
