/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getWindow } from '../../../../base/browser/dom.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { registerClearSlashCommand } from '../../../../workbench/contrib/chat/browser/chatSlashCommands.js';
import { IChatSlashCommandService } from '../../../../workbench/contrib/chat/common/participants/chatSlashCommands.js';
import { IChatWindow, IChatWindowService } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { ISessionsNavigationService } from '../../../../workbench/contrib/sessions/browser/sessionsNavigationService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { inheritableSessionTarget, ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SessionGridPaneKind } from '../../../../workbench/services/sessions/browser/sessionGridPane.js';
import { IChat, SessionStatus } from '../../../../workbench/services/sessions/common/session.js';

/**
 * `/clear` in the Agents window. It archives a session's main chat with its session, and a nested chat on its own, and
 * shows a new chat where the chat showed.
 */
export class ClearSlashCommandContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsClearSlashCommand';

	constructor(
		@IChatSlashCommandService slashCommandService: IChatSlashCommandService,
		@IConfigurationService configurationService: IConfigurationService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@ISessionsNavigationService private readonly sessionsNavigationService: ISessionsNavigationService,
		@ISessionsService private readonly sessionsService: ISessionsService,
		@IChatWindowService private readonly chatWindowService: IChatWindowService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();
		// Not a request: it adds no `/clear` message to the archived chat, and Inbox does not move on as after a reply.
		this._register(registerClearSlashCommand(slashCommandService, configurationService, { silent: true, bypassesRequest: true }, resource => this.clear(resource)));
	}

	private async clear(chatResource: URI): Promise<void> {
		const target = this.sessionsManagementService.getSessionForChatResource(chatResource);
		if (!target || target.chat.status.get() === SessionStatus.Untitled) {
			return; // A draft is a new chat already.
		}
		const { session, chat } = target;
		try {
			const isMainChat = isEqual(chat.resource, session.mainChat.get().resource);
			const chatWindow = this.getChatWindow(chatResource);
			const inDetachedPane = !chatWindow && !isMainChat && this.isInActiveDetachedPane(chat);
			// A chat window and a detached pane close with their chat, so the new chat opens there first.
			if (chatWindow) {
				await this.chatWindowService.openNewChat(chatWindow);
			} else if (inDetachedPane) {
				const folderUri = session.workspace.get()?.folders[0]?.root;
				await this.sessionsService.openNewSession({ toSide: true, folderUri, ...inheritableSessionTarget(this.sessionsManagementService, session, folderUri) });
			}
			if (isMainChat) {
				await this.sessionsManagementService.archiveSession(session);
				return;
			}
			await this.sessionsManagementService.archiveChat(session, chat);
			if (inDetachedPane) {
				await this.sessionsService.closeChat(session, chat);
			} else {
				await this.sessionsNavigationService.closeArchivedChat(session, chat);
			}
		} catch (error) {
			this.notificationService.error(localize('clear.failed', "The chat could not be cleared: {0}", toErrorMessage(error)));
		}
	}

	private getChatWindow(chatResource: URI): IChatWindow | undefined {
		const widget = this.chatWidgetService.getWidgetBySessionResource(chatResource);
		return widget && this.chatWindowService.getWindow(getWindow(widget.domNode).vscodeWindowId);
	}

	private isInActiveDetachedPane(chat: IChat): boolean {
		const pane = this.sessionsService.activePane.get();
		return pane?.kind === SessionGridPaneKind.Detached && isEqual(pane.chat.get()?.resource, chat.resource);
	}
}

registerWorkbenchContribution2(ClearSlashCommandContribution.ID, ClearSlashCommandContribution, WorkbenchPhase.Eventually);
