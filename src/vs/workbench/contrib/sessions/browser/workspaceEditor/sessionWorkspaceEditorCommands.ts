/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ContextKeyExpr, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { SessionWorkspacesEnabledContext } from '../../common/contextkeys.js';
import { SessionWorkspaceActionSource } from '../../common/sessionsTelemetry.js';

/**
 * Opens the Workspace editor on a new workspace, with the {@link INewSessionWorkspaceOptions} given, and returns the
 * workspace once created, else `undefined`.
 */
export const NEW_SESSION_WORKSPACE_COMMAND_ID = 'sessions.workspaces.new';

/** What {@link NEW_SESSION_WORKSPACE_COMMAND_ID} does with the workspace it creates. */
export interface INewSessionWorkspaceOptions {
	/** Where the user created the workspace, for telemetry. */
	readonly source?: SessionWorkspaceActionSource;
	/** Whether a new session starts in the workspace, as it does unless `false`: the workspace picker selects it itself. */
	readonly openNewSession?: boolean;
}
/**
 * Opens the Workspace editor on the workspace of the given `.code-workspace` file, or one that the user picks. The
 * optional second argument, a `SessionWorkspaceActionSource`, says where it was run from, for telemetry.
 */
export const EDIT_SESSION_WORKSPACE_COMMAND_ID = 'sessions.workspaces.edit';
/**
 * Opens the Workspace editor on a new custom group, which it creates once the user chooses Create, with the
 * {@link INewSessionGroupOptions} given. Returns the group once created, else `undefined`.
 */
export const NEW_SESSION_GROUP_COMMAND_ID = 'sessions.groups.new';

/** What {@link NEW_SESSION_GROUP_COMMAND_ID} creates the group with. */
export interface INewSessionGroupOptions {
	/** The sessions the group holds, such as those it was created from. */
	readonly sessionIds?: readonly string[];
	/** The group the new group is nested in. */
	readonly parentId?: string;
	/** Where the user created the group, for telemetry. */
	readonly source?: SessionWorkspaceActionSource;
}
/**
 * Opens the Workspace editor on the custom group of the given id, to edit its name, icon and color. The optional second
 * argument, a `SessionWorkspaceActionSource`, says where it was run from, for telemetry.
 */
export const EDIT_SESSION_GROUP_COMMAND_ID = 'sessions.groups.edit';
/**
 * Opens an editor window on the workspace of the given `.code-workspace` file, or one that the user picks. The optional
 * second argument, a `SessionWorkspaceActionSource`, says where it was run from, for telemetry.
 */
export const OPEN_SESSION_WORKSPACE_IN_EDITOR_COMMAND_ID = 'sessions.workspaces.openInEditor';
/**
 * Removes the workspace of the given `.code-workspace` file, or one that the user picks, after asking. The optional
 * second argument, a `SessionWorkspaceActionSource`, says where it was run from, for telemetry.
 */
export const REMOVE_SESSION_WORKSPACE_COMMAND_ID = 'sessions.workspaces.remove';

/** Whether the window has the Workspace editor, as the desktop and web Agents window and the editor window do, but not the phone. */
export const SessionWorkspaceEditorAvailableContext = new RawContextKey<boolean>('sessionWorkspaceEditorAvailable', false);

/** When the Workspace editor's commands show: the window has the editor, and chat and workspaces are on. */
export const SESSION_WORKSPACE_EDITOR_WHEN = ContextKeyExpr.and(SessionWorkspaceEditorAvailableContext, ChatContextKeys.enabled, SessionWorkspacesEnabledContext);
