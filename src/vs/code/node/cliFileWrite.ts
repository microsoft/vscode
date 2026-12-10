/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { chmodSync, copyFileSync, existsSync, lstatSync, readFileSync, statSync, truncateSync, unlinkSync } from 'fs';
import { randomPath } from '../../base/common/extpath.js';
import { dirname, isAbsolute } from '../../base/common/path.js';
import { isWindows } from '../../base/common/platform.js';
import { writeFileSync } from '../../base/node/pfs.js';

export const invalidFileWriteArguments = 'Using --file-write with invalid arguments.';

export interface IFileWriteArguments {
	readonly source: string;
	readonly target: string;
}

export interface IFileWriteOptions {
	readonly unlock?: boolean;
}

export interface IFileWriteStats {
	readonly mode: number;
	isFile(): boolean;
	isSymbolicLink(): boolean;
}

export interface IFileWriteOperations {
	readonly chmod: (path: string, mode: number) => void;
	readonly copyFile: (source: string, target: string) => void;
	readonly exists: (path: string) => boolean;
	readonly lstat: (path: string) => IFileWriteStats;
	readonly readFile: (path: string) => Buffer;
	readonly stat: (path: string) => IFileWriteStats;
	readonly truncate: (path: string, length: number) => void;
	readonly unlink: (path: string) => void;
	readonly writeFile: (path: string, data: Buffer, options?: { readonly flag?: string }) => void;
}

export const nodeFileWriteOperations: IFileWriteOperations = {
	chmod: (path, mode) => chmodSync(path, mode),
	copyFile: (source, target) => copyFileSync(source, target),
	exists: path => existsSync(path),
	lstat: path => lstatSync(path),
	readFile: path => readFileSync(path),
	stat: path => statSync(path),
	truncate: (path, length) => truncateSync(path, length),
	unlink: path => unlinkSync(path),
	writeFile: (path, data, options) => writeFileSync(path, data, options),
};

/**
 * Reads the arguments file passed with `--file-write`. Also validates the
 * arguments file itself, but not the source and target paths it contains:
 * on Windows, those may point to UNC paths that need to be added to the
 * allowlist before they can be checked for existence.
 */
export function readFileWriteArguments(argsFile: string | undefined, ops: IFileWriteOperations = nodeFileWriteOperations): { source: unknown; target: unknown } {
	if (!argsFile || !isAbsolute(argsFile) || !ops.exists(argsFile) || !ops.lstat(argsFile).isFile() || ops.lstat(argsFile).isSymbolicLink()) {
		throw new Error(invalidFileWriteArguments);
	}

	let argsContents: unknown;
	try {
		argsContents = JSON.parse(ops.readFile(argsFile).toString('utf8'));
	} catch {
		throw new Error(invalidFileWriteArguments);
	}

	if (!argsContents || typeof argsContents !== 'object') {
		throw new Error(invalidFileWriteArguments);
	}

	return { source: (argsContents as { source?: unknown }).source, target: (argsContents as { target?: unknown }).target };
}

/**
 * Validates the source and target paths of a `--file-write` request. Rejects
 * paths that are symbolic links, so that the elevated process cannot be made
 * to write through a reparse point to a location the user did not pick.
 */
export function validateFileWriteArguments(source: unknown, target: unknown, ops: IFileWriteOperations = nodeFileWriteOperations): IFileWriteArguments {
	if (
		typeof source !== 'string' || typeof target !== 'string' ||
		!source || !target || source === target ||				// make sure source and target are provided and are not the same
		!isAbsolute(source) || !isAbsolute(target) ||			// make sure both source and target are absolute paths
		!ops.exists(source) || !ops.lstat(source).isFile() || ops.lstat(source).isSymbolicLink() ||	// make sure source exists as a regular file
		!ops.exists(target) || !ops.lstat(target).isFile() || ops.lstat(target).isSymbolicLink()		// make sure target exists as a regular file
	) {
		throw new Error(invalidFileWriteArguments);
	}

	return { source, target };
}

/**
 * Writes `source` to `target`, optionally unlocking the target first when it is read-only.
 */
export function writeFileElevated(args: IFileWriteArguments, options: IFileWriteOptions = {}, ops: IFileWriteOperations = nodeFileWriteOperations): void {
	const data = ops.readFile(args.source);

	let targetMode = 0;
	let restoreMode = false;
	if (options.unlock) {
		targetMode = ops.stat(args.target).mode;
		if (!(targetMode & 0o200 /* File mode indicating writable by owner */)) {
			ops.chmod(args.target, targetMode | 0o200);
			restoreMode = true;
		}
	}

	let writeError: Error | undefined;
	try {
		if (isWindows) {
			writeFileOnWindows(args.target, data, ops);
		} else {
			ops.writeFile(args.target, data);
		}
	} catch (error) {
		writeError = error as Error;
	}

	let restoreError: Error | undefined;
	if (restoreMode) {
		try {
			ops.chmod(args.target, targetMode);
		} catch (error) {
			restoreError = error as Error;
		}
	}

	if (writeError && restoreError) {
		throw new Error(`${writeError.message} (also failed to restore the original file mode: ${restoreError.message})`);
	}
	if (writeError) {
		throw writeError;
	}
	if (restoreError) {
		throw restoreError;
	}
}

/**
 * Writes `data` to `target` on Windows without losing the original contents
 * if the write fails. The target is written in place with `truncate` + `r+`
 * so that its file attributes (https://github.com/microsoft/vscode/issues/931)
 * and alternate data streams (https://github.com/microsoft/vscode/issues/6363)
 * are preserved; the original contents are backed up first and restored when
 * the write fails.
 */
function writeFileOnWindows(target: string, data: Buffer, ops: IFileWriteOperations): void {
	const backupFile = randomPath(dirname(target), '.vscode-elevated-write');
	ops.copyFile(target, backupFile);
	try {
		// The copy can be read-only when the target is read-only; make it
		// writable so that it can always be cleaned up.
		try {
			ops.chmod(backupFile, 0o666);
		} catch {
			// ignore: the backup file may not exist
		}

		ops.truncate(target, 0);
		ops.writeFile(target, data, { flag: 'r+' });
	} catch (error) {
		try {
			ops.copyFile(backupFile, target);
		} catch {
			// ignore: the original contents are best-effort restored
		}
		throw error;
	} finally {
		try {
			ops.unlink(backupFile);
		} catch {
			// ignore: the backup file may not exist
		}
	}
}
