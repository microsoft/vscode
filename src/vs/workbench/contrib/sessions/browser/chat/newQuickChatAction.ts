/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { ServicesAccessor } from '../../../../../editor/browser/editorExtensions.js';
import { localize2 } from '../../../../../nls.js';
import { AGENT_HOST_ENABLED_CONTEXT_KEY } from '../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { Action2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IsSessionsWindowContext, WorkbenchModeContext } from '../../../../common/contextkeys.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { SessionsCategories } from '../../common/categories.js';
import { Menus } from '../menus.js';
import { ISessionsNavigationService } from '../sessionsNavigationService.js';
import { SessionSectionToolbarMenuId, SessionSectionTypeContext } from '../views/sessionsListCommon.js';

/** The id of {@link NewQuickChatAction}, whose keybinding each window registers. */
export const NEW_QUICK_CHAT_COMMAND_ID = 'sessionsView.newQuickChat';

/** AI features are enabled, and the local agent host, which serves quick chats, is available. */
export const QuickChatEnabledContext = ContextKeyExpr.and(
	ChatContextKeys.enabled,
	AGENT_HOST_ENABLED_CONTEXT_KEY,
);

/**
 * Where the window also starts chats without a workspace: the Agents window, or an editor window in Agents mode, whose composers
 * offer them. An editor window outside it would start the chat in its folder instead.
 */
const NewQuickChatAvailableContext = ContextKeyExpr.and(QuickChatEnabledContext, ContextKeyExpr.or(IsSessionsWindowContext, WorkbenchModeContext.isEqualTo('agents')));

/** A new chat without a workspace, where the window starts new sessions ({@link ISessionsNavigationService.openNewQuickChat}). */
export class NewQuickChatAction extends Action2 {
	constructor() {
		super({
			id: NEW_QUICK_CHAT_COMMAND_ID,
			title: localize2('newQuickChat', "New Quick Chat"),
			icon: Codicon.add,
			category: SessionsCategories.Sessions,
			f1: true,
			precondition: NewQuickChatAvailableContext,
			menu: [{
				// The "+" on the always-visible in-list "Chats" section header, not its context menu.
				// Opens the composer; the session type is chosen via its inline picker.
				id: SessionSectionToolbarMenuId,
				group: 'navigation',
				order: 0,
				when: ContextKeyExpr.and(NewQuickChatAvailableContext, ContextKeyExpr.equals(SessionSectionTypeContext.key, 'quickchats')),
			}, {
				id: Menus.SidebarSessionsNew,
				group: '1_new',
				order: 10,
				when: NewQuickChatAvailableContext,
			}]
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(ISessionsNavigationService).openNewQuickChat();
	}
}
