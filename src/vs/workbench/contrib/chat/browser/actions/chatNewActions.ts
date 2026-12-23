/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { ServicesAccessor } from '../../../../../editor/browser/editorExtensions.js';
import { localize, localize2 } from '../../../../../nls.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { FocusedViewContext, IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { ChatContextKeyExprs, ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { IChatEditingSession } from '../../common/editing/chatEditingService.js';
import { IChatService } from '../../common/chatService/chatService.js';
import { ChatAgentLocation, ChatModeKind } from '../../common/constants.js';
import { ChatViewId, IChatWidgetService, unwrapChatContextMenuActionContext } from '../chat.js';
import { IVoiceSessionController } from '../voiceClient/voiceSessionController.js';
import { ChatViewPane } from '../widgetHosts/viewPane/chatViewPane.js';
import { EditingSessionAction, EditingSessionActionContext, getEditingSessionContext } from '../chatEditing/chatEditingActions.js';
import { ACTION_ID_NEW_CHAT, ACTION_ID_NEW_EDIT_SESSION, ACTION_ID_OPEN_CHAT, CHAT_CATEGORY, clearChatSessionPreservingType, handleCurrentEditingSession } from './chatActions.js';
import { isChatViewTitleActionContext } from '../../common/actions/chatActions.js';
import { IChatViewHostService } from '../chatViewHost.js';
import { clearChatEditor } from './chatClear.js';
import { AgentSessionProviders, AgentSessionsViewerOrientation } from '../agentSessions/agentSessions.js';

export interface INewEditSessionActionContext {

	/**
	 * An initial prompt to write to the chat.
	 */
	inputValue?: string;

	/**
	 * Selects opening in agent mode or not. If not set, the current mode is used.
	 * This is ignored when coming from a chat view title context.
	 */
	agentMode?: boolean;

	/**
	 * Whether the inputValue is partial and should wait for further user input.
	 * If false or not set, the prompt is sent immediately.
	 */
	isPartialQuery?: boolean;
}

function isNewEditSessionActionContext(arg: unknown): arg is INewEditSessionActionContext {
	if (arg && typeof arg === 'object') {
		const obj = arg as Record<string, unknown>;
		if (obj.inputValue !== undefined && typeof obj.inputValue !== 'string') {
			return false;
		}
		if (obj.agentMode !== undefined && typeof obj.agentMode !== 'boolean') {
			return false;
		}
		if (obj.isPartialQuery !== undefined && typeof obj.isPartialQuery !== 'boolean') {
			return false;
		}
		return true;
	}
	return false;
}

export class NewChatAction extends Action2 {
	constructor() {
		super({
			id: ACTION_ID_NEW_CHAT,
			title: localize2('chat.newEdits.label', "New Chat"),
			category: CHAT_CATEGORY,
			icon: Codicon.plus,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.or(ChatContextKeys.location.isEqualTo(ChatAgentLocation.Chat), ChatContextKeys.chatViewNewChatsOpenInEditor)),
			f1: true,
			menu: [
				{
					id: MenuId.ChatContext,
					group: 'z_clear'
				},
				{
					id: MenuId.ChatNewMenu,
					group: '1_open',
					order: 1,
					when: ContextKeyExpr.and(
						ChatContextKeys.newChatButtonExperimentIcon.notEqualsTo('copilot'),
						ChatContextKeys.newChatButtonExperimentIcon.notEqualsTo('new-session'),
						ChatContextKeys.newChatButtonExperimentIcon.notEqualsTo('comment')
					)
				}
			],
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib + 1,
				primary: KeyMod.CtrlCmd | KeyCode.KeyN,
				secondary: [KeyMod.CtrlCmd | KeyCode.KeyL],
				mac: {
					primary: KeyMod.CtrlCmd | KeyCode.KeyN,
					secondary: [KeyMod.WinCtrl | KeyCode.KeyL]
				},
				when: ContextKeyExpr.or(
					ContextKeyExpr.and(ChatContextKeys.inChatSession, ChatContextKeys.inChatEditor.negate()),
					ContextKeyExpr.and(FocusedViewContext.isEqualTo(ChatViewId), ChatContextKeys.chatViewNewChatsOpenInEditor)
				)
			}
		});
	}

	async run(accessor: ServicesAccessor, ...args: unknown[]) {
		await runNewChatCommand(accessor, args);
	}
}

