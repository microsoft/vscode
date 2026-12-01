/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ICwdDetectionCapability, TerminalCapability } from './capabilities.js';

export class CwdDetectionCapability extends Disposable implements ICwdDetectionCapability {
	readonly type = TerminalCapability.CwdDetection;
	private _cwd = '';
	private _isTrusted = true;
	private _verifiedCwd: string | undefined;
	private _cwds = new Map</*cwd*/string, /*frequency*/number>();

	/**
	 * Gets the list of cwds seen in this session in order of last accessed.
	 */
	get cwds(): string[] {
		return Array.from(this._cwds.keys());
	}

	get isTrusted(): boolean {
		return this._isTrusted;
	}

	get hasVerifiedCwd(): boolean {
		return this._verifiedCwd !== undefined;
	}

	private readonly _onDidChangeCwd = this._register(new Emitter<string>());
	readonly onDidChangeCwd = this._onDidChangeCwd.event;

	getCwd(): string {
		return this._cwd;
	}

	updateCwd(cwd: string, isTrusted: boolean = true): void {
		if (isTrusted) {
			this._verifiedCwd = cwd;
		} else if (this._isTrusted && this._verifiedCwd !== undefined && isSameCwd(cwd, this._verifiedCwd)) {
			// Repeating the verified cwd without a nonce, like a prompt's own OSC 7, keeps it trusted
			isTrusted = true;
		}
		const didChange = this._cwd !== cwd || this._isTrusted !== isTrusted;
		this._cwd = cwd;
		this._isTrusted = isTrusted;
		const count = this._cwds.get(this._cwd) || 0;
		this._cwds.delete(this._cwd); // Delete to put it at the bottom of the iterable
		this._cwds.set(this._cwd, count + 1);
		if (didChange) {
			this._onDidChangeCwd.fire(cwd);
		}
	}
}

/**
 * Whether an untrusted cwd report names the verified cwd. A verified Windows drive path like `C:\x`
 * or UNC path like `\\server\share\x` matches the same path with a leading `/`, as OSC 7 reports it,
 * `/` instead of `\` and a different drive letter case. POSIX shells always verify a path starting
 * with `/`, so their reports must match exactly.
 */
function isSameCwd(cwd: string, verifiedCwd: string): boolean {
	if (cwd === verifiedCwd) {
		return true;
	}
	if (!/^(?:[a-zA-Z]:[\\/]|\\\\)/.test(verifiedCwd)) {
		return false;
	}
	return normalizeWindowsPath(cwd.replace(/^\/(?=[a-zA-Z]:[\\/]|[\\/]{2})/, '')) === normalizeWindowsPath(verifiedCwd);
}

function normalizeWindowsPath(path: string): string {
	return path.replaceAll('/', '\\').replace(/^[a-z]:/, drive => drive.toUpperCase());
}
