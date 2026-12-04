/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './searchEditorEmptyState.contribution.js';
import { getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { dirname } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight, KeybindingsRegistry } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { AccessibilityVerbositySettingId } from '../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { ExplorerFolderContext, SESSIONS_FILES_VIEW_ID } from '../../../../workbench/contrib/files/common/files.js';
import { IExplorerService } from '../../../../workbench/contrib/files/browser/files.js';
import { OpenEditorCommandId } from '../../../../workbench/contrib/searchEditor/browser/constants.js';
import { registerSearchEditorPane } from '../../../../workbench/contrib/searchEditor/browser/searchEditor.contribution.js';
import { resolveResourcesForSearchIncludes } from '../../../../workbench/services/search/common/queryBuilder.js';
import { InSessionsChatSearch } from './chatSearchWidget.js';
import { SessionsSearchEditor } from './sessionsSearchEditor.js';

registerSearchEditorPane(SessionsSearchEditor);

AccessibleViewRegistry.register({
	name: 'sessionsChatSearch',
	type: AccessibleViewType.Help,
	priority: 110,
	when: InSessionsChatSearch,
	getProvider() {
		const focused = getActiveElement();
		return new AccessibleContentProvider(AccessibleViewProviderId.SearchHelp, { type: AccessibleViewType.Help },
			() => localize('chatSearch.help', "Search prompts and replies in listed chats. Type a word and press Enter. Press Down Arrow to reach the results, use the arrow keys to choose a match, and press Enter to open that turn. Escape returns to the search field. To search files instead, move to the Search in radio group and choose Files."),
			() => { if (isHTMLElement(focused) && focused.isConnected) { focused.focus(); } }, AccessibilityVerbositySettingId.Find);
	},
});

KeybindingsRegistry.registerKeybindingRule({
	id: OpenEditorCommandId,
	primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyF,
	weight: KeybindingWeight.WorkbenchContrib,
});

MenuRegistry.appendMenuItem(MenuId.ViewTitle, {
	command: {
		id: OpenEditorCommandId,
		title: localize2('openSearch', "Search"),
		icon: Codicon.search,
	},
	group: '1_files',
	order: 0,
	when: ContextKeyExpr.equals('view', SESSIONS_FILES_VIEW_ID),
});

MenuRegistry.appendMenuItem(MenuId.MenubarViewMenu, {
	command: {
		id: OpenEditorCommandId,
		title: localize({ key: 'miSearch', comment: ['&& denotes a mnemonic'] }, "&&Search"),
	},
	group: '4_auxbar',
	order: 1,
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'sessions.files.action.findInFolder',
			title: localize2('findInFolder', "Find in Folder..."),
			menu: {
				id: MenuId.ExplorerContext,
				group: '4_search',
				order: 10,
				when: ExplorerFolderContext,
			},
		});
	}

	async run(accessor: ServicesAccessor, resource?: URI) {
		const explorerService = accessor.get(IExplorerService);
		const fileService = accessor.get(IFileService);
		const contextService = accessor.get(IWorkspaceContextService);
		const commandService = accessor.get(ICommandService);

		const resources = resource ? [resource] : explorerService.getContext(true).map(item => item.resource);
		const results = await fileService.resolveAll(resources.map(resource => ({ resource })));
		const folders: URI[] = [];

		for (const result of results) {
			if (result.success && result.stat) {
				folders.push(result.stat.isDirectory ? result.stat.resource : dirname(result.stat.resource));
			}
		}

		const filesToInclude = resolveResourcesForSearchIncludes(folders, contextService);
		await commandService.executeCommand(OpenEditorCommandId, {
			filesToInclude: filesToInclude.join(', '),
			showIncludesExcludes: true,
			location: 'reuse',
		});
	}
});
