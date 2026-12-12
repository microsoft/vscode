/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { ChatConfiguration } from '../../common/constants.js';

/**
 * Shows the Copilot dashboard in the hover of the Copilot status bar entry, or Copilot's plan and usage where
 * {@link ChatConfiguration.CopilotEntryPoint} moves them. Returns whether it shows, which it does not when
 * nothing that shows them is on screen, for example while the status bar hides the entry.
 */
export const SHOW_CHAT_STATUS_DASHBOARD_COMMAND_ID = '_chat.showStatusDashboard';

/** Shows Copilot's plan and usage where the entry point setting puts them, and resolves once they close, to whether they showed. */
export const OPEN_COPILOT_HOME_COMMAND_ID = 'workbench.action.chat.openCopilotHome';

export function isNewUser(chatEntitlementService: IChatEntitlementService): boolean {
	return !chatEntitlementService.sentiment.completed ||					// setup not completed
		chatEntitlementService.entitlement === ChatEntitlement.Available;	// not yet signed up to chat
}

/**
 * Where Copilot's plan and usage open from, see {@link ChatConfiguration.CopilotEntryPoint}:
 * - `statusBar`: the Copilot status bar item, together with the inline suggestion settings, as before
 * - `accountsPanel`: the top of an Accounts panel, which the Accounts item opens in place of the Accounts menu
 * - `activityBar`: an item of their own in the activity bar, between Accounts and Manage
 *
 * Away from the status bar, inline suggestions get a status bar item of their own, and Session Sync and the
 * Codebase Semantic Index move to the Chat view.
 */
export type CopilotEntryPoint = 'statusBar' | 'accountsPanel' | 'activityBar';

export function getCopilotEntryPoint(configurationService: IConfigurationService): CopilotEntryPoint {
	const value = configurationService.getValue<string>(ChatConfiguration.CopilotEntryPoint);
	return value === 'accountsPanel' || value === 'activityBar' ? value : 'statusBar';
}

/** Whether Copilot's plan and usage moved away from the Copilot status bar item, which inline suggestions then replace with an item of their own. */
export function isCopilotStatusBarItemReplaced(configurationService: IConfigurationService): boolean {
	return getCopilotEntryPoint(configurationService) !== 'statusBar';
}

/** The status bar item of inline suggestions while Copilot's plan and usage live away from the status bar. */
export const INLINE_SUGGESTIONS_STATUS_BAR_ENTRY_ID = 'chat.inlineSuggestionsStatusBarEntry';

/** Session Sync, which shows first next to chat, while Copilot's plan and usage live away from the status bar. */
export const SESSION_SYNC_STATUS_ENTRY_ID = 'copilot.sessionSyncStatus';

/** The Codebase Semantic Index, which shows after Session Sync next to chat. */
export const WORKSPACE_INDEX_STATUS_ENTRY_ID = 'copilot.workspaceIndexStatus';

/**
 * Contributed status entries that move from the Copilot dashboard to the Chat view while Copilot's plan and
 * usage live away from the status bar, in the order they show there. Every other contributed entry, such as
 * Monitoring, stays next to the plan, so nothing leaves the Copilot dashboard by accident.
 */
export const CHAT_VIEW_STATUS_ENTRY_IDS: readonly string[] = [SESSION_SYNC_STATUS_ENTRY_ID, WORKSPACE_INDEX_STATUS_ENTRY_ID];
