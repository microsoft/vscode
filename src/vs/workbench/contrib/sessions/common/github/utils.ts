/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { GITHUB_REMOTE_FILE_SCHEME } from '../../../../services/sessions/common/session.js';
import { IGitHubChangedFile, IGitHubPullRequestSummary } from './types.js';

export interface IPullRequestContentUriParams {
	readonly owner: string;
	readonly repo: string;
	readonly prNumber: number;
	readonly commitSha: string;
	readonly isBase: boolean;
	readonly previousFileName?: string;
	readonly status?: IGitHubChangedFile['status'];
}

export interface IPullRequestContentUriData extends IPullRequestContentUriParams {
	readonly fileName: string;
}

export function toPRContentUri(fileName: string, params: IPullRequestContentUriParams): URI {
	return URI.from({
		scheme: Schemas.copilotPr,
		path: `/${fileName}`,
		query: JSON.stringify({ ...params, fileName })
	});
}

export function parsePRContentUri(resource: URI): IPullRequestContentUriData | undefined {
	if (resource.scheme !== Schemas.copilotPr) {
		return undefined;
	}
	try {
		const value = JSON.parse(resource.query) as Partial<IPullRequestContentUriData>;
		if (
			typeof value.owner !== 'string'
			|| typeof value.repo !== 'string'
			|| !Number.isInteger(value.prNumber)
			|| typeof value.commitSha !== 'string'
			|| typeof value.isBase !== 'boolean'
			|| typeof value.fileName !== 'string'
		) {
			return undefined;
		}
		return value as IPullRequestContentUriData;
	} catch {
		return undefined;
	}
}

export function getPullRequestKey(owner: string, repo: string, prNumber: number): string {
	return `${owner}/${repo}/${prNumber}`;
}

/** Builds the URL of a pull request on github.com, or on `enterpriseHost` when the account is on GitHub Enterprise. */
export function createPullRequestUrl(owner: string, repo: string, pullRequestNumber: number, enterpriseHost?: string): string {
	return URI.from({ scheme: 'https', authority: enterpriseHost ?? 'github.com', path: `/${owner}/${repo}/pull/${pullRequestNumber}` }).toString();
}

/** The text a pull request is found by: its number (`#42`), title and author. */
export function getPullRequestFilterText(pullRequest: IGitHubPullRequestSummary): string {
	return `#${pullRequest.number} ${pullRequest.title} ${pullRequest.author.login}`;
}

/** Whether `query` (case-insensitive) is in the pull request's {@link getPullRequestFilterText}. */
export function pullRequestMatchesQuery(pullRequest: IGitHubPullRequestSummary, query: string): boolean {
	const normalizedQuery = query.trim().toLowerCase();
	if (!normalizedQuery) {
		return true;
	}
	return getPullRequestFilterText(pullRequest).toLowerCase().includes(normalizedQuery);
}

/** Adds `incoming` to `existing`, updating pull requests listed in both, which keep the viewer groups of either. */
export function mergePullRequestSummaries(existing: readonly IGitHubPullRequestSummary[], incoming: readonly IGitHubPullRequestSummary[]): IGitHubPullRequestSummary[] {
	const result = [...existing];
	const indices = new Map(result.map((pullRequest, index) => [pullRequest.number, index]));
	for (const pullRequest of incoming) {
		const index = indices.get(pullRequest.number);
		if (index === undefined) {
			indices.set(pullRequest.number, result.length);
			result.push(pullRequest);
		} else {
			const current = result[index];
			result[index] = {
				...current,
				...pullRequest,
				reviewRequestedFromViewer: current.reviewRequestedFromViewer || pullRequest.reviewRequestedFromViewer,
				assignedToViewer: current.assignedToViewer || pullRequest.assignedToViewer,
			};
		}
	}
	return result;
}

export function getGitHubRepositoryFromUri(uri: URI): { readonly owner: string; readonly repo: string } | undefined {
	if (uri.scheme !== GITHUB_REMOTE_FILE_SCHEME) {
		return undefined;
	}
	const segments = uri.path.split('/').filter(Boolean);
	if (segments.length < 2) {
		return undefined;
	}
	try {
		return {
			owner: decodeURIComponent(segments[0]),
			repo: decodeURIComponent(segments[1]),
		};
	} catch {
		return undefined;
	}
}
