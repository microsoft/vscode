/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceFolderCreationData } from '../../../../platform/workspaces/common/workspaces.js';
import { URI } from '../../../../base/common/uri.js';
import { IAnyWorkspaceIdentifier, IWorkspaceIdentifier } from '../../../../platform/workspace/common/workspace.js';
import { FolderLocationChangeReason } from '../../../../platform/workspace/common/folderLocations.js';

export const IWorkspaceEditingService = createDecorator<IWorkspaceEditingService>('workspaceEditingService');

/**
 * An event that is fired after entering a workspace. Clients can join the entering
 * by providing a promise from the join method. This allows for long running operations
 * to complete (e.g. to migrate data into the new workspace) before the workspace
 * is fully entered.
 */
export interface IDidEnterWorkspaceEvent {
	readonly oldWorkspace: IAnyWorkspaceIdentifier;
	readonly newWorkspace: IAnyWorkspaceIdentifier;

	join(promise: Promise<void>): void;
}

/**
 * An event that is fired before folders the user removes, or the folder whose location the user switches, leave the workspace.
 * What runs against these folders can ask the user to confirm.
 */
export interface IWillRemoveFoldersEvent {

	/**
	 * The folders about to be removed. A location switch removes the folder at its current location.
	 */
	readonly folders: readonly URI[];

	/**
	 * Asks the user to confirm. `reasons` are shown to the user: nothing is asked for when they are `undefined` or empty.
	 * `stop` runs when the user confirms, before the folders are removed, to stop what the reasons are about.
	 */
	veto(reasons: string | readonly string[] | undefined | Promise<string | readonly string[] | undefined>, stop?: () => Promise<void>): void;
}

/**
 * Options of {@link IWorkspaceEditingService.removeFolders} and {@link IWorkspaceEditingService.updateFolders}.
 */
export interface IWorkspaceFoldersEditOptions {

	/**
	 * When `true`, errors are bubbled up. Otherwise, the service handles the error with proper message and action.
	 */
	readonly donotNotifyError?: boolean;

	/**
	 * When `true`, the user is not asked to confirm when something runs against the removed folders ({@link IWorkspaceEditingService.onWillRemoveFolders}).
	 * Callers that must not ask, such as an extension or an unattended request, pass `force`. Otherwise, the user is asked.
	 */
	readonly force?: boolean;
}

export interface IWorkspaceEditingService {

	readonly _serviceBrand: undefined;

	/**
	 * Fired before folders leave the workspace through {@link removeFolders}, {@link updateFolders} or {@link setFolderLocation},
	 * unless the caller forces the change. Removals that do not go through this service, such as an edit of the workspace file, are not fired for.
	 */
	readonly onWillRemoveFolders: Event<IWillRemoveFoldersEvent>;

	/**
	 * Fired after the workspace is entered. Allows listeners to join the
	 * entering with a promise to migrate data into this new workspace.
	 */
	readonly onDidEnterWorkspace: Event<IDidEnterWorkspaceEvent>;

	/**
	 * Add folders to the existing workspace.
	 * When `donotNotifyError` is `true`, error will be bubbled up otherwise, the service handles the error with proper message and action
	 */
	addFolders(folders: IWorkspaceFolderCreationData[], donotNotifyError?: boolean): Promise<void>;

	/**
	 * Remove folders from the existing workspace
	 */
	removeFolders(folders: URI[], options?: IWorkspaceFoldersEditOptions): Promise<void>;

	/**
	 * Allows to add and remove folders to the existing workspace at once.
	 */
	updateFolders(index: number, deleteCount?: number, foldersToAdd?: IWorkspaceFolderCreationData[], options?: IWorkspaceFoldersEditOptions): Promise<void>;

	/**
	 * Moves the folder to `location`; pass the `uri` of the workspace's single-folder identifier
	 * (`toWorkspaceIdentifier`) to return it to its own location. The workspace identity (id, storage, extension state) is unchanged. Any other
	 * `location` must be resolved by a registered `IWorkspaceFolderLocationProvider`.
	 * Only supported for single local folder workspaces.
	 * If the workspace is trusted and the destination is not (and no built-in provider vouches for it),
	 * the user is asked once; declining still switches, in Restricted Mode. Returning to the primary location
	 * follows the same rule with the primary's own trust. A request superseded before its trust grant starts
	 * persists no trust; a grant that already started completes, but the superseded switch is not applied.
	 * `options.folder` optionally names the folder to move by its current `uri`; it must match
	 * the folder of the workspace. Multi-root workspaces are not supported yet.
	 *
	 * Unless `options.force` is `true`, the user is asked to confirm when something runs against the current location ({@link onWillRemoveFolders}).
	 *
	 * When `options.ifIdle` is `true`, the call does nothing if another switch is still in flight,
	 * so that background callers never override a switch requested by the user.
	 */
	setFolderLocation(location: URI, options?: { readonly ifIdle?: boolean; readonly reason?: FolderLocationChangeReason; readonly folder?: URI; readonly force?: boolean }): Promise<void>;

	/**
	 * Names the workspace after what its folders follow, such as the workspace file of the session whose folders the
	 * Agents workspace mounts; `undefined` gives it its own name back. Only a workspace whose folders follow something
	 * else can be named (only in Agents mode); others ignore it.
	 */
	setWorkspaceName?(name: string | undefined): void;

	/**
	 * Enters the workspace with the provided path.
	 */
	enterWorkspace(path: URI): Promise<void>;

	/**
	 * Creates a new workspace with the provided folders and opens it. if path is provided
	 * the workspace will be saved into that location.
	 */
	createAndEnterWorkspace(folders: IWorkspaceFolderCreationData[], path?: URI): Promise<void>;

	/**
	 * Saves the current workspace to the provided path and opens it. requires a workspace to be opened.
	 */
	saveAndEnterWorkspace(path: URI): Promise<void>;

	/**
	 * Copies current workspace settings to the target workspace.
	 */
	copyWorkspaceSettings(toWorkspace: IWorkspaceIdentifier): Promise<void>;

	/**
	 * Picks a new workspace path
	 */
	pickNewWorkspacePath(): Promise<URI | undefined>;
}
