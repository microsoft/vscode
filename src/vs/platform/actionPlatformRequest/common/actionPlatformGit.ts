/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IActionPlatformGitStatus {
	readonly exists: boolean;
	readonly repository: boolean;
	readonly branch?: string;
	readonly upstream?: string;
	readonly ahead: number;
	readonly behind: number;
	readonly dirty: boolean;
}

export interface IActionPlatformGitStatusRequest {
	readonly dir: string;
	readonly fetch?: boolean;
}

export interface IActionPlatformGitCloneRequest {
	readonly url: string;
	readonly dir: string;
}

export type ActionPlatformPullOutcome = 'updated' | 'upToDate' | 'dirty' | 'diverged' | 'noUpstream' | 'notRepository';

export interface IActionPlatformGitPullResult {
	readonly outcome: ActionPlatformPullOutcome;
	readonly status: IActionPlatformGitStatus;
}

export const MISSING_GIT_STATUS: IActionPlatformGitStatus = { exists: false, repository: false, ahead: 0, behind: 0, dirty: false };

const SCP_LIKE = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._~/-]+$/;

export function isAllowedCloneUrl(value: string): boolean {
	if (!value || value.startsWith('-') || /\s/.test(value)) {
		return false;
	}

	if (SCP_LIKE.test(value)) {
		return true;
	}

	try {
		const url = new URL(value);

		return url.protocol === 'https:' || url.protocol === 'ssh:';
	} catch {
		return false;
	}
}

export function isAbsoluteFolder(value: string): boolean {
	return typeof value === 'string' && (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) && !value.split(/[\\/]/).includes('..');
}

export function parsePorcelainStatus(output: string): Omit<IActionPlatformGitStatus, 'exists' | 'repository'> {
	let branch: string | undefined;
	let upstream: string | undefined;
	let ahead = 0;
	let behind = 0;
	let dirty = false;

	for (const line of output.split('\n')) {
		if (line.startsWith('# branch.head ')) {
			const head = line.slice('# branch.head '.length).trim();

			branch = head === '(detached)' ? undefined : head;
		} else if (line.startsWith('# branch.upstream ')) {
			upstream = line.slice('# branch.upstream '.length).trim();
		} else if (line.startsWith('# branch.ab ')) {
			const match = /\+(?<ahead>\d+) -(?<behind>\d+)/.exec(line);

			ahead = Number(match?.groups?.ahead ?? 0);
			behind = Number(match?.groups?.behind ?? 0);
		} else if (line.trim() && !line.startsWith('#')) {
			dirty = true;
		}
	}

	return { branch, upstream, ahead, behind, dirty };
}

export function pullDecision(status: IActionPlatformGitStatus): ActionPlatformPullOutcome | undefined {
	if (!status.repository) {
		return 'notRepository';
	}

	if (status.dirty) {
		return 'dirty';
	}

	if (!status.upstream) {
		return 'noUpstream';
	}

	if (status.ahead > 0 && status.behind > 0) {
		return 'diverged';
	}

	if (status.behind === 0) {
		return 'upToDate';
	}

	return undefined;
}
