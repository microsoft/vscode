/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { posix, win32 } from '../../../base/common/path.js';

export interface IArgvConfigPathOptions {
	readonly platform: string;
	readonly homeDir: string;
	readonly dataFolderName: string;
	readonly vscodePortable?: string;
	readonly xdgConfigHome?: string;
}

export interface IArgvConfigCandidates {
	readonly primary: string;
	readonly fallback?: string;
}

/**
 * Resolves the XDG config base directory on Linux per the XDG Base Directory Specification:
 * only a non-empty absolute `XDG_CONFIG_HOME` is honored; otherwise `~/.config` is used.
 */
export function getXdgConfigHome(homeDir: string, xdgConfigHome: string | undefined): string {
	if (xdgConfigHome && posix.isAbsolute(xdgConfigHome)) {
		return xdgConfigHome;
	}

	return posix.join(homeDir, '.config');
}

/**
 * Computes candidate `argv.json` paths using the product `dataFolderName` convention.
 * - Portable mode always resolves to `<VSCODE_PORTABLE>/argv.json`.
 * - Non-Linux platforms always resolve to `<homeDir>/<dataFolderName>/argv.json`.
 * - Linux uses `<XDG_CONFIG_HOME>/<dataFolderName>/argv.json` as primary and
 *   `<homeDir>/<dataFolderName>/argv.json` as a non-destructive legacy fallback.
 */
export function getArgvConfigCandidates(options: IArgvConfigPathOptions): IArgvConfigCandidates {
	const paths = options.platform === 'win32' ? win32 : posix;

	if (options.vscodePortable) {
		return {
			primary: paths.join(options.vscodePortable, 'argv.json')
		};
	}

	const legacy = paths.join(options.homeDir, options.dataFolderName, 'argv.json');
	if (options.platform !== 'linux') {
		return { primary: legacy };
	}

	const xdgBase = getXdgConfigHome(options.homeDir, options.xdgConfigHome);
	const xdg = posix.join(xdgBase, options.dataFolderName, 'argv.json');
	return xdg === legacy ? { primary: xdg } : { primary: xdg, fallback: legacy };
}

/**
 * Resolves the effective `argv.json` path without moving or deleting existing files.
 * On Linux in non-portable mode, prefers an existing XDG file, falls back to an existing
 * legacy file, and defaults to the XDG path when neither exists.
 */
export function resolveArgvConfigPath(options: IArgvConfigPathOptions, existsSync: (path: string) => boolean): string {
	const { primary, fallback } = getArgvConfigCandidates(options);
	if (fallback && !existsSync(primary) && existsSync(fallback)) {
		return fallback;
	}

	return primary;
}
