/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { URI } from '../../../../../base/common/uri.js';
import { ServicesAccessor } from '../../../../../editor/browser/editorExtensions.js';
import { EditorContextKeys } from '../../../../../editor/common/editorContextKeys.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { ChatRequestQueueKind, IChatService } from '../../common/chatService/chatService.js';
import { IChatSideChatService } from '../../common/chatSideChatService.js';
import { ChatConfiguration } from '../../common/constants.js';
import { isRequestVM } from '../../common/model/chatViewModel.js';
import { IChatWidget, IChatWidgetService, unwrapChatContextMenuActionContext } from '../chat.js';
import { ActiveChatSessionHost, IChatDraftRequestService } from '../../common/sessionObserver/chatSessionObserver.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { captureSideChatSelection } from '../chatSideChat.js';
import { CHAT_CATEGORY } from './chatActions.js';

const editingQueue = ChatContextKeys.editingRequestType.isEqualTo(ChatContextKeys.EditingRequestType.Queue);
const editingSteer = ChatContextKeys.editingRequestType.isEqualTo(ChatContextKeys.EditingRequestType.Steer);
const editingQueueOrSteer = ContextKeyExpr.or(editingQueue, editingSteer)!;

const queuingActionsPresent = ContextKeyExpr.and(
	ChatContextKeys.transcriptProgressActive.negate(),
	ContextKeyExpr.or(ChatContextKeys.requestInProgress, editingQueueOrSteer),
	ChatContextKeys.editingRequestType.notEqualsTo(ChatContextKeys.EditingRequestType.Sent),
);

const steerIsDefault = ContextKeyExpr.equals(`config.${ChatConfiguration.RequestQueueingDefaultAction}`, 'steer');
const queueIsDefault = steerIsDefault.negate();

// The effective default respects the editing context: when editing a queued/steer
// message, the default matches that message type regardless of the config setting.
const effectiveDefaultIsQueue = ContextKeyExpr.or(
	ContextKeyExpr.and(queueIsDefault, editingQueueOrSteer.negate()),
	editingQueue
);
const effectiveDefaultIsSteer = ContextKeyExpr.or(
	ContextKeyExpr.and(steerIsDefault, editingQueueOrSteer.negate()),
	editingSteer
);

export interface IChatRemovePendingRequestContext {
	sessionResource: URI;
	pendingRequestId: string;
}

function isRemovePendingRequestContext(context: unknown): context is IChatRemovePendingRequestContext {
	return !!context &&
		typeof context === 'object' &&
		'sessionResource' in context &&
		'pendingRequestId' in context &&
		URI.isUri((context as IChatRemovePendingRequestContext).sessionResource) &&
		typeof (context as IChatRemovePendingRequestContext).pendingRequestId === 'string';
}

export class ChatQueueMessageAction extends Action2 {
	static readonly ID = 'workbench.action.chat.queueMessage';

	constructor() {
		super({
			id: ChatQueueMessageAction.ID,
			title: localize2('chat.queueMessage', "Add to Queue"),
			tooltip: localize('chat.queueMessage.tooltip', "Queue this message to send after the current request completes"),
			icon: Codicon.add,
			f1: false,
			category: CHAT_CATEGORY,

			precondition: ContextKeyExpr.and(ChatContextKeys.inputHasText, ChatContextKeys.transcriptProgressActive.negate(), ChatContextKeys.inputBlocked.negate()),
			keybinding: [{
				when: ContextKeyExpr.and(
					ChatContextKeys.inChatInput,
					effectiveDefaultIsSteer,
				),
				primary: KeyMod.Alt | KeyCode.Enter,
				weight: KeybindingWeight.EditorContrib + 1
			}, {
				when: ContextKeyExpr.and(
					ChatContextKeys.inChatInput,
					EditorContextKeys.hoverFocused.negate(),
					queuingActionsPresent,
					effectiveDefaultIsQueue,
				),
				primary: KeyCode.Enter,
				weight: KeybindingWeight.EditorContrib + 1
			}],
		});
	}

