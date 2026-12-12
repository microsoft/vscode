/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IAgentHostConnectionsService } from '../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IRemoteAgentHostService } from '../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IChatContextPicker, IChatContextPickerItem, IChatContextPickerPickItem, IChatContextPickService } from '../../../../workbench/contrib/chat/browser/attachments/chatContextPickService.js';
import { IChatWidget } from '../../../../workbench/contrib/chat/browser/chat.js';
import { ChatAgentLocation } from '../../../../workbench/contrib/chat/common/constants.js';
import { canReferenceSessions, getReferenceableSessions } from '../../../../workbench/contrib/sessions/browser/chat/referenceableSessions.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ICopilotHomeService } from '../../../../workbench/services/environment/common/copilotHomeService.js';
import { ISession } from '../../../../workbench/services/sessions/common/session.js';

/**
 * The "Sessions..." attachment picker for the Agents window.
 *
 * The editor window's picker lists sessions from chat session item controllers,
 * which the Agents window does not register. This picker lists the same sessions
 * the Agents window sidebar shows instead.
 */
export class SessionReferenceContextPickerPick implements IChatContextPickerItem {

	readonly type = 'pickerPick';
	readonly icon = Codicon.comment;
	readonly label = localize('chatContext.sessions', 'Sessions...');
	readonly ordinal = -400;

	constructor(
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
		@ICopilotHomeService private readonly _copilotHomeService: ICopilotHomeService,
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
	) { }

	isEnabled(widget: IChatWidget): boolean {
		return widget.location === ChatAgentLocation.Chat && canReferenceSessions(this._getCurrentSession(widget), this._connectionsService);
	}

	asPicker(widget: IChatWidget): IChatContextPicker {
		const currentSession = this._getCurrentSession(widget);
		const picks = getReferenceableSessions(currentSession, this._sessionsManagementService, this._connectionsService, this._copilotHomeService, this._remoteAgentHostService)
			.filter(session => !isEqual(session.resource, currentSession))
			.map(session => this._toPick(session));

		return {
			placeholder: localize('chatContext.sessions.placeholder', 'Select a session'),
			picks: Promise.resolve(picks),
		};
	}

	private _getCurrentSession(widget: IChatWidget): URI | undefined {
		const chatResource = widget.viewModel?.sessionResource;
		// A peer chat's resource names the chat; the catalog lists the session that owns it.
		return chatResource && (this._sessionsManagementService.getSessionForChatResource(chatResource)?.session.resource ?? chatResource);
	}

	private _toPick(session: ISession): IChatContextPickerPickItem {
		const title = session.title.get();
		return {
			label: title,
			description: session.updatedAt.get().toLocaleString(),
			asAttachment: () => ({
				kind: 'sessionReference',
				id: session.resource.toString(),
				name: title,
				value: session.resource,
				icon: session.icon,
			}),
		};
	}
}

class SessionReferenceContextPickerContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionReferenceContextPicker';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IChatContextPickService contextPickService: IChatContextPickService,
	) {
		super();
		this._register(contextPickService.registerChatContextItem(instantiationService.createInstance(SessionReferenceContextPickerPick)));
	}
}

registerWorkbenchContribution2(SessionReferenceContextPickerContribution.ID, SessionReferenceContextPickerContribution, WorkbenchPhase.AfterRestored);
