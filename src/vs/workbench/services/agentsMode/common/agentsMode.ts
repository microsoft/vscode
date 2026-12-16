/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IAnyWorkspaceIdentifier, isWorkspaceIdentifier } from '../../../../platform/workspace/common/workspace.js';

export const IAgentsModeService = createDecorator<IAgentsModeService>('agentsModeService');

/**
 * The scheme of the temporary workspace files an editor window in Agents mode shows several folders in, when no
 * workspace file of their own holds them. They live in memory only: their settings are never cached.
 */
export const AGENTS_MODE_WORKSPACE_SCHEME = 'vscode-agents-mode';

/** Fires as a window is about to enter or leave Agents mode. */
export interface IAgentsModeWillChangeEvent {
	/** Whether the window enters the mode, rather than leaves it. */
	readonly active: boolean;
}

/** A folder an editor window in Agents mode shows. */
export interface IAgentsModeFolder {
	/** Where the folder is shown, such as the git worktree a session works in. */
	readonly uri: URI;
	/**
	 * The folder the window is known by while it shows this folder alone, such as the repository of a worktree:
	 * the window is a folder window of `root` at the location `uri`. `uri` by default.
	 */
	readonly root?: URI;
	/** The name of the folder in a workspace of several folders. */
	readonly name?: string;
}

/** What an editor window in Agents mode shows, such as the workspace of the session in its chat. */
export interface IAgentsModeWorkspace {
	/** The folders, the main folder first. No folders show an empty window. */
	readonly folders: readonly IAgentsModeFolder[];
	/** A `.code-workspace` file whose folders are exactly {@link folders}: the window shows that workspace. */
	readonly workspaceFile?: URI;
	/** The name of a workspace of several folders without a workspace file. */
	readonly name?: string;
}

/**
 * Agents mode of an editor window: a local editor window keeps its own workspace identity (id, storage and backups)
 * and shows the workspace of the session in its chat in place, without reloading.
 */
export interface IAgentsModeService {
	readonly _serviceBrand: undefined;

	/**
	 * Whether this window can switch into Agents mode. Only local editor
	 * windows can; the `workbench.agentFirst.enabled` setting decides whether they are in it.
	 */
	readonly isSupported: boolean;

	/**
	 * The folders of the window's own workspace, which it shows outside the mode
	 * and gets back when it leaves the mode.
	 */
	readonly windowFolders: readonly URI[];

	/**
	 * The identifier of the window's own workspace while the window is in Agents mode, as it was when the window entered
	 * the mode; `undefined` outside the mode, where the window shows its own workspace.
	 */
	getWindowWorkspace(): IAnyWorkspaceIdentifier | undefined;

	/**
	 * Whether the window is in Agents mode.
	 */
	readonly isActive: boolean;

	/**
	 * Fires as the window is about to enter or leave Agents mode, whoever
	 * switches it, before the switch changes its settings or layout.
	 */
	readonly onWillChange: Event<IAgentsModeWillChangeEvent>;

	/**
	 * Fires after the window entered or left Agents mode, whoever switches it, before {@link setActive} resolves. The
	 * mode never switches the window's storage: when leaving the mode is part of entering another workspace, it fires
	 * while the storage of the workspace the window leaves is still current.
	 */
	readonly onDidChange: Event<boolean>;

	/**
	 * Enters or leaves Agents mode in place. Does nothing when the window doesn't support the mode. Entering keeps
	 * the workspace the window shows until {@link showWorkspace} shows another; leaving shows the window's own
	 * workspace again, as it was when the window entered the mode.
	 */
	setActive(active: boolean): Promise<void>;

	/**
	 * Goes back into Agents mode after the window left it to enter another workspace that it then did not enter: shows
	 * the window's own workspace it left again, then enters the mode. Does nothing when the window did not leave the mode.
	 */
	reenter(): Promise<void>;

	/**
	 * Shows `workspace` in the window while it is in Agents mode, under the window's own workspace id, in the trust its
	 * folders have. Shows are queued with entering and leaving the mode: only the latest show runs, and one that is no
	 * longer `isCurrent` when it starts is dropped. Resolves to whether the window shows `workspace`.
	 */
	showWorkspace(workspace: IAgentsModeWorkspace, isCurrent: () => boolean): Promise<boolean>;

	/**
	 * What the window shows while it is in Agents mode, described as {@link showWorkspace} takes it, so that it can be
	 * shown again later. `undefined` while it shows no folders.
	 */
	getShownWorkspace(): IAgentsModeWorkspace | undefined;

	/**
	 * Shows the folder of a session in the window outside Agents mode, under the window's own workspace id, as
	 * {@link showWorkspace} does in the mode. The window's own folder shows it again. Resolves to whether the window
	 * shows `folder`; outside the mode only.
	 */
	showFolderInEditor(folder: URI): Promise<boolean>;
}

/**
 * The Agents mode of a window that can't switch into it, such as a web, remote or Agents window.
 */
export class NullAgentsModeService implements IAgentsModeService {

	declare readonly _serviceBrand: undefined;

	readonly isSupported = false;
	readonly windowFolders: readonly URI[] = [];
	readonly isActive: boolean = false;
	readonly onWillChange: Event<IAgentsModeWillChangeEvent> = Event.None;
	readonly onDidChange: Event<boolean> = Event.None;

	async setActive(): Promise<void> { }
	async reenter(): Promise<void> { }
	async showWorkspace(): Promise<boolean> { return false; }
	getShownWorkspace(): IAgentsModeWorkspace | undefined { return undefined; }
	async showFolderInEditor(): Promise<boolean> { return false; }
	getWindowWorkspace(): IAnyWorkspaceIdentifier | undefined { return undefined; }
}

/**
 * The `.code-workspace` file of the window's own workspace while the window is in Agents mode: what its composers create
 * sessions in and what its Sessions list shows the sessions of. `undefined` outside the mode, and for a window of a single
 * folder or of no folder.
 */
export function getAgentsModeWindowWorkspaceFile(agentsModeService: Pick<IAgentsModeService, 'getWindowWorkspace'>): URI | undefined {
	const workspace = agentsModeService.getWindowWorkspace();
	return isWorkspaceIdentifier(workspace) ? workspace.configPath : undefined;
}
