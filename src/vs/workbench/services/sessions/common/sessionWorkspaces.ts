/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ErrorNoTelemetry } from '../../../../base/common/errors.js';
import { isValidBasename } from '../../../../base/common/extpath.js';
import type { IObservable } from '../../../../base/common/observable.js';
import { isWindows } from '../../../../base/common/platform.js';
import { dirname, joinPath } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { WORKSPACE_SUFFIX } from '../../../../platform/workspace/common/workspace.js';

/** The folder the workspace files that the Agents window owns are kept in, beside VS Code's untitled workspaces. */
export function getOwnedSessionWorkspacesHome(untitledWorkspacesHome: URI): URI {
	return joinPath(dirname(untitledWorkspacesHome), 'AgentsWorkspaces');
}

/**
 * How a window that shows a label or group of the Sessions list is named wherever it is listed, such as in Open Recent: for
 * the Agents, as the Agents window is, and not as the workspace file it is kept in.
 */
export function getAgentsWorkspaceLabel(name: string): string {
	return localize('agentsWorkspaceLabel', "{0} (Agents)", name);
}

/** A file name for an owned workspace file, so that VS Code names its window after the workspace. */
export function toOwnedSessionWorkspaceFileName(name: string, isWindowsOS: boolean = isWindows): string {
	const sanitized = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^\.+/, '').trim();
	const fileName = `${sanitized}${WORKSPACE_SUFFIX}`;
	// Names that the file system reserves, such as `CON` on Windows
	return sanitized && isValidBasename(fileName, isWindowsOS) ? fileName : `workspace${WORKSPACE_SUFFIX}`;
}

/**
 * Why {@link ISessionWorkspacesService} refused a change, with a localized message to show to the user as it is:
 * - `foldersUnknown`: a workspace file has folder paths that may be on a remote, and VS Code's recently opened list, which tells, cannot be read.
 * - `noTrash`: a user's workspace file cannot be moved to the trash, and is never deleted permanently.
 * - `folderNotWorkspaceFile`: what is to be deleted as a workspace file is a folder.
 * - `readOnly`: a workspace file cannot be written, as it or its file system is read-only.
 */
export class SessionWorkspaceError extends ErrorNoTelemetry {
	constructor(message: string, readonly code: 'foldersUnknown' | 'noTrash' | 'folderNotWorkspaceFile' | 'readOnly') {
		super(message);
	}
}

/** A workspace known to the sessions catalogue. File-backed names and folders come from the workspace file, never from session metadata. */
export interface IRecentSessionWorkspace {
	/** The workspace file, or the folder URI for a standalone folder, which only a workspace created before workspaces always had a file can be. */
	readonly uri: URI;
	readonly name: string;
	/** The default folder is first. */
	readonly folders: readonly URI[];
	/** Whether the Agents window owns the workspace file. */
	readonly owned: boolean;
	/** Whether the workspace file could not be read; any displayed name and folders are from its last successful read. */
	readonly missing?: boolean;
	/** With {@link missing}, whether the workspace file exists but could not be read, such as a file that is not valid JSON, rather than being gone. */
	readonly unreadable?: boolean;
	/** Earlier workspace-file URIs that existing sessions may still reference. */
	readonly previousUris?: readonly URI[];
	readonly icon?: string;
	readonly color?: string;
}

/** Appearance saved in a workspace file, or in application storage for a standalone folder. */
export interface ISessionWorkspaceAppearance {
	/** The ID of a registered icon. */
	readonly icon?: string;
	/** A theme color ID or an RGB hex color. */
	readonly color?: string;
}

/** Omitted fields are unchanged. */
export interface ISessionWorkspaceUpdate {
	readonly name?: string;
	/** The new ordered set of folders, with the default folder first. */
	readonly folders?: readonly URI[];
	/** Pass `null` to clear the custom icon. */
	readonly icon?: string | null;
	/** Pass `null` to clear the custom color. */
	readonly color?: string | null;
}

/** Controls whether removal also disposes of the workspace file. */
export interface ISessionWorkspaceRemoveOptions {
	/** Also move the `.code-workspace` file to the trash. */
	readonly deleteFile?: boolean;
}

export const ISessionWorkspacesService = createDecorator<ISessionWorkspacesService>('sessionWorkspacesService');

/** Owns the workspace catalogue and edits to workspace files, independently of the sessions that use them. */
export interface ISessionWorkspacesService {
	readonly _serviceBrand: undefined;

	/** Whether workspace support is enabled. */
	readonly enabled: IObservable<boolean>;
	/** Workspaces created or explicitly opened in the Agents window, most recently used first. */
	readonly managedWorkspaces: IObservable<readonly IRecentSessionWorkspace[]>;
	/** Eligible, unmanaged `.code-workspace` files from VS Code history, most recently opened first. */
	readonly recentWorkspaceFiles: IObservable<readonly IRecentSessionWorkspace[]>;
	/** The managed workspaces followed by the eligible recent workspace files. */
	readonly workspaces: IObservable<readonly IRecentSessionWorkspace[]>;

	/** Looks up a catalogue entry by its current or previous URI. */
	getWorkspace(uri: URI): IRecentSessionWorkspace | undefined;

	/** Reads the current workspace file without adding it to the catalogue. */
	resolveWorkspaceFile(workspaceFile: URI): Promise<IRecentSessionWorkspace>;

	/**
	 * Creates a workspace with at least one folder, in an owned workspace file of its own also for one folder, so it is never
	 * the folder itself: several workspaces can have the same folder, and a folder without a workspace stays listed as it is.
	 */
	createWorkspace(name: string, folders: readonly URI[], appearance?: ISessionWorkspaceAppearance): Promise<IRecentSessionWorkspace>;

	/** Applies edits while preserving unrelated workspace-file content. The result may have a different URI. */
	updateWorkspace(uri: URI, update: ISessionWorkspaceUpdate): Promise<IRecentSessionWorkspace>;

	/**
	 * Writes the missing file of a workspace again, from the name, folders, icon and color known of the workspace. A file
	 * that exists again meanwhile, such as one restored elsewhere, is kept as it is, and the workspace takes what it has.
	 */
	restoreWorkspaceFile(uri: URI): Promise<IRecentSessionWorkspace>;

	/** Removes a workspace from the Agents window catalogue without changing VS Code history. */
	removeWorkspace(uri: URI, options?: ISessionWorkspaceRemoveOptions): Promise<void>;

	/** Reads an existing workspace file and adds it to the managed catalogue. */
	openWorkspace(workspaceFile: URI): Promise<IRecentSessionWorkspace>;

	/** Marks a managed workspace as the most recently used. */
	touchWorkspace(uri: URI): void;

	/** Reloads workspace files so that edits made outside the Agents window are reflected in the catalogue. */
	refresh(): Promise<void>;
}
