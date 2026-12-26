/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Both providers must exclude Claude Code's worktrees from recursive `.claude` watches:
 * merged requests retain only shared excludes, and Linux allocates an inotify watch per directory.
 */
export const CLAUDE_WORKTREES_DIRECTORY = 'worktrees';
