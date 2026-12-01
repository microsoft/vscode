/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { IReader } from '../../../../base/common/observable.js';
import { themeColorFromId, ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { getChatSessionArtifacts, IChat, ISession, SessionArtifactKind } from '../../../services/sessions/common/session.js';
import { getSessionPullRequests, parseGitHubArtifactLink } from './github/sessionGitHubReferences.js';
import { linkKey } from './sessionLinks.js';

/**
 * A pull request a session recorded as its artifact on a host other than GitHub, such as Azure DevOps.
 * Only what the session recorded is known: there is no live state.
 */
export interface ISessionRecordedPullRequest {
	readonly uri: URI;
	readonly title: string;
	/** Pull request number parsed from {@link uri}, when the link has a recognizable shape. */
	readonly number?: number;
}

/** A pull request of a session, as shown in its row of the sessions list. */
export interface ISessionPullRequestLabel {
	/** Short reference, such as `#123` on GitHub or `!123` on Azure DevOps. */
	readonly label: string;
	readonly title: string;
	readonly uri: URI;
}

/** Status icon of a recorded pull request, whose state is unknown. */
export const recordedPullRequestIcon: ThemeIcon = { ...Codicon.gitPullRequest, color: themeColorFromId('descriptionForeground') };

const pullRequestNumberPattern = /\/(?:pullrequest|pull-requests|pull|merge_requests)\/(?<number>\d+)(?:\/|$)/i;

function parsePullRequestNumber(uri: URI): number | undefined {
	const value = pullRequestNumberPattern.exec(uri.path)?.groups?.number;
	return value !== undefined ? Number(value) : undefined;
}

function isAzureDevOpsLink(uri: URI): boolean {
	const authority = uri.authority.toLowerCase();
	return authority === 'dev.azure.com' || authority.endsWith('.visualstudio.com');
}

/**
 * Pull requests recorded as artifacts by `session` (or only by `chat`, when supplied) that live outside GitHub.
 * GitHub pull requests are excluded: the dedicated GitHub surfaces resolve those with their live state.
 */
export function getSessionRecordedNonGitHubPullRequests(session: ISession | undefined, reader: IReader | undefined, chat?: IChat): readonly ISessionRecordedPullRequest[] {
	const artifacts = chat ? getChatSessionArtifacts(session, chat, reader) : session?.artifacts?.read(reader) ?? [];
	const seen = new Set<string>();
	const pullRequests: ISessionRecordedPullRequest[] = [];
	for (const artifact of artifacts) {
		if (artifact.kind !== SessionArtifactKind.PullRequest || !artifact.isArtifact || !artifact.link || parseGitHubArtifactLink(artifact)) {
			continue;
		}
		const key = linkKey(artifact.link.toString());
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		pullRequests.push({ uri: artifact.link, title: artifact.label, number: parsePullRequestNumber(artifact.link) });
	}
	return pullRequests;
}

/** Every pull request `session` produced, GitHub ones first, as short labels for its row of the sessions list. */
export function getSessionPullRequestLabels(session: ISession, reader: IReader | undefined): readonly ISessionPullRequestLabel[] {
	const gitHub = getSessionPullRequests(session, reader).map(pullRequest => ({
		label: `#${pullRequest.number}`,
		title: pullRequest.title ?? `#${pullRequest.number}`,
		uri: pullRequest.uri,
	}));
	const recorded = getSessionRecordedNonGitHubPullRequests(session, reader).flatMap(pullRequest => pullRequest.number === undefined ? [] : [{
		label: `${isAzureDevOpsLink(pullRequest.uri) ? '!' : '#'}${pullRequest.number}`,
		title: pullRequest.title,
		uri: pullRequest.uri,
	}]);
	return [...gitHub, ...recorded];
}
