/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { IReader } from '../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { getSessionWorkspaceKind, IChat, ISession, SessionWorkspaceKind } from './session.js';
import { getSessionWorkspaceFileName, ISessionWorkspacesService } from './sessionWorkspaces.js';

export interface ISessionWorkspaceDisplayInfo {
	readonly label: string;
	readonly icon: ThemeIcon;
	readonly workingDirectoryPath: string | undefined;
	readonly branch: string | undefined;
	readonly worktreePending: boolean;
}

/**
 * Returns the workspace presentation shared by the command center and Files
 * pill, for the active chat's workspace, which may differ from the session's.
 * While `workspaces` are enabled, a workspace created in a workspace file is
 * labeled with the workspace's name, as the sessions list groups it.
 */
export function getSessionWorkspaceDisplayInfo(session: ISession | undefined, chat: IChat | undefined, reader: IReader, workspaces?: Pick<ISessionWorkspacesService, 'enabled' | 'workspaces' | 'getWorkspace'>): ISessionWorkspaceDisplayInfo | undefined {
	const workspace = chat?.workspace.read(reader);
	if (!workspace?.label) {
		return undefined;
	}

	let label = workspace.label;
	if (workspace.workspaceConfig && workspaces?.enabled.read(reader)) {
		// Follows a rename of the workspace
		workspaces.workspaces.read(reader);
		label = getSessionWorkspaceFileName(workspace, workspaces) ?? label;
	}

	const worktreePending = session?.worktreePending?.read(reader) ?? false;
	const kind = getSessionWorkspaceKind(workspace, worktreePending);
	const icon = workspace.typeIcon ?? (kind === SessionWorkspaceKind.Virtual ? Codicon.cloudCompact : kind === SessionWorkspaceKind.Folder ? Codicon.folderCompact : Codicon.worktreeCompact);
	const folder = workspace.folders[0];
	const branch = kind === SessionWorkspaceKind.Worktree && !worktreePending ? folder?.gitRepository?.branchName?.trim() || undefined : undefined;
	const workingDirectoryPath = worktreePending ? undefined : folder?.workingDirectory.fsPath;
	return { label, icon, workingDirectoryPath, branch, worktreePending };
}
