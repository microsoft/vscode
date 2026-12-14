/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IActionPlatformScopeSummary {
	readonly target: string;
	readonly stage?: string | null;
	readonly version: string;
	readonly status: string;
	readonly stale?: boolean;
	readonly finished_at?: string | null;
	readonly live_version?: string | null;
}

export interface IActionPlatformDeployments {
	readonly summary?: readonly IActionPlatformScopeSummary[];
	readonly error?: string | null;
}

export interface IActionPlatformRelease {
	readonly id: string;
	readonly tag: string;
	readonly version?: string;
	readonly name?: string | null;
	readonly body?: string | null;
	readonly url?: string | null;
	readonly prerelease: boolean;
	readonly draft: boolean;
	readonly published_at?: string | null;
}

export interface IActionPlatformReleasePage {
	readonly items: readonly IActionPlatformRelease[];
}

export function scopeName(summary: IActionPlatformScopeSummary): string {
	return summary.stage ? `${summary.stage} · ${summary.target}` : summary.target;
}

export function sortScopes(summaries: readonly IActionPlatformScopeSummary[]): IActionPlatformScopeSummary[] {
	return [...summaries].sort((a, b) => scopeName(a).localeCompare(scopeName(b)));
}

export function publishedReleases(items: readonly IActionPlatformRelease[], limit: number): IActionPlatformRelease[] {
	return items
		.filter(release => !release.draft)
		.sort((a, b) => (b.published_at ?? '').localeCompare(a.published_at ?? ''))
		.slice(0, limit);
}

export function releaseNotes(release: IActionPlatformRelease): string {
	const title = release.name || release.tag;
	const body = release.body?.trim();

	return `# ${title}\n\n${body || '_No release notes._'}\n`;
}
