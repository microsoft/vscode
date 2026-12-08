/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { URI } from '../../../../../base/common/uri.js';
import { ServicesAccessor } from '../../../../../editor/browser/editorExtensions.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { CHAT_CATEGORY } from '../../../chat/browser/actions/chatActions.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { IChatWindowService } from '../../../chatWindow/browser/chatWindow.js';
import { resolveChatWindow } from '../../../chatWindow/browser/chatWindowLayoutActions.js';
import { Menus } from '../menus.js';
import { ISessionsNavigationService } from '../sessionsNavigationService.js';
import { ISessionsRecentWorkspacesService } from '../sessionsRecentWorkspacesService.js';

export interface IFolderQuickPickItem extends IQuickPickItem {
	readonly folderUri?: URI;
	/** The provider that previously resolved this folder, so re-picking it keeps the same provider association. */
	readonly providerId?: string;
	readonly browse?: boolean;
}

/** Builds the flat folder quick pick list: own recents, then VS Code recents (deduplicated), then Browse. */
export function buildFolderQuickPickItems(
	recentWorkspacesService: ISessionsRecentWorkspacesService,
	labelService: ILabelService,
): (IFolderQuickPickItem | IQuickPickSeparator)[] {
	const recents = recentWorkspacesService.getRecentWorkspaces();

	const items: (IFolderQuickPickItem | IQuickPickSeparator)[] = [];
	if (recents.length > 0) {
		items.push({ type: 'separator', label: localize('sessions.newSession.pickFolderQuickPick.recent', "Recent") });
		for (const { workspace, providerId } of recents) {
			const folderUri = workspace.folders[0]?.root;
			if (!folderUri) {
				continue;
			}
			items.push({
				folderUri,
				providerId,
				label: `$(${workspace.icon.id}) ${workspace.label}`,
				description: labelService.getUriLabel(folderUri, { relative: false }),
			});
		}
		items.push({ type: 'separator', label: '' });
	}

	items.push({
		label: `$(${Codicon.folderOpened.id}) ${localize('sessions.newSession.pickFolderQuickPick.browse', "Browse...")}`,
		browse: true,
	});

	return items;
}

/** The id of {@link NewSessionPickFolderQuickPickAction}, whose keybinding each window registers. */
export const NEW_SESSION_PICK_FOLDER_COMMAND_ID = 'workbench.action.sessions.newSession.pickFolderQuickPick';

/** The Agents window, or an editor window with AI features, which start sessions. */
const NewSessionInFolderEnabledContext = ContextKeyExpr.or(IsSessionsWindowContext, ChatContextKeys.enabled);

/**
 * Alternative entry point to the new-session workspace picker via {@link IQuickInputService.pick}: the new session starts
 * where the window starts new sessions ({@link ISessionsNavigationService.openNewSessionInFolder}), or in the chat window it
 * is run from.
 */
export class NewSessionPickFolderQuickPickAction extends Action2 {

	constructor() {
		super({
			id: NEW_SESSION_PICK_FOLDER_COMMAND_ID,
			title: localize2('sessions.newSession.pickFolderQuickPick.label', "New Session in Folder..."),
			category: CHAT_CATEGORY,
			f1: true,
			precondition: NewSessionInFolderEnabledContext,
			menu: {
				id: Menus.SidebarSessionsNew,
				group: '1_new',
				order: 20,
				when: NewSessionInFolderEnabledContext,
			},
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const quickInputService = accessor.get(IQuickInputService);
		const recentWorkspacesService = accessor.get(ISessionsRecentWorkspacesService);
		const labelService = accessor.get(ILabelService);
		const fileDialogService = accessor.get(IFileDialogService);
		const navigationService = accessor.get(ISessionsNavigationService);
		const chatWindowService = accessor.get(IChatWindowService);
		const chatWindow = resolveChatWindow(accessor, args);

		const items = buildFolderQuickPickItems(recentWorkspacesService, labelService);

		const picked = await quickInputService.pick(items, {
			placeHolder: localize('sessions.newSession.pickFolderQuickPick.placeholder', "Select a folder to start a new session in"),
			matchOnDescription: true,
		});
		if (!picked) {
			return;
		}

		let folderUri = picked.folderUri;
		let providerId = picked.providerId;
		if (picked.browse) {
			const result = await fileDialogService.showOpenDialog({
				canSelectFolders: true,
				canSelectFiles: false,
				canSelectMany: false,
			});
			folderUri = result?.[0];
			providerId = undefined;
		}
		if (!folderUri) {
			return;
		}

		if (chatWindow) {
			await chatWindowService.openNewChat(chatWindow, { folder: { uri: folderUri, ...(providerId ? { providerId } : {}) } });
			return;
		}
		await navigationService.openNewSessionInFolder(folderUri, providerId);
	}
}
