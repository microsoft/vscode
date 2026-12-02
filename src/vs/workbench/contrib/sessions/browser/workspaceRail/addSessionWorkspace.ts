/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { Schemas } from '../../../../../base/common/network.js';
import { basename, IExtUri } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { WORKSPACE_FILTER } from '../../../../../platform/workspace/common/workspace.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService, SessionWorkspaceError } from '../../common/sessionWorkspaces.js';
import { IRecentWorkspace } from '../sessionsRecentWorkspacesService.js';
import { getSessionWorkspaceIcon } from '../workspaceEditor/sessionWorkspaceAppearance.js';

/** A folder that a new workspace can have. */
export interface IWorkspaceFolderCandidate {
	readonly folder: URI;
	readonly label: string;
}

/**
 * The folders on this computer that a new workspace is offered to start from, each once: those worked in recently, the
 * most recent first, then the projects of `sessions` that are not archived. A session in a worktree works in its
 * repository's project, which is what is offered. A workspace file lists its folders by path, so only folders on this
 * computer are offered.
 */
export function getWorkspaceFolderCandidates(recents: readonly IRecentWorkspace[], sessions: readonly ISession[], extUri: IExtUri): IWorkspaceFolderCandidate[] {
	const seen = new Set<string>();
	const candidates: IWorkspaceFolderCandidate[] = [];
	const add = (folder: URI, label: string) => {
		const key = extUri.getComparisonKey(folder);
		if (folder.scheme === Schemas.file && !seen.has(key)) {
			seen.add(key);
			candidates.push({ folder, label });
		}
	};
	for (const { workspace } of recents) {
		add(workspace.folders[0]?.root ?? workspace.uri, workspace.label);
	}
	for (const session of sessions) {
		if (session.isArchived.get()) {
			continue;
		}
		for (const folder of session.workspace.get()?.folders ?? []) {
			const project = folder.gitRepository?.uri ?? folder.root;
			add(project, basename(project));
		}
	}
	return candidates;
}

/**
 * Adds the workspace of a `.code-workspace` file that the user picks, such as one of an editor window: one worked in
 * recently that the window does not have yet, or a file they browse for.
 */
export async function openSessionWorkspaceFile(accessor: ServicesAccessor): Promise<IRecentSessionWorkspace | undefined> {
	const instantiationService = accessor.get(IInstantiationService);
	const quickInputService = accessor.get(IQuickInputService);
	const fileDialogService = accessor.get(IFileDialogService);
	const labelService = accessor.get(ILabelService);
	type WorkspaceFilePick = IQuickPickItem & { readonly workspace?: IRecentSessionWorkspace };
	// The workspaces of editor windows that the window does not have yet
	const existing = accessor.get(ISessionWorkspacesService).recentWorkspaceFiles.get().map((workspace): WorkspaceFilePick => ({
		workspace,
		label: workspace.name,
		description: workspace.folders.map(folder => labelService.getUriLabel(folder, { relative: false })).join(', '),
		iconClass: ThemeIcon.asClassName(getSessionWorkspaceIcon(workspace.icon)),
	}));
	let file: URI | undefined;
	if (existing.length) {
		const browse: WorkspaceFilePick = { label: localize('openWorkspaceFile.browse', "Browse..."), iconClass: ThemeIcon.asClassName(Codicon.folderOpened) };
		const items: (WorkspaceFilePick | IQuickPickSeparator)[] = [{ type: 'separator', label: localize('openWorkspaceFile.editorWorkspaces', "Editor Workspaces") }, ...existing, { type: 'separator' }, browse];
		const picked = await quickInputService.pick(items, {
			title: localize('openWorkspaceFile.title', "Open Workspace File"),
			placeHolder: localize('openWorkspaceFile.pick', "Select a workspace of an editor window to add"),
			matchOnDescription: true,
		});
		if (!picked) {
			return undefined;
		}
		file = picked.workspace?.uri;
	}
	file ??= (await fileDialogService.showOpenDialog({
		title: localize('openWorkspaceFile.title', "Open Workspace File"),
		filters: WORKSPACE_FILTER,
		canSelectFiles: true,
		canSelectFolders: false,
		canSelectMany: false,
	}))?.at(0);
	return file ? instantiationService.invokeFunction(openExistingWorkspace, file) : undefined;
}

/** Adds the workspace of an existing `.code-workspace` file as it is: with the file's own name and folders. */
async function openExistingWorkspace(accessor: ServicesAccessor, workspaceFile: URI): Promise<IRecentSessionWorkspace | undefined> {
	const notificationService = accessor.get(INotificationService);
	const logService = accessor.get(ILogService);
	const labelService = accessor.get(ILabelService);
	try {
		return await accessor.get(ISessionWorkspacesService).openWorkspace(workspaceFile);
	} catch (error) {
		logService.error(error);
		// A refusal of the workspaces service explains itself; any other error stays in the log
		notificationService.error(error instanceof SessionWorkspaceError ? error.message : localize('addWorkspace.openFailed', "Could not add the workspace of '{0}'. See the log for details.", labelService.getUriLabel(workspaceFile, { relative: false })));
		return undefined;
	}
}
