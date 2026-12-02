/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ErrorNoTelemetry } from '../../../../base/common/errors.js';
import type { IObservable } from '../../../../base/common/observable.js';
import { basename } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import type { ISessionWorkspaceConfig } from '../../../services/sessions/common/session.js';

/**
 * Why {@link ISessionWorkspacesService} refused a change, with a localized message to show to the user as it is:
 * - `foldersUnknown`: a workspace file has folder paths that may be on a remote, and VS Code's recently opened list, which tells, cannot be read.
 * - `noTrash`: a user's workspace file cannot be moved to the trash, and is never deleted permanently.
 * - `folderNotWorkspaceFile`: what is to be deleted as a workspace file is a folder.
 */
export class SessionWorkspaceError extends ErrorNoTelemetry {
	constructor(message: string, readonly code: 'foldersUnknown' | 'noTrash' | 'folderNotWorkspaceFile') {
		super(message);
	}
}

/** A workspace known to the Agents window. File-backed names and folders come from the workspace file, never from session metadata. */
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
	/**
	 * Other workspace-file URIs that sessions of the workspace may reference: those its file had before, and an editor
	 * window's untitled workspace that it was made for (see {@link ISessionWorkspacesService.adoptWorkspace}).
	 */
	readonly previousUris?: readonly URI[];
	readonly icon?: string;
	readonly color?: string;
	/**
	 * What the user wrote to tell the agent how the workspace's folders relate, as its workspace file has it. It is sent
	 * to the agent with the sessions created in the workspace.
	 */
	readonly description?: string;
}

/**
 * The workspace configuration that a session created in `workspace` records: its file, name and folders, and its
 * description, which the agent is told. Only for a workspace with a workspace file and a folder.
 */
export function toSessionWorkspaceConfig(workspace: IRecentSessionWorkspace): ISessionWorkspaceConfig {
	return { uri: workspace.uri, name: workspace.name, folders: workspace.folders, ...(workspace.description ? { description: workspace.description } : {}) };
}

/** The name a new workspace of `folders` starts with: its folder's, both of its two folders', else its first folder's and how many more it has. */
export function getDefaultWorkspaceName(folders: readonly URI[]): string {
	const names = folders.map(folder => basename(folder));
	if (names.length <= 1) {
		return names[0] ?? '';
	}
	return names.length === 2
		? localize('addWorkspace.nameOfTwo', "{0} + {1}", names[0], names[1])
		: localize('addWorkspace.nameOfMany', "{0} + {1} more", names[0], names.length - 1);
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
	/** The description; `null` or an empty one removes it. Only a workspace with a workspace file has one. */
	readonly description?: string | null;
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
	createWorkspace(name: string, folders: readonly URI[], appearance?: ISessionWorkspaceAppearance, description?: string): Promise<IRecentSessionWorkspace>;

	/** Applies edits while preserving unrelated workspace-file content. The result may have a different URI. */
	updateWorkspace(uri: URI, update: ISessionWorkspaceUpdate): Promise<IRecentSessionWorkspace>;

	/** Removes a workspace from the Agents window catalogue without changing VS Code history. */
	removeWorkspace(uri: URI, options?: ISessionWorkspaceRemoveOptions): Promise<void>;

	/** Reads an existing workspace file and adds it to the managed catalogue. */
	openWorkspace(workspaceFile: URI): Promise<IRecentSessionWorkspace>;

	/**
	 * The managed workspace that the sessions created in an editor window's workspace belong to, adding it to the
	 * catalogue where it is not there yet, as opening the Agents window from that editor window does:
	 * - A `.code-workspace` file becomes the managed workspace it is, unless the user removed it.
	 * - An untitled workspace is a scratch file of the editor window's, with no name of its own. It gets the managed
	 *   workspace of exactly `folders`, in any order: one the catalogue has, else a new one named after them, unless the
	 *   user removed the one it had. Its file is then another file of that workspace's
	 *   ({@link IRecentSessionWorkspace.previousUris}), so the sessions created in either list together.
	 * - Without `workspaceFile`, as for an untitled workspace whose file is not known, it is the managed workspace of
	 *   exactly `folders`, which is created where the catalogue has none.
	 *
	 * `undefined` where there is none to add: for a workspace the user removed, a file that is no workspace file, an
	 * untitled workspace of one folder, which is that folder, or folders that are not on this computer, which a
	 * workspace file cannot list. Rejects when the workspace file cannot be read, or one cannot be created.
	 */
	adoptWorkspace(workspaceFile: URI | undefined, folders: readonly URI[]): Promise<IRecentSessionWorkspace | undefined>;

	/** Marks a managed workspace as the most recently used. */
	touchWorkspace(uri: URI): void;

	/** Reloads workspace files so that edits made outside the Agents window are reflected in the catalogue. */
	refresh(): Promise<void>;
}
