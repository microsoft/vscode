/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { chmodSync, existsSync, readFileSync, statSync, truncateSync } from 'fs';
import { isAbsolute } from '../../base/common/path.js';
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
}

export interface IFileWriteOperations {
	readonly chmod: (path: string, mode: number) => void;
	readonly exists: (path: string) => boolean;
	readonly readFile: (path: string) => Buffer;
	readonly stat: (path: string) => IFileWriteStats;
	readonly truncate: (path: string, length: number) => void;
	readonly writeFile: (path: string, data: Buffer, options?: { readonly flag?: string }) => void;
}

export const nodeFileWriteOperations: IFileWriteOperations = {
	chmod: (path, mode) => chmodSync(path, mode),
	exists: path => existsSync(path),
	readFile: path => readFileSync(path),
	stat: path => statSync(path),
	truncate: (path, length) => truncateSync(path, length),
	writeFile: (path, data, options) => writeFileSync(path, data, options),
};

/**
 * Reads the arguments file passed with `--file-write`. Also validates the
 * arguments file itself, but not the source and target paths it contains:
 * on Windows, those may point to UNC paths that need to be added to the
 * allowlist before they can be checked for existence.
 */
export function readFileWriteArguments(argsFile: string | undefined, ops: IFileWriteOperations = nodeFileWriteOperations): { source: unknown; target: unknown } {
	if (!argsFile || !isAbsolute(argsFile) || !ops.exists(argsFile) || !ops.stat(argsFile).isFile()) {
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
 * Validates the source and target paths of a `--file-write` request.
 */
export function validateFileWriteArguments(source: unknown, target: unknown, ops: IFileWriteOperations = nodeFileWriteOperations): IFileWriteArguments {
	if (
		typeof source !== 'string' || typeof target !== 'string' ||
		!source || !target || source === target ||				// make sure source and target are provided and are not the same
		!isAbsolute(source) || !isAbsolute(target) ||			// make sure both source and target are absolute paths
		!ops.exists(source) || !ops.stat(source).isFile() ||	// make sure source exists as file
		!ops.exists(target) || !ops.stat(target).isFile()		// make sure target exists as file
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
			// On Windows we use a different strategy of saving the file
			// by first truncating the file and then writing with r+ mode.
			// This helps to save hidden files on Windows
			// (see https://github.com/microsoft/vscode/issues/931) and
			// prevent removing alternate data streams
			// (see https://github.com/microsoft/vscode/issues/6363)
			ops.truncate(args.target, 0);
			ops.writeFile(args.target, data, { flag: 'r+' });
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
