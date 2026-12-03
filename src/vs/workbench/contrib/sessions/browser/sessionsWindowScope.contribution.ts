/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { applyEdits, setProperty } from '../../../../base/common/jsonEdit.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspacesService } from '../../../../platform/workspaces/common/workspaces.js';
import { IsSessionsWindowContext, WorkbenchModeContext } from '../../../common/contextkeys.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';
import { Menus } from './menus.js';
import { ISessionGroupsService } from './sessionGroupsService.js';
import { ISessionLabelsService } from './sessionLabelsService.js';
import { ISessionsWindowScope, ISessionsWindowScopeService, SESSIONS_WINDOW_SCOPE_PROPERTY } from './sessionsWindowScope.js';
import { ISessionGroupItem, ISessionSection, SessionGroupIsComparisonContext, SessionSectionTypeContext } from './views/sessionsListCommon.js';

/** The name, icon and color of the workspace of a window with a scope, as a `.code-workspace` file stores them. */
interface IScopeWorkspaceAppearance {
	readonly name: string;
	readonly icon?: string;
	readonly color?: string;
}

/**
 * Opens a new editor window on an untitled workspace that records `scope`, so that its Sessions list shows only the scope's
 * sessions. The workspace is named after the label or group, with its icon and color, and closing the window asks to save
 * it under that name or delete it.
 */
async function openSessionsWindowScopeInNewWindow(accessor: ServicesAccessor, scope: ISessionsWindowScope, appearance: IScopeWorkspaceAppearance): Promise<void> {
	const workspacesService = accessor.get(IWorkspacesService);
	const fileService = accessor.get(IFileService);
	const hostService = accessor.get(IHostService);

	const workspace = await workspacesService.createUntitledWorkspace([]);
	let contents = (await fileService.readFile(workspace.configPath)).value.toString();
	const formattingOptions = { insertSpaces: false, tabSize: 4, eol: '\n' };
	for (const [property, value] of [['name', appearance.name], ['icon', appearance.icon], ['color', appearance.color], [SESSIONS_WINDOW_SCOPE_PROPERTY, { labels: scope.labels, groups: scope.groups }]] as const) {
		if (value !== undefined) {
			contents = applyEdits(contents, setProperty(contents, [property], value, formattingOptions));
		}
	}
	await fileService.writeFile(workspace.configPath, VSBuffer.fromString(contents));
	await hostService.openWindow([{ workspaceUri: workspace.configPath }], { forceNewWindow: true });
}

/** Editor windows in Agents mode offer opening a label or a group in a window of its own. */
const OffersScopeWindowContext = ContextKeyExpr.and(ChatContextKeys.enabled, IsSessionsWindowContext.negate(), WorkbenchModeContext.isEqualTo('agents'));

registerAction2(class OpenSessionLabelInNewWindowAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.openLabelInNewWindow',
			title: localize2('openLabelInNewWindow', "Open in New Window"),
			precondition: ChatContextKeys.enabled,
			menu: [{
				id: Menus.SessionSectionContext,
				group: 'navigation',
				order: 1,
				when: ContextKeyExpr.and(OffersScopeWindowContext, ContextKeyExpr.equals(SessionSectionTypeContext.key, 'label')),
			}],
		});
	}

	override async run(accessor: ServicesAccessor, sectionOrLabelId?: ISessionSection | string): Promise<void> {
		const label = typeof sectionOrLabelId === 'string' ? accessor.get(ISessionLabelsService).getLabel(sectionOrLabelId) : sectionOrLabelId?.sessionLabel;
		if (label) {
			await openSessionsWindowScopeInNewWindow(accessor, { labels: [label.id], groups: [] }, { name: label.name, icon: Codicon.tag.id, color: label.color });
		}
	}
});

registerAction2(class OpenSessionGroupInNewWindowAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.openGroupInNewWindow',
			title: localize2('openGroupInNewWindow', "Open in New Window"),
			precondition: ChatContextKeys.enabled,
			menu: [{
				id: Menus.SessionGroupContext,
				group: 'navigation',
				order: 1,
				when: ContextKeyExpr.and(OffersScopeWindowContext, SessionGroupIsComparisonContext.negate()),
			}],
		});
	}

	override async run(accessor: ServicesAccessor, groupItem?: ISessionGroupItem): Promise<void> {
		if (groupItem) {
			const group = groupItem.group;
			await openSessionsWindowScopeInNewWindow(accessor, { labels: [], groups: [group.id] }, { name: group.name, icon: group.icon, color: group.color });
		}
	}
});

/** A session started in a window with a scope gets the scope's labels and joins its first group. */
class SessionsWindowScopeContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsWindowScope';

	constructor(
		@ISessionsWindowScopeService scopeService: ISessionsWindowScopeService,
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
		@ISessionLabelsService labelsService: ISessionLabelsService,
		@ISessionGroupsService groupsService: ISessionGroupsService,
	) {
		super();
		this._register(sessionsManagementService.onDidStartSession(session => {
			const scope = scopeService.scope.get();
			if (!scope) {
				return;
			}
			const labelIds = scope.labels.filter(labelId => labelsService.getLabel(labelId));
			if (labelIds.length > 0) {
				labelsService.updateSessionLabels([session.sessionId], { add: labelIds });
			}
			const groupId = scope.groups.find(groupId => groupsService.getGroup(groupId));
			if (groupId && !groupsService.getGroupOfSession(session.sessionId)) {
				groupsService.addToGroup([session.sessionId], groupId);
			}
		}));
	}
}

registerWorkbenchContribution2(SessionsWindowScopeContribution.ID, SessionsWindowScopeContribution, WorkbenchPhase.AfterRestored);
