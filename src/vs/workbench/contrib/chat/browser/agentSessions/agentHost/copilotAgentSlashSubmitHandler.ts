/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../../../base/common/async.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { parseCopilotAgentSlashCommand } from '../../../../../../platform/agentHost/common/copilotAgentSlashCommand.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { SessionType } from '../../../common/chatSessionsService.js';
import { ChatConfiguration } from '../../../common/constants.js';
import { getChatSessionType } from '../../../common/model/chatUri.js';
import { IChatWidgetService } from '../../chat.js';
import { ChatSubmitRequestOutcome, IChatSubmitRequestHandlerService, type IChatSubmitRequest } from '../../chatSubmitRequestHandlerService.js';

/**
 * Opens the agent picker for a bare `/agent` in a Copilot Agent Host chat, as
 * Copilot CLI does. `/agent <name>` is sent as usual: the host handles it.
 */
export class CopilotAgentSlashSubmitHandler extends Disposable {
	static readonly ID = 'workbench.contrib.chat.copilotAgentSlashSubmitHandler';

	constructor(
		@IChatSubmitRequestHandlerService submitHandlers: IChatSubmitRequestHandlerService,
		@IChatWidgetService private readonly _widgets: IChatWidgetService,
		@IChatEntitlementService private readonly _entitlement: IChatEntitlementService,
		@IConfigurationService private readonly _configuration: IConfigurationService,
		@INotificationService private readonly _notifications: INotificationService,
	) {
		super();
		this._register(submitHandlers.register({
			id: CopilotAgentSlashSubmitHandler.ID,
			tryHandle: request => this._tryHandle(request),
		}));
	}

	private async _tryHandle({ input, sessionResource }: IChatSubmitRequest) {
		if (parseCopilotAgentSlashCommand(input)?.trim() !== '' || getChatSessionType(sessionResource) !== SessionType.AgentHostCopilot || this._entitlement.sentiment.hidden) {
			return false;
		}
		const widget = this._widgets.getWidgetBySessionResource(sessionResource);
		if (!widget) {
			this._notifications.warn(localize('copilotAgentSlash.unavailable', "The agent picker isn't available in this chat."));
			return { outcome: ChatSubmitRequestOutcome.Cancelled };
		}
		if (this._configuration.getValue<boolean>(ChatConfiguration.AgentEnabled) === false) {
			this._notifications.warn(localize('copilotAgentSlash.disabled', "Agent mode is disabled."));
			return { outcome: ChatSubmitRequestOutcome.Cancelled };
		}
		// Opened once the widget has cleared the handled command: clearing it would close the picker.
		disposableTimeout(() => widget.input.openModePicker(), 0, this._store);
		return true;
	}
}
