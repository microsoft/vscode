/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { ChatConfiguration } from '../../common/constants.js';

/**
 * Shows the Copilot dashboard in the hover of the Copilot status bar entry, or Copilot's home
 * while {@link ChatConfiguration.CopilotHome} moves the plan and usage there.
 * Returns whether it shows, which it does not when the status bar hides the entry.
 */
export const SHOW_CHAT_STATUS_DASHBOARD_COMMAND_ID = '_chat.showStatusDashboard';

/** Opens Copilot's home, and resolves once it closes, to whether it opened. */
export const OPEN_COPILOT_HOME_COMMAND_ID = 'workbench.action.chat.openCopilotHome';

export function isNewUser(chatEntitlementService: IChatEntitlementService): boolean {
	return !chatEntitlementService.sentiment.completed ||					// setup not completed
		chatEntitlementService.entitlement === ChatEntitlement.Available;	// not yet signed up to chat
}

/**
 * Where Copilot's plan and usage live, see {@link ChatConfiguration.CopilotHome}:
 * - `off`: in the Copilot status bar item, together with the inline suggestion settings
 * - `activityBar`: in an item of their own in the activity bar, between Accounts and Manage,
 *   while inline suggestions get a status bar item of their own
 */
export type CopilotHomeMode = 'off' | 'activityBar';

export function getCopilotHomeMode(configurationService: IConfigurationService): CopilotHomeMode {
	return configurationService.getValue<string>(ChatConfiguration.CopilotHome) === 'activityBar' ? 'activityBar' : 'off';
}

/** The status bar item of inline suggestions while Copilot's plan and usage live elsewhere. */
export const INLINE_SUGGESTIONS_STATUS_BAR_ENTRY_ID = 'chat.inlineSuggestionsStatusBarEntry';

/**
 * Contributed status entries that move from the Copilot dashboard to the inline suggestions
 * status bar item while Copilot's plan and usage live elsewhere. Every other contributed entry,
 * such as Monitoring, stays next to the plan, so nothing leaves the Copilot dashboard by accident.
 */
export const INLINE_SUGGESTIONS_STATUS_ENTRY_IDS: ReadonlySet<string> = new Set([
	'copilot.sessionSyncStatus',
	'copilot.workspaceIndexStatus',
]);
