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
}

export interface IParsedAppIssues {
	readonly issues: IAppIssue[];
	readonly error?: string;
}

export const APP_ISSUES_ARGV: readonly string[] = ['gh', 'issue', 'list', '--state', 'open', '--limit', '30', '--json', 'number,title,url,labels,updatedAt'];

/**
 * Parses the JSON printed by `gh issue list --json number,title,url,labels,updatedAt`.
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
		});
	}

	return { issues };
}

export function issueTaskDescription(issue: IAppIssue): string {
	return `Resolve #${issue.number}: ${issue.title}\n${issue.url}`;
}
