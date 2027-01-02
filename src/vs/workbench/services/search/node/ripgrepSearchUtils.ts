/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { randomPath } from '../../../../base/common/extpath.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { SearchRange } from '../common/search.js';
import * as searchExtTypes from '../common/searchExtTypes.js';

export type Maybe<T> = T | null | undefined;

export function anchorGlob(glob: string): string {
	return glob.startsWith('**') || glob.startsWith('/') ? glob : `/${glob}`;
}

/**
 * Starts ripgrep. If the command line is too long for the operating system, its globs are passed in a
 * temporary ripgrep config file instead, which is deleted when the process closes.
 */
export async function spawnRipgrep(rgDiskPath: string, args: readonly string[], cwd: string, spawn: (command: string, args: readonly string[], options: cp.SpawnOptions) => cp.ChildProcess = cp.spawn): Promise<cp.ChildProcess> {
	try {
		return spawn(rgDiskPath, args, { cwd });
	} catch (error) {
		if (error.code !== 'ENAMETOOLONG' && error.code !== 'E2BIG') {
			throw error;
		}

		// ripgrep reads every line of the file as one argument and trims it. A line break in a glob would
		// add an argument of its own, and an escaped space at the end would lose the space. Such a glob
		// stays on the command line together with all globs after it, because their order matters.
		const start = args.indexOf('-g');
		let end = start;
		const lines: string[] = [];
		while (start !== -1 && args[end] === '-g' && !/[\r\n]|\\\s$/.test(args[end + 1])) {
			lines.push(`--glob=${args[end + 1]}\n`);
			end += 2;
		}
		if (!lines.length) {
			throw error;
		}

		// ripgrep does not read the file when `--no-config` is passed
		const noConfig = args.indexOf('--no-config', end);
		const remainingArgs = args.filter((_, index) => (index < start || index >= end) && index !== noConfig);

		const configPath = randomPath(tmpdir(), 'vscode-ripgrep');
		const deleteConfig = () => fs.promises.unlink(configPath).catch(() => { });
		try {
			await fs.promises.writeFile(configPath, lines.join(''), { flag: 'wx', mode: 0o600 });
			const child = spawn(rgDiskPath, remainingArgs, { cwd, env: { ...process.env, RIPGREP_CONFIG_PATH: configPath } });
			child.once('close', deleteConfig);
			return child;
		} catch (error) {
			await deleteConfig();
			throw error;
		}
	}
}

export function rangeToSearchRange(range: searchExtTypes.Range): SearchRange {
	return new SearchRange(range.start.line, range.start.character, range.end.line, range.end.character);
}

export function searchRangeToRange(range: SearchRange): searchExtTypes.Range {
	return new searchExtTypes.Range(range.startLineNumber, range.startColumn, range.endLineNumber, range.endColumn);
}

/**
 * The number of symbolic link loops a single ripgrep run may report before we stop following
 * symbolic links. ripgrep only detects links that point back to an ancestor, so a tree of
 * cross-linked symbolic links (e.g. a fake sysfs) makes it enumerate exponentially many paths
 * and the search effectively never finishes. Regular workspaces report about one loop per
 * self-referencing link.
 */
export const MAX_RIPGREP_SYMLINK_LOOPS = 1000;

/**
 * Counts the symbolic link loops that ripgrep reports on stderr while following symbolic links.
 */
export class RipgrepSymlinkLoopDetector {
	private loopCount = 0;
	private partialLine = '';

	/**
	 * @returns whether ripgrep has reported more than {@link MAX_RIPGREP_SYMLINK_LOOPS} loops
	 */
	handleStderr(data: string): boolean {
		const lines = (this.partialLine + data).split('\n');
		this.partialLine = lines.pop() ?? '';
		for (const line of lines) {
			if (line.includes('File system loop found')) {
				this.loopCount++;
			}
		}

		return this.loopCount > MAX_RIPGREP_SYMLINK_LOOPS;
	}
}

export interface IOutputChannel {
	appendLine(msg: string): void;
}

export class OutputChannel implements IOutputChannel {
	constructor(private prefix: string, @ILogService private readonly logService: ILogService) { }

	appendLine(msg: string): void {
		this.logService.debug(`${this.prefix}#search`, msg);
	}
}
