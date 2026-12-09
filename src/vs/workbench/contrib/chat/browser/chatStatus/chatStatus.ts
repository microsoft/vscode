/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { ChatConfiguration } from '../../common/constants.js';

/**
 * Shows the Copilot dashboard in the hover of the Copilot status bar entry.
 * Returns whether it shows, which it does not when the status bar hides the entry.
 */
export const SHOW_CHAT_STATUS_DASHBOARD_COMMAND_ID = '_chat.showStatusDashboard';

export function isNewUser(chatEntitlementService: IChatEntitlementService): boolean {
	return !chatEntitlementService.sentiment.completed ||					// setup not completed
		chatEntitlementService.entitlement === ChatEntitlement.Available;	// not yet signed up to chat
}

/**
 * Whether {@link ChatConfiguration.AccountsPanel} moves Copilot's plan and usage from the Copilot status
 * bar item to the top of an Accounts panel, while inline suggestions get a status bar item of their own.
 */
export function isAccountsPanelEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(ChatConfiguration.AccountsPanel) === true;
}

/** The status bar item of inline suggestions while Copilot's plan and usage live in the Accounts panel. */
export const INLINE_SUGGESTIONS_STATUS_BAR_ENTRY_ID = 'chat.inlineSuggestionsStatusBarEntry';

/**
 * Contributed status entries that move from the Copilot dashboard to the inline suggestions status bar
 * item while Copilot's plan and usage live in the Accounts panel. Every other contributed entry, such as
 * Monitoring, stays next to the plan, so nothing leaves the Copilot dashboard by accident.
 */
export const INLINE_SUGGESTIONS_STATUS_ENTRY_IDS: ReadonlySet<string> = new Set([
	'copilot.sessionSyncStatus',
	'copilot.workspaceIndexStatus',
]);