/** Runs New Chat, of any of its icons, with the arguments of its command. */
async function runNewChatCommand(accessor: ServicesAccessor, args: unknown[]): Promise<void> {
	const actionContext = unwrapChatContextMenuActionContext(args[0]);
	const executeCommandContext = isNewEditSessionActionContext(actionContext) ? actionContext : undefined;
	const chatViewHostService = accessor.get(IChatViewHostService);
	const instantiationService = accessor.get(IInstantiationService);

	// For the Chat view, such as from its title, a host that replaces it may start the new chat itself: once it shows, so that
	// a request that follows, such as of Run Prompt in New Chat, goes to it. Without one, New Chat runs as it always did.
	if (!actionContext || isChatViewTitleActionContext(actionContext)) {
		if (chatViewHostService.replaced.get()) {
			if (await chatViewHostService.newChat()) {
				return;
			}
		} else if (chatViewHostService.newChatsOpenInEditor.get()) {
			await accessor.get(ICommandService).executeCommand(ACTION_ID_OPEN_CHAT);
			return;
		} else if (chatViewHostService.chatsOpenElsewhere.get() && await chatViewHostService.newChat(undefined, { ownChat: true })) {
			// While the chats open elsewhere, such as in editors, the Chat view's own new chat shows its composer, also in place of one it shows
			return;
		}
	}

	// Context from toolbar or lastFocusedWidget
	await instantiationService.invokeFunction(accessor => runNewChatAction(accessor, getEditingSessionContext(accessor, [actionContext, ...args.slice(1)]), executeCommandContext));
}

export const NEW_CHAT_ICON_VARIANTS = [
	{ idSuffix: '.copilotIcon', iconValue: 'copilot', icon: Codicon.copilot },
	{ idSuffix: '.newSessionIcon', iconValue: 'new-session', icon: Codicon.newSession },
	{ idSuffix: '.commentIcon', iconValue: 'comment', icon: Codicon.comment },
] as const;

/** New Chat with the icon of `variant`, which the Chat view's title shows instead of the default one in an experiment. */
export function newChatIconVariantAction(variant: typeof NEW_CHAT_ICON_VARIANTS[number]) {
	return class extends Action2 {
		constructor() {
			super({
				id: ACTION_ID_NEW_CHAT + variant.idSuffix,
				title: localize2('chat.newEdits.label', "New Chat"),
				category: CHAT_CATEGORY,
				icon: variant.icon,
				precondition: ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.or(ChatContextKeys.location.isEqualTo(ChatAgentLocation.Chat), ChatContextKeys.chatViewNewChatsOpenInEditor)),
				f1: false,
				menu: [{
					id: MenuId.ChatNewMenu,
					group: '1_open',
					order: 1,
					when: ChatContextKeys.newChatButtonExperimentIcon.isEqualTo(variant.iconValue)
				}]
			});
		}

		async run(accessor: ServicesAccessor, ...args: unknown[]) {
			await runNewChatCommand(accessor, args);
		}
	};
}

