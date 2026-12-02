/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IObservable, IReader } from '../../../../base/common/observable.js';
import type { IExtUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import type { ISession, ISessionWorkspaceConfig } from '../../../services/sessions/common/session.js';
import { IRecentSessionWorkspace, toSessionWorkspaceConfig } from './sessionWorkspaces.js';

export const IActiveSessionWorkspaceService = createDecorator<IActiveSessionWorkspaceService>('activeSessionWorkspaceService');

/**
 * The workspace a window is switched to, as its workspace rail shows it. A window switched to a workspace lists the
 * sessions of that workspace alone and starts new sessions in it, so they share its folders. A window switched to none
 * is at Home, which lists the sessions that are in none of those workspaces: a workspace's sessions are listed in that
 * workspace alone.
 */
export interface IActiveSessionWorkspaceService {
	readonly _serviceBrand: undefined;

	/** Whether the window offers switching between workspaces. */
	readonly enabled: IObservable<boolean>;

	/**
	 * The workspaces the window can be switched to, in the order of their tabs: those with a workspace file, which the
	 * sessions created in them name, in the order they were added. That order is kept, unlike the workspaces service's
	 * most recently used order, so a workspace keeps its place as workspaces are used. An entry that is a folder itself,
	 * as one from before workspaces always had a file, is no workspace to switch to. It does not depend on
	 * {@link enabled}: the workspaces are the same whether or not the window shows them in a rail.
	 */
	readonly workspaces: IObservable<readonly IRecentSessionWorkspace[]>;

	/**
	 * The workspace the window is switched to, as the workspaces service knows it now; `undefined` at Home. While the user
	 * {@link isAddingWorkspace adds a workspace} in a window that offers switching, it is the workspace being added (see
	 * {@link isSessionWorkspaceDraft}), which is none of the {@link workspaces} yet.
	 */
	readonly activeWorkspace: IObservable<IRecentSessionWorkspace | undefined>;

	/**
	 * Whether the user is adding a workspace: the window's new chat offers the folders to start it with, and the first one
	 * they choose creates it. Nothing is created before that, so leaving, such as for another tab, adds nothing.
	 */
	readonly isAddingWorkspace: IObservable<boolean>;

	/** Starts adding a workspace (see {@link isAddingWorkspace}). */
	startAddingWorkspace(): void;

	/** Stops adding a workspace, which returns the window to where it was switched to before. */
	stopAddingWorkspace(): void;

	/**
	 * Switches the window to the managed workspace of `uri`, or to Home. A URI of no managed workspace switches to Home.
	 * It {@link stopAddingWorkspace stops adding a workspace}.
	 */
	setActiveWorkspace(uri: URI | undefined): void;

	/**
	 * The one of the {@link workspaces} whose workspace file is `uri`, also as a URI its file had before; `undefined` for
	 * any other file. These are the workspaces whose sessions Home leaves out.
	 */
	getWorkspace(uri: URI, reader?: IReader): IRecentSessionWorkspace | undefined;

	/**
	 * The workspace that a new session started from `session`, such as the one the window shows, is in, so that the
	 * sessions of a workspace keep sharing its folders: the workspace the window is switched to; in the Agents window
	 * while it does not offer switching, the workspace that `session` was created in, as the workspaces service knows it
	 * now. `undefined` for none, where the new session starts as it otherwise would: at Home, and from a session of no
	 * workspace.
	 */
	getNewSessionWorkspace(session: ISession | undefined): IRecentSessionWorkspace | undefined;
}

/** The scheme of the URI that stands for the file of a workspace that is being added, which has none yet. */
const SESSION_WORKSPACE_DRAFT_SCHEME = 'vscode-session-workspace-draft';

/**
 * The workspace a window shows while the user adds one (see {@link IActiveSessionWorkspaceService.isAddingWorkspace}):
 * it has no file, folders or sessions yet, so a window switched to it lists nothing.
 */
export function createSessionWorkspaceDraft(): IRecentSessionWorkspace {
	return { uri: URI.from({ scheme: SESSION_WORKSPACE_DRAFT_SCHEME, path: '/new' }), name: localize('sessionWorkspaceDraft.name', "New Workspace"), folders: [], owned: true };
}

/** Whether `workspace` is one that is being added, which the workspaces service does not know yet. */
export function isSessionWorkspaceDraft(workspace: IRecentSessionWorkspace | undefined): boolean {
	return workspace?.uri.scheme === SESSION_WORKSPACE_DRAFT_SCHEME;
}

/** Whether `session` was created in `workspace`, also under a URI that the workspace's file had before. */
export function isSessionInWorkspace(session: ISession | undefined, workspace: IRecentSessionWorkspace, extUri: IExtUri, reader?: IReader): boolean {
	const workspaceFile = session?.workspace.read(reader)?.workspaceConfig?.uri;
	return !!workspaceFile && [workspace.uri, ...workspace.previousUris ?? []].some(uri => extUri.isEqual(uri, workspaceFile));
}

/**
 * What creates a new session in `workspace`: its default folder, as a session of the workspace, which then works in all
 * of the workspace's folders. `undefined` for a workspace without folders.
 */
export function getWorkspaceNewSessionTarget(workspace: IRecentSessionWorkspace): { readonly folderUri: URI; readonly workspaceConfig: ISessionWorkspaceConfig } | undefined {
	const folderUri = workspace.folders.at(0);
	return folderUri && { folderUri, workspaceConfig: toSessionWorkspaceConfig(workspace) };
}
