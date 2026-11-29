/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { Action2 } from '../../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { OPEN_SESSION_IN_AGENTS_MODE_COMMAND_ID } from '../../../../common/chatSessionCommands.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { ChatViewPaneTarget, IChatWidgetService } from '../../../chat/browser/chat.js';
import { ISessionsService } from '../sessionsService.js';
import { localize2 } from '../../../../../nls.js';

/** Receives the native window handoff after the workbench is ready. */
export class OpenSessionInAgentsModeAction extends Action2 {
	constructor() {
		super({ id: OPEN_SESSION_IN_AGENTS_MODE_COMMAND_ID, title: localize2('openSessionInAgentsMode', "Open Session in Agents Mode") });
	}

	async run(accessor: ServicesAccessor, resource: URI): Promise<void> {
		if (accessor.get(IAgentsModeService).isActive) {
			await accessor.get(ISessionsService).openSession(resource, { source: 'link' });
		} else {
			await accessor.get(IChatWidgetService).openSession(resource, ChatViewPaneTarget);
		}
	}
}