	override run(accessor: ServicesAccessor, ...args: unknown[]): void {
		const widgetService = accessor.get(IChatWidgetService);
		const widget = widgetService.lastFocusedWidget;
		if (!widget?.viewModel || widget.isTranscriptProgressActive) {
			return;
		}

		const inputValue = widget.getInput();
		if (!inputValue.trim()) {
			return;
		}

		// If no request is in progress, send as a normal message instead of queuing
		if (!widget.viewModel.model.requestInProgress.get()) {
			widget.acceptInput();
			return;
		}

		widget.acceptInput(undefined, { queue: ChatRequestQueueKind.Queued });
	}
}

export class ChatSteerWithMessageAction extends Action2 {
	static readonly ID = 'workbench.action.chat.steerWithMessage';

	constructor() {
		super({
			id: ChatSteerWithMessageAction.ID,
			title: localize2('chat.steerWithMessage', "Steer with Message"),
			tooltip: localize('chat.steerWithMessage.tooltip', "Send this message at the next opportunity, signaling the current request to yield"),
			icon: Codicon.newLine,
			f1: false,
			category: CHAT_CATEGORY,
			precondition: ContextKeyExpr.and(ChatContextKeys.inputHasText, ChatContextKeys.transcriptProgressActive.negate(), ChatContextKeys.inputBlocked.negate()),
			keybinding: [{
				when: ContextKeyExpr.and(
					ChatContextKeys.inChatInput,
					EditorContextKeys.hoverFocused.negate(),
					queuingActionsPresent,
					effectiveDefaultIsSteer,
				),
				primary: KeyCode.Enter,
				weight: KeybindingWeight.EditorContrib + 1
			}, {
				when: ContextKeyExpr.and(
					ChatContextKeys.inChatInput,
					effectiveDefaultIsQueue,
				),
				primary: KeyMod.Alt | KeyCode.Enter,
				weight: KeybindingWeight.EditorContrib + 1
			}],
		});
	}

	override run(accessor: ServicesAccessor, ...args: unknown[]): void {
		const widgetService = accessor.get(IChatWidgetService);
		const widget = widgetService.lastFocusedWidget;
		if (!widget?.viewModel || widget.isTranscriptProgressActive) {
			return;
		}

		const inputValue = widget.getInput();
		if (!inputValue.trim()) {
			return;
		}

		// If no request is in progress, send as a normal message instead of steering
		if (!widget.viewModel.model.requestInProgress.get()) {
			widget.acceptInput();
			return;
		}

		widget.acceptInput(undefined, {
			queue: widget.viewModel.model.lastRequest?.isHiddenFromTranscript
				? ChatRequestQueueKind.Queued
				: ChatRequestQueueKind.Steering
		});
	}
}

export class ChatAskInSideChatAction extends Action2 {
	static readonly ID = 'workbench.action.chat.askInSideChat';

