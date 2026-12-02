/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ContextKeyExpr, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { localize } from '../../../../../nls.js';
import { SESSION_WORKSPACE_EDITOR_WHEN } from '../workspaceEditor/sessionWorkspaceEditorCommands.js';

/**
 * Switches the window to the workspace of the given `.code-workspace` file, to Home when given
 * {@link SWITCH_TO_HOME_WORKSPACE}, or to what the user picks otherwise.
 */
export const SWITCH_SESSION_WORKSPACE_COMMAND_ID = 'sessions.workspaces.switch';
/** The argument of {@link SWITCH_SESSION_WORKSPACE_COMMAND_ID} that switches the window to Home. */
export const SWITCH_TO_HOME_WORKSPACE = 'home';

/** Switches the window to the tab after the one it is switched to, in the order of the rail. */
export const NEXT_SESSION_WORKSPACE_COMMAND_ID = 'sessions.workspaces.next';
/** Switches the window to the tab before the one it is switched to, in the order of the rail. */
export const PREVIOUS_SESSION_WORKSPACE_COMMAND_ID = 'sessions.workspaces.previous';
/**
 * Opens the Workspace editor on a new workspace and, once the user creates it, switches the window to it. Returns the
 * workspace, else `undefined`.
 */
export const ADD_SESSION_WORKSPACE_COMMAND_ID = 'sessions.workspaces.add';
/**
 * Asks for a `.code-workspace` file, such as one of an editor window, adds its workspace and switches the window to it.
 * Returns the workspace, else `undefined`.
 */
export const OPEN_SESSION_WORKSPACE_FILE_COMMAND_ID = 'sessions.workspaces.openFile';

/**
 * Switches between the layouts of the window's workspaces: tabs in the workspace rail, and sections of the Sessions
 * list.
 */
export const TOGGLE_SESSION_WORKSPACE_RAIL_COMMAND_ID = 'sessions.workspaces.toggleRail';

/** Whether the window shows the workspace rail. */
export const SessionWorkspaceRailEnabledContext = new RawContextKey<boolean>('sessionsWorkspaceRailEnabled', false, localize('sessionsWorkspaceRailEnabled', "Whether the Agents window shows a rail of its workspaces to switch between"));

/** When the commands of the workspace rail show: the window has the rail, and chat and workspaces are on. */
export const SESSION_WORKSPACE_RAIL_WHEN = ContextKeyExpr.and(SESSION_WORKSPACE_EDITOR_WHEN, SessionWorkspaceRailEnabledContext);
