/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { GitHubActor, PullRequestReview } from './githubPullRequestService.js';

const maintainerAssociations = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const copilotReviewerLogins = new Set(['copilot', 'copilot-pull-request-reviewer']);

export function isCopilotReviewAuthor(login: string | undefined): boolean {
	return !!login && copilotReviewerLogins.has(login.toLowerCase().replace(/\[bot\]$/, ''));
}

export function isPullRequestFeedbackAuthor(actor: GitHubActor | undefined): boolean {
	return !!actor && (maintainerAssociations.has(actor.association?.toUpperCase() ?? '')
		|| actor.id === '175728472'
		|| isCopilotReviewAuthor(actor.login));
}

/**
 * Each reviewer's latest approval, change request or dismissal, which is the review state GitHub applies to them.
 * Comments and pending reviews do not change that state.
 */
export function getLatestPullRequestReviews(reviews: readonly PullRequestReview[] | undefined): readonly PullRequestReview[] {
	const latest = new Map<string, PullRequestReview>();
	for (const review of reviews ?? []) {
		if (review.state.toUpperCase() === 'COMMENTED' || review.state.toUpperCase() === 'PENDING') {
			continue;
		}
		const key = review.author?.id ?? review.author?.login.toLowerCase() ?? review.id;
		const current = latest.get(key);
		if (!current || (review.submittedAt ?? '') >= (current.submittedAt ?? '')) {
			latest.set(key, review);
		}
	}
	return [...latest.values()];
}
