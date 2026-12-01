/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { ServicesAccessor } from '../../../../editor/browser/editorExtensions.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IsSessionsWindowContext } from '../../../../workbench/common/contextkeys.js';
import { CHAT_CATEGORY } from '../../../../workbench/contrib/chat/browser/actions/chatActions.js';
import { IChatWindowService } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { resolveChatWindow } from '../../../../workbench/contrib/chatWindow/browser/chatWindowLayoutActions.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { SessionFolderQuickPick } from '../../../browser/sessionFolderQuickPick.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { INewSessionComposerService } from '../../../../workbench/contrib/sessions/browser/newSessionComposerService.js';
import { ISessionsPartService } from '../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { WorkspaceSelectionOrigin } from '../../../../workbench/services/sessions/common/workspaceSelection.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';

class NewSessionPickFolderQuickPickAction extends Action2 {

	constructor() {
		super({
			id: 'workbench.action.sessions.newSession.pickFolderQuickPick',
			title: localize2('sessions.newSession.pickFolderQuickPick.label', "New Session in Folder..."),
			category: CHAT_CATEGORY,
			f1: true,
			keybinding: {
				// Wins over the desktop Open File/Folder actions' Cmd+O when both match.
				weight: KeybindingWeight.SessionsContrib,
				when: IsSessionsWindowContext,
				primary: KeyMod.CtrlCmd | KeyCode.KeyO,
			},
			menu: {
				id: Menus.SidebarSessionsNew,
				group: '1_new',
				order: 20,
			},
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const folderPicker = accessor.get(IInstantiationService).createInstance(SessionFolderQuickPick);
		const sessionsService = accessor.get(ISessionsService);
		const composerService = accessor.get(INewSessionComposerService);
		const sessionsPartService = accessor.get(ISessionsPartService);
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const chatWindowService = accessor.get(IChatWindowService);
		const chatWindow = resolveChatWindow(accessor, args);

		const picked = await folderPicker.pick({
			placeHolder: localize('sessions.newSession.pickFolderQuickPick.placeholder', "Select a folder to start a new session in"),
		});
		if (!picked) {
			return;
		}

		const { folderUri, providerId } = picked;

		if (chatWindow) {
			await chatWindowService.openNewChat(chatWindow, { folder: { uri: folderUri, ...(providerId ? { providerId } : {}) } });
			return;
		}
		composerService.notifyUserWorkspaceSelection();
		const resolvedProviderId = providerId ?? sessionsManagementService.resolveWorkspace(folderUri)?.providerId;
		await sessionsService.openNewSession();
		const result = sessionsPartService.getActiveSessionView()?.selectWorkspace(folderUri, { providerId: resolvedProviderId, selectionOrigin: WorkspaceSelectionOrigin.User });
		if (result !== 'applied') {
			throw new Error(localize('sessions.newSession.pickFolderQuickPick.failed', "Unable to select the folder for the new session."));
		}
	}
}

registerAction2(NewSessionPickFolderQuickPickAction);
