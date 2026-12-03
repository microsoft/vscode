/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { DEFAULT_EDITOR_ASSOCIATION } from '../../../common/editor.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ICopilotHomeService } from '../../../services/environment/common/copilotHomeService.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { SessionsCategories } from '../common/categories.js';
import { SESSIONS_LIST_INBOX_ENABLED_SETTING, SESSIONS_LIST_INBOX_PRIORITIES_HINT_SETTING, SESSIONS_LIST_INBOX_PRIORITIES_SETTING } from '../common/sessionConfig.js';
import { EDIT_INBOX_PRIORITIES_COMMAND_ID, getInboxPrioritiesFile, HIDE_INBOX_PRIORITIES_HINT_COMMAND_ID, ISessionInboxDecisionsService } from '../common/sessionInboxDecisions.js';
import { Menus } from './menus.js';
import { SessionsGrouping } from './views/sessionsListCommon.js';
import { ChatViewSessionsListTitleContext, SessionsViewGroupingContext } from './views/sessionsView.js';

const prioritiesAvailable = ContextKeyExpr.and(
	ChatContextKeys.enabled,
	ContextKeyExpr.equals(`config.${SESSIONS_LIST_INBOX_ENABLED_SETTING}`, true),
	ContextKeyExpr.equals(`config.${SESSIONS_LIST_INBOX_PRIORITIES_SETTING}`, true),
);
const inInbox = ContextKeyExpr.and(prioritiesAvailable, SessionsViewGroupingContext.isEqualTo(SessionsGrouping.Inbox));

/** A new file's guidance and example sit in a comment, so they add no priority until the user writes one. */
function getNewInboxPrioritiesFileContent(): string {
	return [
		'<!--',
		localize('inboxPriorities.newFileGuidance', "Write each thing you are working on as a heading, optionally followed by a description. Inbox lists sessions that match one of these priorities first. This comment is ignored, so the example below adds no priority."),
		'',
		`## ${localize('inboxPriorities.newFileExampleHeading', "Keyboard navigation")}`,
		localize('inboxPriorities.newFileExampleDescription', "Arrow keys, Home and End in lists and trees."),
		'-->',
		'',
		'',
	].join('\n');
}

registerAction2(class EditInboxPrioritiesAction extends Action2 {
	constructor() {
		super({
			id: EDIT_INBOX_PRIORITIES_COMMAND_ID,
			title: localize2('editInboxPriorities', "Edit Inbox Priorities..."),
			category: SessionsCategories.Sessions,
			f1: true,
			precondition: prioritiesAvailable,
			menu: [
				{ id: Menus.SidebarSessionsHeader, group: '2_inbox', order: 0, when: inInbox },
				{ id: MenuId.ViewTitle, group: '2_inbox', order: 0, when: ContextKeyExpr.and(inInbox, ChatViewSessionsListTitleContext) },
			],
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const fileService = accessor.get(IFileService);
		const editorService = accessor.get(IEditorService);
		const file = getInboxPrioritiesFile(accessor.get(ICopilotHomeService).home);
		accessor.get(ISessionInboxDecisionsService).dismissPrioritiesHint();
		try {
			await fileService.createFile(file, VSBuffer.fromString(getNewInboxPrioritiesFileContent()), { overwrite: false });
		} catch (error) {
			// The file exists already: open it as it is.
			if (toFileOperationResult(error) !== FileOperationResult.FILE_MODIFIED_SINCE) {
				throw error;
			}
		}
		// The text editor, so the file opens ready to edit; the Markdown Editor may open it read-only.
		await editorService.openEditor({ resource: file, options: { pinned: true, override: DEFAULT_EDITOR_ASSOCIATION.id } });
	}
});

registerAction2(class HideInboxPrioritiesHintAction extends Action2 {
	constructor() {
		super({
			id: HIDE_INBOX_PRIORITIES_HINT_COMMAND_ID,
			title: localize2('hideInboxPrioritiesHint', "Hide Inbox Priorities Hint"),
			category: SessionsCategories.Sessions,
			f1: true,
			precondition: ContextKeyExpr.and(prioritiesAvailable, ContextKeyExpr.equals(`config.${SESSIONS_LIST_INBOX_PRIORITIES_HINT_SETTING}`, true)),
		});
	}

	run(accessor: ServicesAccessor): void {
		accessor.get(ISessionInboxDecisionsService).dismissPrioritiesHint();
	}
});
