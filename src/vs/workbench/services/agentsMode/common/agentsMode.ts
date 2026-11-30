/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export const IAgentsModeService = createDecorator<IAgentsModeService>('agentsModeService');

/** Fires as a window is about to enter or leave Agents mode. */
export interface IAgentsModeWillChangeEvent {
	/** Whether the window enters the mode, rather than leaves it. */
	readonly active: boolean;
	/**
	 * Whether entering goes back into the mode the window just left, because it did not enter another workspace after all:
	 * it then restores the state it had in the mode rather than starting afresh. Always false when leaving.
	 */
	readonly resumed: boolean;
}

/**
 * Agents mode of an editor window: a local editor window switches in place
 * onto the Agents window's workspace and configuration, without reloading.
 */
export interface IAgentsModeService {
	readonly _serviceBrand: undefined;

	/**
	 * Whether this window can switch into Agents mode. Only local editor
	 * windows that opted in when they started can.
	 */
	readonly isSupported: boolean;

	/**
	 * The folders of the window's own workspace, which it shows outside the mode
	 * and gets back when it leaves the mode.
	 */
	readonly windowFolders: readonly URI[];

	/**
	 * The folder whose sessions the window starts on in Agents mode, when it was
	 * opened as an empty window to show them. Set for the window's lifetime; a
	 * window restored after a restart has none.
	 */
	readonly startScope: URI | undefined;

	/**
	 * The session, or the chat of it, that the window starts on in Agents mode,
	 * when it was opened as an empty window to show it. Set for the window's
	 * lifetime; a window restored after a restart has none. Never set together
	 * with {@link startScope}.
	 */
	readonly startSession: IAgentsModeStartSession | undefined;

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
	 * Enters or leaves Agents mode in place, and remembers it so that the window
	 * restores in the mode. Does nothing when the window doesn't support the mode.
	 * When entering, `workspaceId` is the id the mode's workspace takes; it defaults
	 * to the id of the window's current workspace. Pass it only to go back into the
	 * mode the window just left: {@link onWillChange} then reports it as resumed.
	 */
	setActive(active: boolean, workspaceId?: string): Promise<void>;
}

/**
 * A session, or a chat of it, that an Agents mode window starts on.
 */
export interface IAgentsModeStartSession {
	readonly session: URI;
	readonly chat?: URI;
}

/**
 * The Agents mode of a window that can't switch into it, such as a web, remote or Agents window,
 * or an editor window that didn't opt in when it started.
 */
export class NullAgentsModeService implements IAgentsModeService {

	declare readonly _serviceBrand: undefined;

	readonly isSupported = false;
	readonly windowFolders: readonly URI[] = [];
	readonly startScope = undefined;
	readonly startSession = undefined;
	readonly isActive: boolean = false;
	readonly onWillChange: Event<IAgentsModeWillChangeEvent> = Event.None;
	readonly onDidChange: Event<boolean> = Event.None;

	async setActive(): Promise<void> { }
}
