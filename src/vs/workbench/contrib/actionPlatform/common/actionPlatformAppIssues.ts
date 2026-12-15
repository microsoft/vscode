/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IAppIssue {
	readonly number: number;
	readonly title: string;
	readonly url: string;
	readonly labels: string[];
	readonly updatedAt: string;
	readonly body: string;
	readonly state: 'open' | 'closed';
}

export interface IParsedAppIssues {
	readonly issues: IAppIssue[];
	readonly error?: string;
}

const APP_ISSUES_FLAGS: readonly string[] = ['--state', 'open', '--limit', '30', '--json', 'number,title,url,labels,updatedAt,body,state'];

/**
 * The owner/name of a GitHub repository url, or undefined when the url is not a GitHub one.
 */
export function githubRepository(url: string | undefined): string | undefined {
	const match = /github\.com[:/](?<owner>[^/\s]+)\/(?<name>[^/\s]+?)(?:\.git)?\/?$/.exec((url ?? '').trim());

	return match?.groups ? `${match.groups.owner}/${match.groups.name}` : undefined;
}

/**
 * The gh arguments listing the open issues of a repository.
 */
export function appIssuesArgv(repository: string): string[] {
	return ['gh', 'issue', 'list', '--repo', repository, ...APP_ISSUES_FLAGS];
}

/**
 * Parses the JSON printed by `gh issue list --json number,title,url,labels,updatedAt,body,state`.
 */
export function parseAppIssues(output: string): IParsedAppIssues {
	const text = output.trim();

	if (!text) {
		return { issues: [] };
	}

	let data: unknown;

	try {
		data = JSON.parse(text);
	} catch {
		return { issues: [], error: 'invalid JSON' };
	}

	if (!Array.isArray(data)) {
		return { issues: [], error: 'invalid JSON' };
	}

	const issues: IAppIssue[] = [];

	for (const entry of data) {
		if (!entry || typeof entry.number !== 'number' || typeof entry.title !== 'string') {
			continue;
		}

		const labels: unknown[] = Array.isArray(entry.labels) ? entry.labels : [];

		issues.push({
			number: entry.number,
			title: entry.title,
			url: typeof entry.url === 'string' ? entry.url : '',
			labels: labels.map(label => typeof label === 'string' ? label : (label as { name?: unknown } | undefined)?.name).filter((name): name is string => typeof name === 'string'),
			updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : '',
			body: typeof entry.body === 'string' ? entry.body : '',
			state: typeof entry.state === 'string' && entry.state.toLowerCase() === 'closed' ? 'closed' : 'open',
		});
	}

	return { issues };
}

/**
 * Whether the issue number, title or labels contain the search text.
 */
export function issueMatches(issue: IAppIssue, search: string): boolean {
	const needle = search.trim().toLowerCase();

	return !needle || `#${issue.number} ${issue.title} ${issue.labels.join(' ')}`.toLowerCase().includes(needle);
}

/**
 * The first `shown` issues and how many are left out.
 */
export function pageIssues<T>(issues: readonly T[], shown: number): { readonly visible: readonly T[]; readonly hidden: number } {
	const visible = issues.slice(0, Math.max(0, shown));

	return { visible, hidden: issues.length - visible.length };
}
