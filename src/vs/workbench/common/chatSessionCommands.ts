/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export const AGENT_SESSION_MARK_READ_ACTION_ID = 'agentSession.markRead';
export const AGENT_SESSION_MARK_UNREAD_ACTION_ID = 'agentSession.markUnread';

/**
 * Internal commands of the sessions list that mark what it shows, sessions or a chat of a session, read or unread.
 */
export const SESSIONS_LIST_MARK_READ_COMMAND_ID = '_sessionsList.markRead';
export const SESSIONS_LIST_MARK_UNREAD_COMMAND_ID = '_sessionsList.markUnread';

/** Opens a handed-off session through the editor window's provider-aware session navigation. */
export const OPEN_SESSION_IN_AGENTS_MODE_COMMAND_ID = '_sessions.openInAgentsMode';