export function registerNewChatActions() {

	// Add "New Chat" submenu to Chat view menu, unless an editor window's title shows the New menu of the shared sessions list
	MenuRegistry.appendMenuItem(MenuId.ViewTitle, {
		submenu: MenuId.ChatNewMenu,
		title: localize2('chat.newEdits.label', "New Chat"),
		icon: Codicon.plus,
		when: ContextKeyExpr.and(ContextKeyExpr.equals('view', ChatViewId), ContextKeyExpr.and(ChatContextKeys.chatViewSessionsListTitle, IsSessionsWindowContext.negate())!.negate()),
		group: 'navigation',
		order: -1,
		isSplitButton: true
	});

	registerAction2(class NewChatEditorAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chatEditor.newChat',
				title: localize2('chat.newChat.label', "New Chat"),
				icon: Codicon.plus,
				f1: false,
				precondition: ChatContextKeys.enabled,
			});
		}
		async run(accessor: ServicesAccessor, ...args: unknown[]) {
			await clearChatEditor(accessor);
		}
	});

	registerAction2(NewChatAction);

	for (const variant of NEW_CHAT_ICON_VARIANTS) {
		registerAction2(newChatIconVariantAction(variant));
	}

	CommandsRegistry.registerCommandAlias(ACTION_ID_NEW_EDIT_SESSION, ACTION_ID_NEW_CHAT);

	registerAction2(class NewLocalChatAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.newLocalChat',
				title: localize2('chat.newLocalChat.label', "New Local Chat"),
				category: CHAT_CATEGORY,
				icon: Codicon.plus,
				// The Agents view does not show local chat
				precondition: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeys.location.isEqualTo(ChatAgentLocation.Chat), ChatContextKeys.agentsViewActive.negate()),
				f1: false,
			});
		}

		async run(accessor: ServicesAccessor, ...args: unknown[]) {
			const executeCommandContext = isNewEditSessionActionContext(args[0]) ? args[0] : undefined;

			// Context from toolbar or lastFocusedWidget
			const context = getEditingSessionContext(accessor, args);

			// When no chat widget is open yet, opening the view resolves the
			// computed default provider (a non-local harness when the agent host
			// is enabled). Open the view, then explicitly start a local session:
			// `startNewLocalSession` cancels that in-flight default resolution so
			// the local request is honored without waiting for the agent host.
			if (!context?.chatWidget) {
				const view = await accessor.get(IViewsService).openView(ChatViewId, true) as ChatViewPane | null;
				await view?.startNewLocalSession();
				view?.focusInput();
				return;
			}

			await runNewChatAction(accessor, context, executeCommandContext, AgentSessionProviders.Local);
		}
	});

	MenuRegistry.appendMenuItem(MenuId.ChatViewSessionTitleNavigationToolbar, {
		command: {
			id: ACTION_ID_NEW_CHAT,
			title: localize2('chat.goBack', "Go Back"),
			icon: Codicon.arrowLeft,
		},
		when: ChatContextKeys.agentSessionsViewerOrientation.notEqualsTo(AgentSessionsViewerOrientation.SideBySide), // when sessions show side by side, no need for a back button
		group: 'navigation',
		order: 1
	});

	MenuRegistry.appendMenuItem(MenuId.ChatTitleBarMenu, {
		command: {
			id: ACTION_ID_NEW_CHAT,
			title: localize2('chat.newEdits.label', "New Chat"),
		},
		when: ChatContextKeys.enabled,
		group: 'b_new',
		order: -1,
	});

	registerAction2(class UndoChatEditInteractionAction extends EditingSessionAction {
		constructor() {
			super({
				id: 'workbench.action.chat.undoEdit',
				title: localize2('chat.undoEdit.label', "Undo Last Edit"),
				category: CHAT_CATEGORY,
				icon: Codicon.discard,
				precondition: ContextKeyExpr.and(ChatContextKeys.chatEditingCanUndo, ChatContextKeys.enabled),
				f1: true,
				menu: [{
					id: MenuId.ViewTitle,
					when: ContextKeyExpr.equals('view', ChatViewId),
					group: 'navigation',
					order: -3,
					isHiddenByDefault: true
				}]
			});
		}

		async runEditingSessionAction(accessor: ServicesAccessor, editingSession: IChatEditingSession) {
			await editingSession.undoInteraction();
		}
	});

	registerAction2(class RedoChatEditInteractionAction extends EditingSessionAction {
		constructor() {
			super({
				id: 'workbench.action.chat.redoEdit',
				title: localize2('chat.redoEdit.label', "Redo Last Edit"),
				category: CHAT_CATEGORY,
				icon: Codicon.redo,
				precondition: ContextKeyExpr.and(ChatContextKeys.chatEditingCanRedo, ChatContextKeys.enabled),
				f1: true,
				menu: [
					{
						id: MenuId.ViewTitle,
						when: ContextKeyExpr.equals('view', ChatViewId),
						group: 'navigation',
						order: -2,
						isHiddenByDefault: true
					}
				]
			});
		}

		async runEditingSessionAction(accessor: ServicesAccessor, editingSession: IChatEditingSession) {
			const chatService = accessor.get(IChatService);
			await editingSession.redoInteraction();
			chatService.getSession(editingSession.chatSessionResource)?.setCheckpoint(undefined);
		}
	});

	registerAction2(class RedoChatCheckpoints extends EditingSessionAction {
		constructor() {
			super({
				id: 'workbench.action.chat.redoEdit2',
				title: localize2('chat.redoEdit.label2', "Redo"),
				tooltip: localize2('chat.redoEdit.tooltip', "Reapply discarded workspace changes and chat"),
				category: CHAT_CATEGORY,
				precondition: ContextKeyExpr.and(ChatContextKeys.chatEditingCanRedo, ChatContextKeys.enabled),
				f1: true,
				menu: [{
					id: MenuId.ChatMessageRestoreCheckpoint,
					when: ContextKeyExpr.or(ChatContextKeys.lockedToCodingAgent.negate(), ChatContextKeyExprs.isAgentHostSession),
					group: 'navigation',
					order: -1
				}]
			});
		}

		async runEditingSessionAction(accessor: ServicesAccessor, editingSession: IChatEditingSession) {
			const widget = accessor.get(IChatWidgetService);

			while (editingSession.canRedo.get()) {
				await editingSession.redoInteraction();
			}

			const currentWidget = widget.getWidgetBySessionResource(editingSession.chatSessionResource);
			const requestText = currentWidget?.viewModel?.model.checkpoint?.message.text;

			// if the input has the same text that we just restored, clear it.
			if (currentWidget?.getInput() === requestText) {
				currentWidget?.input.setValue('', false);
			}

			currentWidget?.viewModel?.model.setCheckpoint(undefined);
			currentWidget?.focusInput();
		}
	});
}

