/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ResourceMap } from '../../../../base/common/map.js';
import { equals } from '../../../../base/common/arrays.js';
import { ErrorNoTelemetry } from '../../../../base/common/errors.js';
import type { IObservable } from '../../../../base/common/observable.js';
import { dirname, extUriBiasedIgnorePathCase, IExtUri, joinPath } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { AGENTS_WORKSPACES_FOLDER, isSavedWorkspace } from '../../../../platform/workspace/common/workspace.js';
import { localize } from '../../../../nls.js';
import type { ISessionWorkspace } from './session.js';

/** The folder of the workspace files that the Agents window owns, next to the folder of VS Code's untitled workspaces. */
export function getOwnedSessionWorkspacesHome(environmentService: IEnvironmentService): URI {
	return joinPath(dirname(environmentService.untitledWorkspacesHome), AGENTS_WORKSPACES_FOLDER);
}

/**
 * Whether `uri` is a workspace file that {@link ISessionWorkspacesService.createWorkspace} wrote: `<home>/<id>/<name>.code-workspace`.
 * The home is next to the folder of VS Code's untitled workspaces and is compared as `isUntitledWorkspace` compares that one.
 */
export function isOwnedSessionWorkspaceFile(uri: URI, environmentService: IEnvironmentService): boolean {
	return extUriBiasedIgnorePathCase.isEqual(dirname(dirname(uri)), getOwnedSessionWorkspacesHome(environmentService));
}

/**
 * Whether trusting a session's workspace `workspaceFile` takes trusting the file itself, with its folders, as an editor
 * window trusts a workspace: a saved workspace file can carry settings and tasks of its own. An untitled workspace's file
 * is VS Code's own, and a file the Agents window owns is one it wrote itself, in the user data folder, whose trust is
 * that of its folders.
 */
export function isSessionWorkspaceFileTrustRequired(workspaceFile: URI, environmentService: IEnvironmentService): boolean {
	return isSavedWorkspace(workspaceFile, environmentService) && !isOwnedSessionWorkspaceFile(workspaceFile, environmentService);
}

/** What a dialog that asks to trust the folders of an agent session says, for one folder and for several. */
export function getSessionFoldersTrustMessages(): { readonly message: string; readonly pluralMessage: string } {
	return {
		message: localize('sessionsService.trustFolderMessage', "An agent session will be able to read files, run commands, and make changes in this folder."),
		pluralMessage: localize('sessionsService.trustFoldersMessage', "An agent session will be able to read files, run commands, and make changes in these folders."),
	};
}

/**
 * The name of the workspace file a session workspace was created in: the name the workspace has in `workspaces` now, also
 * after a rename, else the name the session recorded. `undefined` for a workspace created for folders alone, which is
 * named after its default folder. A session keeps the name after its folders change, as it keeps the workspace.
 */
export function getSessionWorkspaceFileName(workspace: ISessionWorkspace | undefined, workspaces?: Pick<ISessionWorkspacesService, 'getWorkspace'>): string | undefined {
	const workspaceConfig = workspace?.workspaceConfig;
	return workspaceConfig && (workspaces?.getWorkspace(workspaceConfig.uri)?.name || workspaceConfig.name || undefined);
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
	/** The workspace file. */
	readonly uri: URI;
	readonly name: string;
	/** The default folder is first. */
	readonly folders: readonly URI[];
	/** Whether a read skipped invalid or ambiguous folder entries. Unknown until the workspace file is read or created. */
	readonly skippedFolders?: boolean;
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

/**
 * When a recent folder or workspace was last used, so that the two can be listed together, most recently used first. The
 * Agents window's own uses are more recent than what only VS Code's history has.
 */
export interface IWorkspaceRecency {
	/**
	 * When the Agents window last used it, in milliseconds since the epoch; 0 for one it used but did not record when, such
	 * as a version before it recorded the time.
	 */
	readonly lastUsed?: number;
	/** Its position in VS Code's recently opened folders and workspaces, for one the Agents window did not use. */
	readonly historyIndex?: number;
}

/** Orders `a` before `b` when it was used more recently, see {@link IWorkspaceRecency}. */
export function compareWorkspaceRecency(a: IWorkspaceRecency, b: IWorkspaceRecency): number {
	if (a.lastUsed !== undefined || b.lastUsed !== undefined) {
		return (b.lastUsed ?? -1) - (a.lastUsed ?? -1);
	}
	return (a.historyIndex ?? Number.MAX_SAFE_INTEGER) - (b.historyIndex ?? Number.MAX_SAFE_INTEGER);
}

/** The workspace's file and the files it had before a rename, which existing sessions may still reference. */
export function getSessionWorkspaceUris(workspace: IRecentSessionWorkspace): readonly URI[] {
	return [workspace.uri, ...workspace.previousUris ?? []];
}

/** Whether `uri` is the workspace's file, now or before a rename. */
export function isSessionWorkspaceUri(workspace: IRecentSessionWorkspace, uri: URI, extUri: IExtUri): boolean {
	return getSessionWorkspaceUris(workspace).some(candidate => extUri.isEqual(candidate, uri));
}

/** Whether two lists of a workspace's folders have the same folders in the same order: the same default folder first. */
export function isSameSessionWorkspaceFolders(a: readonly URI[], b: readonly URI[], extUri: Pick<IExtUri, 'isEqual'>): boolean {
	return equals(a, b, (folder, other) => extUri.isEqual(folder, other));
}

/** A workspace file as it is read now. */
export interface IResolvedSessionWorkspaceFile extends IRecentSessionWorkspace {
	/** Whether folder entries of the file were not read, such as invalid ones or paths on a remote, so {@link folders} are not all of its folders. */
	readonly skippedFolders: boolean;
}

/** Appearance saved in a workspace file, or in application storage when it cannot be written there. */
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
	/** Eligible, unmanaged `.code-workspace` files from VS Code history: those used in the Agents window first, most recently used first, then the others most recently opened first. */
	readonly recentWorkspaceFiles: IObservable<readonly IRecentSessionWorkspace[]>;
	/** The managed workspaces followed by the eligible recent workspace files. */
	readonly workspaces: IObservable<readonly IRecentSessionWorkspace[]>;

	/** Looks up a catalogue entry by its current or previous URI. */
	getWorkspace(uri: URI): IRecentSessionWorkspace | undefined;

	/** Reads the current workspace file without adding it to the catalogue. */
	resolveWorkspaceFile(workspaceFile: URI): Promise<IResolvedSessionWorkspaceFile>;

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

	/** Records that a workspace was used now: a managed one also becomes the first of {@link managedWorkspaces}. */
	touchWorkspace(uri: URI): void;

	/** When each workspace of {@link workspaces} was last used, read at once for a list of them. */
	getRecencies(): ResourceMap<IWorkspaceRecency>;

	/** Reloads workspace files so that edits made outside the Agents window are reflected in the catalogue. */
	refresh(): Promise<void>;
}
