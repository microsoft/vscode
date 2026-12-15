/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Version of the action-platform CLI the Studio was tested with, from product.json. */
export interface IActionPlatformCliPin {
	readonly pinned: string;
	readonly range: string;
}

export type CliSource = 'pinned' | 'path' | 'none';

export type CliInstallState = 'idle' | 'installing' | 'installed' | 'failed' | 'unavailable';

export type CliResolutionReason = 'pinned' | 'inRange' | 'outOfRange' | 'unknownVersion' | 'noPin' | 'missing';

/** A CLI found on disk and the version its `--version` reported. */
export interface ICliCandidate {
	readonly path: string;
	readonly version?: string;
}

export interface ICliCandidates {
	readonly pin?: IActionPlatformCliPin;
	readonly pinned?: ICliCandidate;
	readonly onPath?: ICliCandidate;
	readonly install: CliInstallState;
	readonly installError?: string;
}

/** Which action-platform CLI the Studio uses and why. */
export interface ICliResolution {
	readonly source: CliSource;
	readonly version?: string;
	readonly path?: string;
	readonly degraded: boolean;
	readonly reason: CliResolutionReason;
	readonly pinnedVersion?: string;
	readonly pathVersion?: string;
	readonly install: CliInstallState;
	readonly installError?: string;
}

export type Semver = readonly [number, number, number, string];

const SEMVER = /^v?(?<major>\d+)\.(?<minor>\d+)(?:\.(?<patch>\d+))?(?:-(?<pre>[0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const COMPARATOR = /^(?<op>>=|<=|>|<|=)?(?<version>\S+)$/;

/** Parses `1.2.3`, `v1.2` or `1.2.3-rc.1`; returns undefined for anything else. */
export function parseSemver(value: string | undefined): Semver | undefined {
	const groups = SEMVER.exec((value ?? '').trim())?.groups;

	if (!groups) {
		return undefined;
	}

	return [Number(groups.major), Number(groups.minor), Number(groups.patch ?? 0), groups.pre ?? ''];
}

/** Compares two versions; a prerelease sorts before its release. */
export function compareSemver(a: Semver, b: Semver): number {
	for (let i = 0; i < 3; i++) {
		const diff = (a[i] as number) - (b[i] as number);

		if (diff !== 0) {
			return diff < 0 ? -1 : 1;
		}
	}

	if (a[3] === b[3]) {
		return 0;
	}

	if (!a[3] || !b[3]) {
		return a[3] ? -1 : 1;
	}

	return a[3] < b[3] ? -1 : 1;
}

/** True when the version meets every comparator of a range such as `>=0.87.0 <0.88.0`; prereleases match only a prerelease bound of the same version. */
export function satisfiesRange(version: string | undefined, range: string): boolean {
	const parsed = parseSemver(version);
	const comparators = range.trim().split(/\s+/).filter(Boolean);

	if (!parsed || !comparators.length) {
		return false;
	}

	if (parsed[3] && !comparators.some(comparator => {
		const bound = parseSemver(COMPARATOR.exec(comparator)?.groups?.version);

		return !!bound && !!bound[3] && bound[0] === parsed[0] && bound[1] === parsed[1] && bound[2] === parsed[2];
	})) {
		return false;
	}

	return comparators.every(comparator => {
		const groups = COMPARATOR.exec(comparator)?.groups;
		const bound = parseSemver(groups?.version);

		if (!groups || !bound) {
			return false;
		}

		const diff = compareSemver(parsed, bound);

		switch (groups.op) {
			case '>=': return diff >= 0;
			case '<=': return diff <= 0;
			case '>': return diff > 0;
			case '<': return diff < 0;
			default: return diff === 0;
		}
	});
}

/** True when the pinned install reported exactly the pinned version. */
export function isHealthyPinned(candidate: ICliCandidate | undefined, pin: IActionPlatformCliPin | undefined): boolean {
	const version = parseSemver(candidate?.version);
	const pinned = parseSemver(pin?.pinned);

	return !!version && !!pinned && compareSemver(version, pinned) === 0;
}

/** Picks the CLI to use: healthy pinned install, then PATH within range, then PATH flagged degraded, then none. */
export function resolveCliSource(candidates: ICliCandidates): ICliResolution {
	const { pin, pinned, onPath, install, installError } = candidates;
	const base = { pinnedVersion: pin?.pinned, pathVersion: onPath?.version, install, installError };

	if (pinned && isHealthyPinned(pinned, pin)) {
		return { ...base, source: 'pinned', path: pinned.path, version: pinned.version, degraded: false, reason: 'pinned' };
	}

	if (!onPath) {
		return { ...base, source: 'none', degraded: true, reason: 'missing' };
	}

	const found = { ...base, source: 'path' as const, path: onPath.path, version: onPath.version };

	if (!pin) {
		return { ...found, degraded: false, reason: 'noPin' };
	}

	if (!parseSemver(onPath.version)) {
		return { ...found, degraded: true, reason: 'unknownVersion' };
	}

	return satisfiesRange(onPath.version, pin.range) ? { ...found, degraded: false, reason: 'inRange' } : { ...found, degraded: true, reason: 'outOfRange' };
}

/** True when CLI-dependent features (agent MCP config, local release and deploy) may run. */
export function cliFeaturesEnabled(resolution: ICliResolution | undefined): boolean {
	return !!resolution && resolution.source !== 'none' && !resolution.degraded;
}

/** Relative path of the CLI executable inside a venv. */
export function venvCliPath(windows: boolean): readonly string[] {
	return windows ? ['Scripts', 'action-platform.exe'] : ['bin', 'action-platform'];
}

/** Relative path of the Python interpreter inside a venv. */
export function venvPythonPath(windows: boolean): readonly string[] {
	return windows ? ['Scripts', 'python.exe'] : ['bin', 'python'];
}

/** Argv lists that build the pinned venv with uv when present, otherwise with python3 and pip. */
export function cliInstallSteps(tool: { readonly uv?: string; readonly python?: string }, venv: string, python: string, pinned: string): readonly (readonly string[])[] | undefined {
	const spec = `action-platform==${pinned}`;

	if (tool.uv) {
		return [[tool.uv, 'venv', '--quiet', venv], [tool.uv, 'pip', 'install', '--quiet', '--python', python, spec]];
	}

	if (tool.python) {
		return [[tool.python, '-m', 'venv', venv], [python, '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', spec]];
	}

	return undefined;
}