async function runNewChatAction(
	accessor: ServicesAccessor,
	context: EditingSessionActionContext | undefined,
	executeCommandContext?: INewEditSessionActionContext,
	sessionType?: AgentSessionProviders
) {
	const accessibilityService = accessor.get(IAccessibilityService);
	const instantiationService = accessor.get(IInstantiationService);

	const { editingSession, chatWidget: widget } = context ?? {};
	if (!widget) {
		return;
	}

	const voiceSessionController = accessor.get(IVoiceSessionController);
	const voiceTarget = voiceSessionController.targetSession.get();
	const currentSession = widget.viewModel?.sessionResource;
	const dialogService = accessor.get(IDialogService);

	const model = widget.viewModel?.model;
	if (model && !(await handleCurrentEditingSession(model, undefined, dialogService))) {
		return;
	}

	await editingSession?.stop();

	// Create a new session, preserving the session type (or using the specified one)
	await instantiationService.invokeFunction(clearChatSessionPreservingType, widget, sessionType);

	const newSession = widget.viewModel?.sessionResource;
	if ((voiceSessionController.isConnected.get() || voiceSessionController.isConnecting.get())
		&& (!voiceTarget || (!!currentSession && isEqual(voiceTarget, currentSession)))
		&& newSession) {
		voiceSessionController.setTargetSession(newSession);
	}

	widget.attachmentModel.clear(true);
	widget.focusInput();

	accessibilityService.alert(localize('newChat', "New chat"));

	if (!executeCommandContext) {
		return;
	}

	if (typeof executeCommandContext.agentMode === 'boolean') {
		widget.input.setChatMode(executeCommandContext.agentMode ? ChatModeKind.Agent : ChatModeKind.Edit);
	} else if (widget.input.currentModeKind === ChatModeKind.Edit) {
		widget.input.setChatMode(ChatModeKind.Agent);
	}

	if (executeCommandContext.inputValue) {
		if (executeCommandContext.isPartialQuery) {
			widget.setInput(executeCommandContext.inputValue);
		} else {
			widget.acceptInput(executeCommandContext.inputValue);
		}
	}
}
