/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { basename, extname } from '../../../base/common/resources.js';
import { URI, UriComponents } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

/** Application scoped setting that enables Spaces, in the renderer and in the main process. */
export const SPACES_ENABLED_SETTING = 'workbench.spaces.enabled';

export const SPACES_CHANNEL_NAME = 'spaces';

/**
 * Whether a Space is the visible one (`active`) or hidden and running in the
 * background (`inactive`). An inactive Space in full screen can stay visible.
 */
export type SpaceState = 'active' | 'inactive';

/** The folder or multi-root workspace that is open in a Space. */
export interface ISpaceWorkspace {
	/** `untitledWorkspace`: a multi-root workspace that was not saved, e.g. created by adding a folder. */
	readonly kind: 'folder' | 'workspace' | 'untitledWorkspace';
	/** The folder, or the configuration file of a multi-root workspace. */
	readonly uri: URI;
}

/** A Space: a regular window that is part of the application's Space group. */
export interface ISpace {
	/** Stable for the life of the Space, also when a crashed window is replaced. */
	readonly id: string;
	/** The custom name, or the name of the folder or workspace. */
	readonly name: string;
	/** Identifier of the window that hosts this Space. */
	readonly windowId: number;
	/** `undefined` for an empty Space. */
	readonly workspace: ISpaceWorkspace | undefined;
	/** Epoch milliseconds. */
	readonly createdAt: number;
	/** Epoch milliseconds when the Space became active or was left for another Space; `0` until it is activated for the first time. */
	readonly lastActiveAt: number;
	readonly state: SpaceState;
	/** Set when the inactive Space showed a dialog or requested attention, cleared when it becomes active. */
	readonly needsAttention: boolean;
}

/** The state of the Space group at one point in time. */
export interface ISpacesSnapshot {
	/** Spaces in creation order. */
	readonly spaces: readonly ISpace[];
	readonly activeSpaceId: string | undefined;
}

/** Outcome of an operation of `ICommonSpacesService`. */
export const enum SpaceOperationResult {
	Ok = 'ok',
	/** The Space does not exist (anymore) or its window is gone. */
	UnknownSpace = 'unknownSpace',
	/** The window cannot be a Space: the Agents window, an extension development host or an extension test host. */
	UnsupportedWindow = 'unsupportedWindow',
	/** A window that would be hidden or become the active Space, or one of its auxiliary windows, is in full screen. */
	FullScreen = 'fullScreen',
	/** New windows open in full screen (`window.newWindowDimensions`), so a new Space cannot share the frame. */
	NewWindowFullScreen = 'newWindowFullScreen',
	/** macOS: native tabs (`window.nativeTabs`) group windows themselves. */
	NativeTabs = 'nativeTabs',
	/** The window could not be opened, or the window that opened cannot be a Space. */
	OpenFailed = 'openFailed',
	/** The `workbench.spaces.enabled` setting is off. */
	Disabled = 'disabled'
}

/** Result of an operation of `ICommonSpacesService`. */
export interface ISpaceOperationResult {
	readonly result: SpaceOperationResult;
	/** The affected Space when the operation succeeded. */
	readonly space?: ISpace;
}

/**
 * Groups regular workbench windows behind one on-screen frame: the active Space is shown,
 * the others keep running in the background. Implemented by `ISpacesMainService` in the main process.
 */
export interface ICommonSpacesService {

	readonly _serviceBrand: undefined;

	/** Fires with the full snapshot on every change; call `getSpaces` for the initial state. */
	readonly onDidChangeSpaces: Event<ISpacesSnapshot>;

	getSpaces(): Promise<ISpacesSnapshot>;

	/** Opens a new empty window as Space and makes it active. The calling window becomes a Space if it is not one yet. */
	createEmptySpace(): Promise<ISpaceOperationResult>;

	/** Opens a folder in a new window as Space and makes it active. If the folder is already open in a window, that window becomes the Space. */
	openFolderAsSpace(folderUri: UriComponents): Promise<ISpaceOperationResult>;

	/** Same as `openFolderAsSpace` for a `.code-workspace` file. */
	openWorkspaceAsSpace(workspaceUri: UriComponents): Promise<ISpaceOperationResult>;

	/** Adds the calling window as a Space without opening anything. */
	addCurrentWindowAsSpace(): Promise<ISpaceOperationResult>;

	/** Shows the Space in the frame of the active Space and hides the active Space. */
	switchToSpace(spaceId: string): Promise<ISpaceOperationResult>;

	/** Closes the Space's window through the regular window lifecycle (may be vetoed, e.g. for unsaved changes). */
	closeSpace(spaceId: string): Promise<ISpaceOperationResult>;

	/** Sets a custom name. A blank name restores the default name. */
	renameSpace(spaceId: string, name: string): Promise<ISpaceOperationResult>;

	/** Makes the calling window the active Space if it is a hidden Space. */
	revealCurrentSpace(): Promise<void>;

	/** Makes the calling window the active Space if no Space is active, e.g. after a quit was cancelled. */
	revealCurrentSpaceIfNoneActive(): Promise<void>;

	/** Marks the calling window's Space as needing attention if it is inactive, because it shows a dialog. */
	requestAttention(): Promise<void>;
}

export const ISpacesService = createDecorator<ISpacesService>('spacesService');

/** Renderer side of `ICommonSpacesService`, bound to the calling window. */
export interface ISpacesService extends ICommonSpacesService { }

/** The Space that is hosted by the given window, if any. */
export function getSpaceOfWindow(spaces: readonly ISpace[], windowId: number): ISpace | undefined {
	return spaces.find(space => space.windowId === windowId);
}

/** The name of a Space without a custom name, e.g. its folder name or "Empty Space {n}". */
export function getDefaultSpaceName(workspace: ISpaceWorkspace | undefined, emptyIndex: number): string {
	if (!workspace) {
		return localize('emptySpaceName', "Empty Space {0}", emptyIndex);
	}

	if (workspace.kind === 'untitledWorkspace') {
		return localize('untitledWorkspaceSpaceName', "Untitled (Workspace)");
	}

	const name = basename(workspace.uri);
	if (workspace.kind === 'workspace') {
		const extension = extname(workspace.uri);
		return extension ? name.substring(0, name.length - extension.length) : name;
	}

	return name || workspace.uri.authority || workspace.uri.toString();
}
