/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITask } from './actionPlatformTasks.js';
import { WORKSPACE_NAME_SEPARATOR } from './actionPlatformWorkspaceFile.js';

export const enum ActionPlatformAgentSettings {
	FollowMode = 'actionPlatform.agents.followMode',
	AddWorktreesToWorkspace = 'actionPlatform.agents.addWorktreesToWorkspace',
	FollowMaxPreviewTabs = 'actionPlatform.agents.followMaxPreviewTabs',
	WatcherExcludes = 'actionPlatform.agents.watcherExcludes',
}

export const DEFAULT_FOLLOW_MAX_PREVIEW_TABS = 3;

export const WORKTREES_FOLDER = '.worktrees';

const DEFAULT_WATCHER_EXCLUDES = ['node_modules', '.git', 'dist', 'build', 'out'];

/**
 * An agent worktree known to the workbench.
 */
export interface IActionPlatformWorktree {
	readonly path: string;
	readonly app: string;
	readonly branch: string;
	readonly taskId?: string;
	readonly provider?: string;
}

/**
 * Name of the workspace folder that shows a worktree: `<app> · <branch>`.
 */
export function worktreeFolderName(worktree: Pick<IActionPlatformWorktree, 'app' | 'branch'>): string {
	return `${worktree.app}${WORKSPACE_NAME_SEPARATOR}${worktree.branch}`;
}

/**
 * App name of a worktree under `<app>/.worktrees/<name>`, or the folder name otherwise.
 */
export function worktreeAppFromPath(path: string): string {
	const segments = path.split(/[\/\\]+/).filter(segment => segment.length > 0);
	const index = segments.lastIndexOf(WORKTREES_FOLDER);

	if (index > 0) {
		return segments[index - 1];
	}

	return segments[segments.length - 1] ?? path;
}

/**
 * Branch named by the `HEAD` file of a worktree, or undefined when it is detached.
 */
export function branchFromHead(head: string): string | undefined {
	const match = /^ref:\s*refs\/heads\/(?<branch>\S+)/.exec(head.trim());

	return match?.groups?.branch;
}

/**
 * Worktrees sorted by task id, then app name, then branch.
 */
export function sortWorktrees(worktrees: readonly IActionPlatformWorktree[]): IActionPlatformWorktree[] {
	return [...worktrees].sort((a, b) =>
		(a.taskId ?? '').localeCompare(b.taskId ?? '', undefined, { numeric: true })
		|| a.app.localeCompare(b.app)
		|| a.branch.localeCompare(b.branch));
}

/**
 * Worktrees that are not yet workspace folders, in the order they are appended.
 */
export function worktreeFoldersToAdd(folderPaths: readonly string[], worktrees: readonly IActionPlatformWorktree[]): IActionPlatformWorktree[] {
	const existing = new Set(folderPaths.map(normalizePath));

	return sortWorktrees(worktrees).filter(worktree => !existing.has(normalizePath(worktree.path)));
}

/**
 * Workspace folders that were added for a worktree which is no longer registered.
 */
export function worktreeFoldersToRemove(folderPaths: readonly string[], addedPaths: readonly string[], worktrees: readonly IActionPlatformWorktree[]): string[] {
	const added = new Set(addedPaths.map(normalizePath));
	const registered = new Set(worktrees.map(worktree => normalizePath(worktree.path)));

	return folderPaths.filter(path => added.has(normalizePath(path)) && !registered.has(normalizePath(path)));
}

/**
 * Glob patterns excluded from worktree watching.
 */
export function watcherExcludeGlobs(extra: readonly string[] = []): string[] {
	const globs = DEFAULT_WATCHER_EXCLUDES.map(folder => `**/${folder}/**`);

	for (const pattern of extra) {
		const trimmed = pattern.trim();

		if (trimmed && !globs.includes(trimmed)) {
			globs.push(trimmed);
		}
	}

	return globs;
}

/**
 * Result of opening a file in Follow mode.
 */
export interface IFollowTabSelection {
	readonly tabs: string[];
	readonly close: string[];
	readonly open: boolean;
}

/**
 * Decides which Follow tabs stay open when the agent edits `resource`.
 * `followTabs` holds only tabs that Follow opened, oldest first; `developerTabs` holds the rest.
 */
export function selectFollowTab(followTabs: readonly string[], developerTabs: readonly string[], resource: string, max: number): IFollowTabSelection {
	const limit = Math.max(1, Math.floor(max));

	if (developerTabs.includes(resource)) {
		return { tabs: [...followTabs], close: [], open: false };
	}

	const tabs = followTabs.filter(tab => tab !== resource);
	tabs.push(resource);
	const close = tabs.splice(0, Math.max(0, tabs.length - limit));

	return { tabs, close, open: true };
}

/**
 * Worktrees of the lanes of unarchived tasks whose app repository is one of `folderPaths` or inside one.
 */
export function laneWorktrees(tasks: readonly ITask[], folderPaths: readonly string[]): IActionPlatformWorktree[] {
	const folders = folderPaths.map(normalizePath);
	const worktrees: IActionPlatformWorktree[] = [];

	for (const task of tasks) {
		if (task.archived) {
			continue;
		}

		for (const lane of task.apps) {
			const path = lane.worktreePath;

			if (!path) {
				continue;
			}

			const normalized = normalizePath(path);
			const repo = normalized.slice(0, Math.max(0, normalized.lastIndexOf(`/${WORKTREES_FOLDER}/`)));

			if (repo && folders.some(folder => repo === folder || repo.startsWith(`${folder}/`))) {
				worktrees.push({
					path,
					app: lane.appName,
					branch: lane.branch ?? normalized.slice(normalized.lastIndexOf('/') + 1),
					taskId: task.id,
					provider: lane.provider
				});
			}
		}
	}

	return worktrees;
}

function normalizePath(path: string): string {
	return path.replace(/\\/g, '/').replace(/\/+$/, '');
}