	constructor() {
		super({
			id: ChatAskInSideChatAction.ID,
			title: localize2('chat.askInSideChat', "Ask in Side Chat"),
			tooltip: localize('chat.askInSideChat.tooltip', "Ask this question in a side chat without adding it to this conversation"),
			icon: Codicon.commentDiscussion,
			f1: false,
			category: CHAT_CATEGORY,
			precondition: ContextKeyExpr.and(ChatContextKeys.inputHasText, ChatContextKeys.transcriptProgressActive.negate()),
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const widgetService = accessor.get(IChatWidgetService);
		const sideChatService = accessor.get(IChatSideChatService);
		const notificationService = accessor.get(INotificationService);
		const logService = accessor.get(ILogService);

		const widget = widgetService.lastFocusedWidget;
		const sessionResource = widget?.viewModel?.model.sessionResource;
		if (!widget || !sessionResource || widget.isTranscriptProgressActive) {
			return;
		}

		const query = widget.getInput().trim();
		if (!query) {
			return;
		}

		if (!sideChatService.canAskInSideChat(sessionResource)) {
			notificationService.warn(localize('chat.askInSideChat.unsupported', "This conversation does not support side chats."));
			return;
		}

		const selection = captureSideChatSelection(widget);

		// Clear optimistically so the composer behaves like the queue/steer
		// actions; the text is restored below if the side chat cannot be created.
		widget.setInput('');
		try {
			await sideChatService.askInSideChat(sessionResource, query, selection);
		} catch (err) {
			logService.error('[askInSideChat] Failed to create side chat', err);
			notificationService.error(localize('chat.askInSideChat.createFailed', "The side chat could not be created."));
			if (!widget.getInput()) {
				widget.setInput(query);
			}
		}
	}
}

export class ChatRemovePendingRequestAction extends Action2 {
	static readonly ID = 'workbench.action.chat.removePendingRequest';

	constructor() {
		super({
			id: ChatRemovePendingRequestAction.ID,
			title: localize2('chat.removePendingRequest', "Remove from Queue"),
			icon: Codicon.closeSmall,
			f1: false,
			category: CHAT_CATEGORY,
			menu: [{
				id: MenuId.ChatMessageTitle,
				group: 'navigation',
				order: 4,
				when: ContextKeyExpr.and(
					ChatContextKeys.isRequest,
					ChatContextKeys.isPendingRequest
				)
			}]
		});
	}

	override run(accessor: ServicesAccessor, ...args: unknown[]): void {
		const chatService = accessor.get(IChatService);
		const [context] = args;

		// Support both toolbar context (IChatRequestViewModel) and command context (IChatRemovePendingRequestContext)
		if (isRequestVM(context) && context.pendingKind) {
			chatService.removePendingRequest(context.sessionResource, context.id);
			return;
		}

		if (isRemovePendingRequestContext(context)) {
			chatService.removePendingRequest(context.sessionResource, context.pendingRequestId);
			return;
		}
	}
}

export class ChatEditPendingRequestAction extends Action2 {
	static readonly ID = 'workbench.action.chat.editPendingRequest';

	constructor() {
		super({
			id: ChatEditPendingRequestAction.ID,
			title: localize2('chat.editPendingRequest', "Edit"),
			icon: Codicon.edit,
			f1: false,
			category: CHAT_CATEGORY,
			menu: [{
				id: MenuId.ChatMessageTitle,
				group: 'navigation',
				order: 2,
				when: ContextKeyExpr.and(
					ChatContextKeys.isRequest,
					ChatContextKeys.isPendingRequest,
					ContextKeyExpr.notEquals(`config.${ChatConfiguration.EditRequests}`, 'hover'),
					ContextKeyExpr.notEquals(`config.${ChatConfiguration.EditRequests}`, 'input')
				)
			}]
		});
	}

	override run(accessor: ServicesAccessor, ...args: unknown[]): void {
		const widgetService = accessor.get(IChatWidgetService);
		const [context] = args;

		if (!isRequestVM(context) || !context.pendingKind) {
			return;
		}

		const widget = widgetService.getWidgetBySessionResource(context.sessionResource);
		widget?.startEditing(context.id);
	}
}

export class ChatSendPendingImmediatelyAction extends Action2 {
	static readonly ID = 'workbench.action.chat.sendPendingImmediately';

	constructor() {
		super({
			id: ChatSendPendingImmediatelyAction.ID,
			title: localize2('chat.sendPendingImmediately', "Send Immediately"),
			icon: Codicon.newLine,
			f1: false,
			category: CHAT_CATEGORY,
			menu: [{
				id: MenuId.ChatMessageTitle,
				group: 'navigation',
				order: 3,
				when: ContextKeyExpr.and(
					ChatContextKeys.isRequest,
					ChatContextKeys.isPendingRequest
				)
			}]
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const chatService = accessor.get(IChatService);
		const [context] = args;

		if (!isRequestVM(context) || !context.pendingKind) {
			return;
		}

		await chatService.sendPendingRequestImmediately(context.sessionResource, context.id);
	}
}

export class ChatRemoveAllPendingRequestsAction extends Action2 {
	static readonly ID = 'workbench.action.chat.removeAllPendingRequests';

	constructor() {
		super({
			id: ChatRemoveAllPendingRequestsAction.ID,
			title: localize2('chat.removeAllPendingRequests', "Remove All Queued"),
			icon: Codicon.clearAll,
			f1: false,
			category: CHAT_CATEGORY,
			menu: [{
				id: MenuId.ChatContext,
				group: 'navigation',
				order: 3,
				when: ChatContextKeys.hasPendingRequests,
			}],
		});
	}

	override run(accessor: ServicesAccessor, ...args: unknown[]): void {
		const chatService = accessor.get(IChatService);
		const widgetService = accessor.get(IChatWidgetService);
		const context = unwrapChatContextMenuActionContext(args[0]);

		const widget = (isRequestVM(context) && widgetService.getWidgetBySessionResource(context.sessionResource)) || widgetService.lastFocusedWidget;
		const model = widget?.viewModel?.model;
		if (!model) {
			return;
		}

		for (const pendingRequest of [...model.getPendingRequests()]) {
			chatService.removePendingRequest(model.sessionResource, pendingRequest.request.id);
		}
	}
}

// ---- Suggested drafts (Next Action Prediction) ----

function draftContext(accessor: ServicesAccessor, args: unknown[]): { id: string; text: string; session: URI } | undefined {
	const [context] = args;
	if (!isRequestVM(context) || context.pendingKind !== ChatRequestQueueKind.Draft) {
		return undefined;
	}
	const draft = accessor.get(IChatDraftRequestService).getDraft(context.id);
	return draft ? { id: draft.id, text: draft.text, session: draft.session } : undefined;
}

const draftMenu = (order: number, group = 'navigation') => [{
	id: MenuId.ChatMessageTitle,
	group,
	order,
	when: ContextKeyExpr.and(ChatContextKeys.isRequest, ChatContextKeys.isDraftRequest),
}];

export class ChatEditDraftRequestAction extends Action2 {
	static readonly ID = 'workbench.action.chat.editDraftRequest';
	constructor() {
		super({ id: ChatEditDraftRequestAction.ID, title: localize2('chat.editDraftRequest', "Edit"), icon: Codicon.edit, f1: false, category: CHAT_CATEGORY, menu: draftMenu(1) });
	}
	override run(accessor: ServicesAccessor, ...args: unknown[]): void {
		const d = draftContext(accessor, args);
		const widget = d && accessor.get(IChatWidgetService).getWidgetBySessionResource(d.session);
		if (!d || !widget) {
			return;
		}
		widget.setInput(d.text);
		widget.focusInput();
		accessor.get(IChatDraftRequestService).reportDraftState(d.id, 'editing', widgetHost(widget));
	}
}

abstract class ChatSendDraftAction extends Action2 {
	protected abstract readonly queue: ChatRequestQueueKind;
	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const d = draftContext(accessor, args);
		const widget = d && accessor.get(IChatWidgetService).getWidgetBySessionResource(d.session);
		if (!d || !widget) {
			return;
		}
		// Staged as the session's draft-in-progress, the submission resolves it (steered or queued).
		accessor.get(IChatDraftRequestService).stageForSubmit(d.id);
		await widget.acceptInput(d.text, { queue: this.queue, storeToHistory: true });
	}
}

export class ChatSteerWithDraftAction extends ChatSendDraftAction {
	static readonly ID = 'workbench.action.chat.steerWithDraft';
	protected readonly queue = ChatRequestQueueKind.Steering;
	constructor() {
		super({ id: ChatSteerWithDraftAction.ID, title: localize2('chat.steerWithDraft', "Steer Now"), icon: Codicon.send, f1: false, category: CHAT_CATEGORY, menu: draftMenu(2) });
	}
}

export class ChatQueueDraftAction extends ChatSendDraftAction {
	static readonly ID = 'workbench.action.chat.queueDraft';
	protected readonly queue = ChatRequestQueueKind.Queued;
	constructor() {
		super({ id: ChatQueueDraftAction.ID, title: localize2('chat.queueDraft', "Queue"), icon: Codicon.listOrdered, f1: false, category: CHAT_CATEGORY, menu: draftMenu(3) });
	}
}

export class ChatDiscardDraftAction extends Action2 {
	static readonly ID = 'workbench.action.chat.discardDraft';
	constructor() {
		super({ id: ChatDiscardDraftAction.ID, title: localize2('chat.discardDraft', "Discard"), icon: Codicon.closeSmall, f1: false, category: CHAT_CATEGORY, menu: draftMenu(4) });
	}
	override run(accessor: ServicesAccessor, ...args: unknown[]): void {
		const d = draftContext(accessor, args);
		if (d) {
			// Discarded with no reason given, as Escape discards it.
			accessor.get(IChatDraftRequestService).resolveDraft(d.id, 'discarded', { reason: 'escape' });
		}
	}
}

export class ChatDiscardDraftWithReasonAction extends Action2 {
	static readonly ID = 'workbench.action.chat.discardDraftWithReason';
	constructor() {
		super({ id: ChatDiscardDraftWithReasonAction.ID, title: localize2('chat.discardDraftWithReason', "Discard With Reason..."), icon: Codicon.feedback, f1: false, category: CHAT_CATEGORY, menu: draftMenu(5) });
	}
	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const d = draftContext(accessor, args);
		if (!d) {
			return;
		}
		const drafts = accessor.get(IChatDraftRequestService);
		const pick = await accessor.get(IQuickInputService).pick([
			{ id: 'wrong', label: localize('draftWrong', "Wrong") },
			{ id: 'not_now', label: localize('draftNotNow', "Not now") },
			{ id: 'already_handled', label: localize('draftHandled', "Already handled") },
			{ id: 'too_pushy', label: localize('draftPushy', "Too pushy") },
		], { placeHolder: localize('draftDiscardReason', "Why discard this suggestion?") });
		if (pick) {
			drafts.resolveDraft(d.id, 'discarded', { reason: pick.id });
		}
	}
}

/** The newest draft on the focused widget's session, with that widget. */
function focusedDraft(accessor: ServicesAccessor): { widget: IChatWidget; id: string; text: string } | undefined {
	const widget = accessor.get(IChatWidgetService).lastFocusedWidget;
	const session = widget?.viewModel?.sessionResource;
	const draft = session ? accessor.get(IChatDraftRequestService).getDrafts(session).at(-1) : undefined;
	return widget && draft ? { widget, id: draft.id, text: draft.text } : undefined;
}

/** Draft keys act only from an empty, focused chat input with no ghost text or suggest widget showing. */
const draftKeyWhen = ContextKeyExpr.and(
	ChatContextKeys.inChatInput,
	ChatContextKeys.hasDraftRequest,
	ChatContextKeys.inputHasText.negate(),
	ContextKeyExpr.not('inlineSuggestionVisible'),
	ContextKeyExpr.not('suggestWidgetVisible'),
	ChatContextKeys.currentlyEditing.negate(),
	ChatContextKeys.currentlyEditingInput.negate(),
);

/** Tab takes the session's suggested draft into the input to edit; it is never sent for the user. */
export class ChatTakeDraftIntoInputAction extends Action2 {
	static readonly ID = 'workbench.action.chat.takeDraftIntoInput';
	constructor() {
		super({
			id: ChatTakeDraftIntoInputAction.ID, title: localize2('chat.takeDraftIntoInput', "Edit Suggested Draft"), f1: false, category: CHAT_CATEGORY,
			precondition: ChatContextKeys.hasDraftRequest,
			keybinding: { primary: KeyCode.Tab, when: draftKeyWhen, weight: KeybindingWeight.WorkbenchContrib },
		});
	}
	override run(accessor: ServicesAccessor): void {
		const d = focusedDraft(accessor);
		if (!d) {
			return;
		}
		d.widget.setInput(d.text);
		d.widget.focusInput();
		accessor.get(IChatDraftRequestService).reportDraftState(d.id, 'editing', widgetHost(d.widget));
	}
}

/** Escape in an empty chat input discards the session's suggested draft. */
export class ChatDismissDraftAction extends Action2 {
	static readonly ID = 'workbench.action.chat.dismissDraft';
	constructor() {
		super({
			id: ChatDismissDraftAction.ID, title: localize2('chat.dismissDraft', "Discard Suggested Draft"), f1: false, category: CHAT_CATEGORY,
			precondition: ChatContextKeys.hasDraftRequest,
			keybinding: { primary: KeyCode.Escape, when: draftKeyWhen, weight: KeybindingWeight.WorkbenchContrib },
		});
	}
	override run(accessor: ServicesAccessor): void {
		const d = focusedDraft(accessor);
		if (d) {
			accessor.get(IChatDraftRequestService).resolveDraft(d.id, 'discarded', { reason: 'escape' });
		}
	}
}

function widgetHost(widget: IChatWidget): ActiveChatSessionHost {
	const ctx = widget.viewContext as { viewId?: string; isQuickChat?: boolean };
	return ctx.viewId ? 'chatView' : ctx.isQuickChat ? 'quickChat' : 'chatEditor';
}

export function registerChatQueueActions(): void {
	registerAction2(ChatEditDraftRequestAction);
	registerAction2(ChatSteerWithDraftAction);
	registerAction2(ChatQueueDraftAction);
	registerAction2(ChatDiscardDraftAction);
	registerAction2(ChatDiscardDraftWithReasonAction);
	registerAction2(ChatTakeDraftIntoInputAction);
	registerAction2(ChatDismissDraftAction);
	registerAction2(ChatQueueMessageAction);
	registerAction2(ChatSteerWithMessageAction);
	registerAction2(ChatAskInSideChatAction);
	registerAction2(ChatRemovePendingRequestAction);
	registerAction2(ChatEditPendingRequestAction);
	registerAction2(ChatSendPendingImmediatelyAction);
	registerAction2(ChatRemoveAllPendingRequestsAction);

	// Register the queue submenu in the execute toolbar.
	// The custom ChatQueuePickerActionItem (registered via IActionViewItemService)
	// replaces the default rendering with a dropdown that shows hover descriptions.
	// We still need items in ChatExecuteQueue so the menu system treats it as non-empty.
	MenuRegistry.appendMenuItem(MenuId.ChatExecuteQueue, {
		command: { id: ChatQueueMessageAction.ID, title: localize2('chat.queueMessage', "Add to Queue"), icon: Codicon.add },
		group: 'navigation',
		order: 1,
	});
	MenuRegistry.appendMenuItem(MenuId.ChatExecuteQueue, {
		command: { id: ChatSteerWithMessageAction.ID, title: localize2('chat.steerWithMessage', "Steer with Message"), icon: Codicon.newLine },
		group: 'navigation',
		order: 2,
	});

	MenuRegistry.appendMenuItem(MenuId.ChatExecute, {
		submenu: MenuId.ChatExecuteQueue,
		title: localize2('chat.queueSubmenu', "Queue"),
		icon: Codicon.listOrdered,
		when: ContextKeyExpr.and(
			queuingActionsPresent,
			ContextKeyExpr.or(
				ChatContextKeys.inputHasText,
				ContextKeyExpr.and(ChatContextKeys.hasSecondaryExecuteActions, ChatContextKeys.inputHasSendableContent),
			),
		),
		group: 'navigation',
		order: 4,
	});
}
