/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Promises } from '../../../base/node/pfs.js';

export interface IElevatedFileArgs {
	readonly source: string;
	readonly target: string;
}

/**
 * Creates the arguments file for an elevated file write. The file is created
 * exclusively and, on POSIX, with owner-only permissions so that another
 * process running as the same user cannot replace it while the elevated
 * process is being spawned.
 */
export async function writeElevatedFileArgs(argsFile: string, args: IElevatedFileArgs): Promise<void> {
	await Promises.writeFile(argsFile, JSON.stringify(args), { flag: 'wx', mode: 0o600 });
}
