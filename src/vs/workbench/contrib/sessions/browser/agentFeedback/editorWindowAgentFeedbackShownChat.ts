/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, derivedObservableWithCache, observableSignal, observableSignalFromEvent } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { IChatWidgetService } from '../../../chat/browser/chat.js';
import { IChatViewHostService } from '../../../chat/browser/chatViewHost.js';
import { LocalChatSessionUri } from '../../../chat/common/model/chatUri.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { IAgentsViewProvidersService } from '../agentsView/agentsViewProviders.js';
import { IEditorWindowShownChatService } from '../agentsView/editorWindowMainSessionHost.js';

/**
 * Shows the chat of a session that the user last focused in an editor window, such as in the Chat view or a chat editor,
 * else the chat the Chat view shows, as the chat of the window's session host: agent feedback is on the files that chat
 * changed, and the changes of a session load only while a host shows it. Features that show chats themselves, such as the
 * chat part, bind over it. Holds the window's sessions providers, by which the session of a chat is known, while a chat
 * that can be a session's shows.
 */
export class EditorWindowAgentFeedbackShownChat extends Disposable {

	constructor(
		@IAgentsViewProvidersService providersService: IAgentsViewProvidersService,
		@IEditorWindowShownChatService shownChatService: IEditorWindowShownChatService,
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
		@IChatWidgetService chatWidgetService: IChatWidgetService,
		@IChatViewHostService chatViewHostService: IChatViewHostService,
	) {
		super();

		const focusChanged = observableSignalFromEvent(this, Event.any(chatWidgetService.onDidChangeFocusedSession, chatWidgetService.onDidRemoveWidget));
		// The focused widget's chat changes with the focused session, the chats of the other widgets with this
		const widgetChatChanged = observableSignal(this);
		const widgetsChanged = observableSignalFromEvent(this, Event.any(chatWidgetService.onDidAddWidget, chatWidgetService.onDidRemoveWidget));
		this._register(autorun(reader => {
			widgetsChanged.read(reader);
			for (const widget of chatWidgetService.getAllWidgets()) {
				reader.store.add(widget.onDidChangeViewModel(() => widgetChatChanged.trigger(undefined)));
			}
		}));
		const sessionsChanged = observableSignalFromEvent(this, sessionsManagementService.onDidChangeSession);
		const focusedChat = derived(this, reader => {
			focusChanged.read(reader);
			return chatWidgetService.lastFocusedWidget?.viewModel?.sessionResource;
		});
		// Focusing a chat of no session, such as inline chat or Quick Chat, keeps the chat of a session focused before it,
		// while a widget still shows that chat and it is still of a session
		const focusedSessionChat = derivedObservableWithCache<URI | undefined>(this, (reader, last) => {
			// Also as a widget closes or shows another chat, while the same chat stays focused
			focusChanged.read(reader);
			widgetChatChanged.read(reader);
			sessionsChanged.read(reader);
			const focused = focusedChat.read(reader);
			if (focused && sessionsManagementService.getSessionForChatResource(focused, reader)) {
				return focused;
			}
			return last && chatWidgetService.getWidgetBySessionResource(last) && sessionsManagementService.getSessionForChatResource(last, reader) ? last : undefined;
		});
		const chatViewChat = derived(this, reader => chatViewHostService.shownSession.read(reader)?.resource);

		// Local chats are of no session: no providers are held for them
		const showsSessionChat = derived(this, reader => [focusedChat.read(reader), focusedSessionChat.read(reader), chatViewChat.read(reader)]
			.some(resource => !!resource && !LocalChatSessionUri.isLocalSession(resource)));
		this._register(autorun(reader => {
			if (showsSessionChat.read(reader)) {
				reader.store.add(providersService.acquire());
			}
		}));

		const shown = derived(this, reader => {
			sessionsChanged.read(reader);
			const resource = focusedSessionChat.read(reader) ?? chatViewChat.read(reader);
			return resource && sessionsManagementService.getSessionForChatResource(resource, reader);
		});
		// Below the bindings of the features that show chats, which bind with the default priority
		this._register(shownChatService.bind(shown, { priority: -1 }));
	}
}
