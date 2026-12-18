/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';

/**
 * Excludes for watching `directory` for customization changes.
 *
 * Claude Code creates Git worktrees, each with its own dependencies, under `.claude/worktrees`.
 * On Linux, a recursive watch costs one inotify watch per directory, so it must not descend into them.
 * Copilot and Claude both watch `.claude`, and the file watcher merges identical requests
 * keeping only their common excludes, so both must use this function.
 */
export function customizationWatchExcludes(directory: URI): string[] {
	return basename(directory) === '.claude' ? ['worktrees'] : [];
}
