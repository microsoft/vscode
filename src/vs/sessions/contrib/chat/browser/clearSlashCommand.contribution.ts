/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { registerClearSlashCommand } from '../../../../workbench/contrib/chat/browser/chatSlashCommands.js';
import { IChatSlashCommandService } from '../../../../workbench/contrib/chat/common/participants/chatSlashCommands.js';
import { ISessionsNavigationService } from '../../../../workbench/contrib/sessions/browser/sessionsNavigationService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SessionStatus } from '../../../../workbench/services/sessions/common/session.js';

/**
 * `/clear` in the Agents window. It archives the chat as the sessions list does, which shows the new-session view in its
 * place: a session's main chat with its session, and a nested chat on its own.
 */
export class ClearSlashCommandContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsClearSlashCommand';

	constructor(
		@IChatSlashCommandService slashCommandService: IChatSlashCommandService,
		@IConfigurationService configurationService: IConfigurationService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@ISessionsNavigationService private readonly sessionsNavigationService: ISessionsNavigationService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();
		// Silent, so that the archived chat does not end with a `/clear` message.
		this._register(registerClearSlashCommand(slashCommandService, configurationService, { silent: true }, resource => this.clear(resource)));
	}

	private async clear(chatResource: URI): Promise<void> {
		const target = this.sessionsManagementService.getSessionForChatResource(chatResource);
		if (!target || target.chat.status.get() === SessionStatus.Untitled) {
			return; // A draft is a new chat already.
		}
		const { session, chat } = target;
		try {
			if (isEqual(chat.resource, session.mainChat.get().resource)) {
				await this.sessionsManagementService.archiveSession(session);
			} else {
				await this.sessionsManagementService.archiveChat(session, chat);
				await this.sessionsNavigationService.closeArchivedChat(session, chat);
			}
		} catch (error) {
			this.notificationService.error(localize('clear.failed', "The chat could not be cleared: {0}", toErrorMessage(error)));
		}
	}
}

registerWorkbenchContribution2(ClearSlashCommandContribution.ID, ClearSlashCommandContribution, WorkbenchPhase.Eventually);
