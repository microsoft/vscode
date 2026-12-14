/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const WORKTREE_PREFIX = 'agentWorktree:';
const FILE_PREFIX = 'agentFile:';

const EDIT_TOOLS = new Set(['edit', 'write', 'multiedit', 'notebookedit', 'str_replace_editor', 'str_replace_based_edit_tool', 'apply_patch', 'create', 'write_file', 'replace']);
const PATH_KEYS = ['file_path', 'path', 'filePath', 'notebook_path', 'target_file'];

export interface IAgentChangeHandle {
	readonly worktree: string;
	readonly path?: string;
}

export interface IEditedFile {
	readonly worktree: string;
	readonly path: string;
}

/**
 * Tree handle of a worktree node or, with `path`, of one of its changed files.
 */
export function agentChangeHandle(worktree: string, path?: string): string {
	return path === undefined ? `${WORKTREE_PREFIX}${worktree}` : `${FILE_PREFIX}${JSON.stringify([worktree, path])}`;
}

/**
 * Inverse of {@link agentChangeHandle}, or undefined for a handle of another view.
 */
export function parseAgentChangeHandle(handle: string | undefined): IAgentChangeHandle | undefined {
	if (!handle) {
		return undefined;
	}

	if (handle.startsWith(WORKTREE_PREFIX)) {
		return { worktree: handle.slice(WORKTREE_PREFIX.length) };
	}

	if (!handle.startsWith(FILE_PREFIX)) {
		return undefined;
	}

	try {
		const [worktree, path] = JSON.parse(handle.slice(FILE_PREFIX.length));

		return typeof worktree === 'string' && typeof path === 'string' ? { worktree, path } : undefined;
	} catch {
		return undefined;
	}
}

/**
 * `+added -removed` label of a changed file.
 */
export function changeCountLabel(added: number, removed: number): string {
	return `+${added} -${removed}`;
}

/**
 * File an edit-style tool call writes inside one of the worktrees, or undefined for any other call.
 */
export function editedFileOfToolCall(call: { readonly name: string; readonly input: Readonly<Record<string, unknown>> }, worktrees: readonly string[]): IEditedFile | undefined {
	if (!EDIT_TOOLS.has(call.name.toLowerCase())) {
		return undefined;
	}

	const key = PATH_KEYS.find(candidate => typeof call.input[candidate] === 'string' && (call.input[candidate] as string).length > 0);

	if (!key) {
		return undefined;
	}

	const path = (call.input[key] as string).replace(/\\/g, '/');

	for (const worktree of worktrees) {
		const root = worktree.replace(/\\/g, '/').replace(/\/+$/, '');

		if (path.startsWith(`${root}/`) && path.length > root.length + 1) {
			return { worktree, path };
		}
	}

	return undefined;
}

/**
 * Path of a file relative to a worktree root, or undefined when the file is outside it.
 */
export function relativeToWorktree(worktree: string, path: string): string | undefined {
	const root = worktree.replace(/\\/g, '/').replace(/\/+$/, '');
	const target = path.replace(/\\/g, '/');

	return target.startsWith(`${root}/`) && target.length > root.length + 1 ? target.slice(root.length + 1) : undefined;
}

/**
 * Run that edited a file and the lane it belongs to.
 */
export interface IEditedRun {
	readonly runId: string;
	readonly worktree: string;
	readonly edited: ReadonlySet<string>;
}

/**
 * Relative path of a saved file that one of the runs edited in its worktree, with that run, or undefined.
 */
export function developerEditOfRuns(runs: readonly IEditedRun[], savedPath: string): { readonly runId: string; readonly relative: string } | undefined {
	const normalized = savedPath.replace(/\\/g, '/');

	for (const run of runs) {
		const relative = relativeToWorktree(run.worktree, normalized);

		if (relative !== undefined && run.edited.has(normalized)) {
			return { runId: run.runId, relative };
		}
	}

	return undefined;
}
