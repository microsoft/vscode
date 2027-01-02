/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../../../base/common/async.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorunSelfDisposable, runOnChange } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ISessionHostService } from '../../../../services/sessions/browser/sessionHost.js';
import { getChatHarness, getLargeChatHistorySize, IChat, ISession } from '../../../../services/sessions/common/session.js';
import { IChatWidget, IChatWidgetService } from '../../../chat/browser/chat.js';
import { ChatInputNotificationActionKind, ChatInputNotificationSeverity, IChatInputNotificationCommandAction, IChatInputNotificationService } from '../../../chat/browser/widget/input/chatInputNotificationService.js';
import { IChatService } from '../../../chat/common/chatService/chatService.js';
import type { IChatModel } from '../../../chat/common/model/chatModel.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISessionsService } from '../sessionsService.js';
import type { ISessionsChatViewStateService } from './chatViewStateService.js';

const CHAT_WIDGET_LOAD_TIMEOUT_MS = 10_000;

async function continueInNewChat(accessor: ServicesAccessor, session: ISession, chat: IChat, viewState: ISessionsChatViewStateService | undefined): Promise<void> {
	const link = accessor.get(ISessionsManagementService).getSessionContextReference(chat.resource);
	if (!link) {
		throw new Error(localize('largeChatHistory.noLink', "Could not get a link to this chat."));
	}
	const inputText = localize('largeChatHistory.continuePrompt', "Review the last few messages in {0} and continue where we left off.", link);
	const chatService = viewState ? undefined : accessor.get(IChatService);
	await accessor.get(ISessionsService).openNewChatInSession(session, {
		from: accessor.get(ISessionHostService).getHostOfChat(chat.resource),
		forceNew: true,
		harness: getChatHarness(session, chat),
		// The nested composer restores its own draft; the editor Chat view uses the model directly.
		onWillOpen: viewState ? next => viewState.setDraft(next.resource, { inputText, attachments: [] }) : next => {
			const input = chatService?.getSession(next.resource)?.inputModel;
			const state = input?.state.get();
			if (!input || state?.inputText || state?.attachments.length) {
				throw new Error(localize('largeChatHistory.noDraft', "Could not prepare an empty chat for the continuation."));
			}
			input.setState({ inputText });
		},
	});
}

/** Measure only bound chats, independently of loading the transcript or sending a request. */
export function watchChatHistorySize(session: ISession | undefined, chat: IChat | undefined, model: IChatModel | undefined, inputUri: URI, notifications: IChatInputNotificationService, store: DisposableStore, viewState?: ISessionsChatViewStateService): void {
	if (!chat?.historySize || !model || !isEqual(chat.resource, model.sessionResource)) {
		return;
	}
	const history = chat.historySize;
	void history.refresh();
	store.add(runOnChange(model.hasActiveRequest, active => active ? undefined : history.refresh()));

	const id = `sessions.largeChatHistory.${inputUri.path}`;
	let opening: Promise<void> | undefined;
	store.add(toDisposable(() => notifications.deleteNotification(id)));
	store.add(autorunSelfDisposable(reader => {
		const size = getLargeChatHistorySize(chat, reader);
		if (!size) {
			notifications.deleteNotification(id);
			return;
		}
		const actions: IChatInputNotificationCommandAction[] = [];
		if (session?.capabilities.read(reader).supportsMultipleChats && !session.isArchived.read(reader) && !model.isReadOnly.read(reader)) {
			const commandId = `_${id}.continue`;
			reader.store.add(CommandsRegistry.registerCommand(commandId, accessor => {
				const notificationService = accessor.get(INotificationService);
				return opening ??= continueInNewChat(accessor, session, chat, viewState)
					.catch(error => notificationService.error(error))
					.finally(() => { opening = undefined; });
			}));
			actions.push({ kind: ChatInputNotificationActionKind.Command, commandId, label: localize('largeChatHistory.continue', "Continue in New Chat"), keepOpen: true });
		}
		notifications.setNotification({
			id,
			announcementKey: id,
			inputUri,
			sessionResources: [chat.resource],
			severity: ChatInputNotificationSeverity.Warning,
			message: localize('largeChatHistory', "This chat has {0} of history.", size),
			description: localize('largeChatHistory.description', "Reopening it may use a lot of memory."),
			actions,
			dismissible: true,
			onDismiss: reader.dispose,
			autoDismissOnMessage: false,
		}, { inPlace: true });
	}));
}

/** Which widget {@link whenChatWidgetForSession} resolves to, and how long it waits for one. */
export interface IChatWidgetForSessionOptions {
	/**
	 * Only a widget that can host input requests, such as the full chat of a session rather than its row in the Inbox,
	 * which shows the session too but must not take what is sent to it.
	 */
	readonly supportsInputRequests?: boolean;
	readonly timeoutMs?: number;
}

/**
 * Resolves the chat widget once it has loaded the requested session model.
 */
export async function whenChatWidgetForSession(chatWidgetService: IChatWidgetService, sessionResource: URI, options?: IChatWidgetForSessionOptions): Promise<IChatWidget | undefined> {
	const find = () => {
		const widget = chatWidgetService.getWidgetBySessionResource(sessionResource, { preferInputRequests: options?.supportsInputRequests });
		return options?.supportsInputRequests && widget?.supportsInputRequests === false ? undefined : widget;
	};

	const existing = find();
	if (existing) {
		return existing;
	}

	const store = new DisposableStore();
	try {
		const loaded = new Promise<IChatWidget>(resolve => {
			const check = () => {
				const widget = find();
				if (widget) {
					resolve(widget);
				}
			};

			const observe = (candidate: IChatWidget) => store.add(candidate.onDidChangeViewModel(check));

			chatWidgetService.getAllWidgets().forEach(observe);
			store.add(chatWidgetService.onDidAddWidget(added => {
				observe(added);
				check();
			}));

			check();
		});

		return await raceTimeout(loaded, options?.timeoutMs ?? CHAT_WIDGET_LOAD_TIMEOUT_MS);
	} finally {
		store.dispose();
	}
}
