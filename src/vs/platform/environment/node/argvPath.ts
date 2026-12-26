/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync as nodeExistsSync } from 'fs';
import { homedir } from 'os';
import { resolveArgvConfigPath } from '../common/argvPath.js';

export function getArgvConfigPath(
	dataFolderName: string,
	env: NodeJS.ProcessEnv = process.env,
	homeDir: string = homedir(),
	platform: NodeJS.Platform = process.platform,
	existsSync: (path: string) => boolean = nodeExistsSync
): string {
	return resolveArgvConfigPath({
		platform,
		homeDir,
		dataFolderName,
		vscodePortable: env.VSCODE_PORTABLE,
		xdgConfigHome: env.XDG_CONFIG_HOME
	}, existsSync);
}
