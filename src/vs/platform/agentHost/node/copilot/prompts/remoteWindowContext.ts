/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { platform } from 'os';
import { URI } from '../../../../../base/common/uri.js';

/**
 * Builds the one-line remote-window note appended to the SDK's
 * `environment_context` section's trailing content, or `undefined` when the
 * working directory is not a UNC path into WSL and the section needs no
 * correction.
 *
 * The note matters because a `\\wsl.localhost\<distro>\...` working directory
 * names files on a Linux filesystem inside WSL while the agent process keeps
 * the client's Windows OS. Without the note the model reads the prompt's
 * `Operating System: windows` line, issues Windows-only probes against a Linux
 * filesystem, and mishandles the backslash path — the wrong-path failure mode
 * reported for agents-window sessions on remote windows.
 */
export function describeRemoteWindowContext(workingDirectory: URI | undefined): string | undefined {
	const wslDistro = getWslUncDistro(workingDirectory);
	if (!wslDistro) {
		return undefined;
	}
	return `This window is a Remote window connected to WSL: ${wslDistro}; the working directory's files live inside that Linux distribution, while tools keep running on ${describePlatform(platform())}. Keep the UNC form (\\\\wsl.localhost\\${wslDistro}\\...) for file access, and use that distribution's native forward-slash paths only for commands executed inside it.`;
}

/**
 * Returns the distribution name for a `file:` URI whose authority is the WSL
 * UNC provider (`wsl.localhost` / `wsl$`) and whose first path component names
 * a distribution; `undefined` for any other URI shape.
 */
export function getWslUncDistro(workingDirectory: URI | undefined): string | undefined {
	if (!workingDirectory || workingDirectory.scheme !== 'file') {
		return undefined;
	}
	const authority = workingDirectory.authority.toLowerCase();
	if (authority !== 'wsl.localhost' && authority !== 'wsl$') {
		return undefined;
	}
	const segments = workingDirectory.path.split('/').filter(s => s.length > 0);
	const distro = segments[0];
	// A bare UNC root (no distribution segment) and a path escaped into a
	// single segment (percent-encoded backslashes, any hex case) name no distribution.
	if (!distro || /%5c/i.test(distro) || distro.includes('\\')) {
		return undefined;
	}
	return distro;
}

function describePlatform(nodePlatform: NodeJS.Platform): string {
	switch (nodePlatform) {
		case 'win32': return 'Windows';
		case 'darwin': return 'macOS';
		case 'linux': return 'Linux';
		default: return nodePlatform;
	}
}
