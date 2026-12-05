/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { AgentHostNextActionPredictionContribution } from '../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostNextActionPrediction.js';
import { IChatSessionAttentionService } from '../../../../workbench/contrib/chat/common/sessionObserver/chatSessionObserver.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';

export class SessionAttentionOpenerContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.sessionAttentionOpener';

	constructor(
		@ISessionsManagementService sessions: ISessionsManagementService,
		@ISessionsService sessionsService: ISessionsService,
		@IChatSessionAttentionService attention: IChatSessionAttentionService,
	) {
		super();
		this._register(attention.registerSessionOpener(async resource => {
			const target = sessions.getSessionForChatResource(resource);
			if (target) {
				await sessionsService.openChat(target.session, target.chat.resource, { source: 'notification' });
			} else {
				await sessionsService.openSession(resource, { source: 'notification' });
			}
		}));
	}
}

registerWorkbenchContribution2(SessionAttentionOpenerContribution.ID, SessionAttentionOpenerContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AgentHostNextActionPredictionContribution.ID, AgentHostNextActionPredictionContribution, WorkbenchPhase.AfterRestored);
