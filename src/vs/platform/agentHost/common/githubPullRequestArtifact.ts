/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { convertSimple2RegExpPattern } from '../../../base/common/strings.js';
import { isArrayOf, isString } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { ArtifactAutomationOption } from '../../artifactIntegrations/common/artifactIntegration.js';
import { FragmentState, PullRequestCheck, PullRequestMergeability, PullRequestReview, PullRequestReviewThread, PullRequestSnapshot } from '../../github/common/githubPullRequestService.js';
import { getLatestPullRequestReviews, isPullRequestFeedbackAuthor } from '../../github/common/pullRequestFeedback.js';
import { classifyRequiredPullRequestChecks, getPullRequestCheckState, PullRequestCheckState, toMissingRequiredCheck, toUnreportedCheckSuiteCheck } from '../../github/common/pullRequestRequiredChecks.js';
import { deriveGitHubEndpoints } from '../../github/common/githubEndpoints.js';

export const gitHubPullRequestArtifactIntegrationId = 'github.pullRequest';
export const gitHubPullRequestMarkReadyIgnoredChecksSetting = 'chat.artifactIntegrations.githubPullRequests.autoMarkReadyIgnoredChecks';
export type GitHubPullRequestArtifactActionId = 'addressReviews' | 'fixCI' | 'resolveConflicts' | 'markReady' | 'merge';

export const gitHubPullRequestArtifactOptions: readonly ArtifactAutomationOption[] = [
	{
		id: 'addressReviews', kind: 'boolean', defaultValue: false, actionIds: ['addressReviews'], maxAttempts: 3,
		label: localize('prArtifact.autoReviews', "Automatically Address Reviews"),
		description: localize('prArtifact.autoReviews.description', "When collaborators or Copilot leave review comments, the agent addresses them and pushes the changes."),
	},
	{
		id: 'fixCI', kind: 'boolean', defaultValue: false, actionIds: ['fixCI'], maxAttempts: 3,
		label: localize('prArtifact.autoCI', "Automatically Fix CI"),
		description: localize('prArtifact.autoCI.description', "When required checks fail, the agent fixes the failures and pushes the changes."),
	},
	{
		id: 'resolveConflicts', kind: 'boolean', defaultValue: false, actionIds: ['resolveConflicts'], maxAttempts: 3,
		label: localize('prArtifact.autoConflicts', "Automatically Update Branch"),
		description: localize('prArtifact.autoConflicts.description', "When the branch has merge conflicts or falls behind, the agent updates it and pushes the changes."),
	},
	{
		id: 'markReady', kind: 'boolean', defaultValue: false, actionIds: ['markReady'], maxAttempts: 1,
		label: localize('prArtifact.autoReady', "Automatically Mark Ready"),
		description: localize('prArtifact.autoReady.description', "When required checks pass and review comments are resolved, the draft is marked ready for review."),
	},
	{
		id: 'merge', kind: 'enum', defaultValue: 'never', disabledValue: 'never', actionIds: ['merge'], maxAttempts: 1,
		label: localize('prArtifact.autoMerge', "Merge Automatically When Ready"),
		description: localize('prArtifact.autoMerge.description', "When required checks pass, review comments are resolved, and GitHub allows it, the pull request is merged. This is separate from GitHub's native auto-merge."),
		// From least to most permissive, as they are shown side by side.
		choices: [
			{ value: 'never', label: localize('prArtifact.mergeOff', "Off") },
			{
				value: 'ifUnchanged', label: localize('prArtifact.mergeUnchanged', "When Not Changed"),
				description: localize('prArtifact.mergeUnchanged.description', "Merges only if Autopilot has not changed the pull request. If a repair changes it, automatic merging turns off so you can review the changes."),
			},
			{
				value: 'always', label: localize('prArtifact.mergeOn', "On"),
				description: localize('prArtifact.mergeAlways.description', "Merges when ready, even after Autopilot has changed the pull request."),
			},
		],
	},
];

export interface GitHubPullRequestArtifactTarget {
	readonly resource: URI;
	readonly apiHost: string;
	readonly owner: string;
	readonly repo: string;
	readonly number: number;
}

export function parseGitHubPullRequestArtifact(resource: URI, apiBaseUri: string): GitHubPullRequestArtifactTarget | undefined {
	if (resource.scheme !== 'https' && resource.scheme !== 'http') {
		return undefined;
	}
	const match = /^\/(?<owner>[^/]+)\/(?<repo>[^/]+)\/pull\/(?<number>\d+)(?:\/(?:files|checks|commits))?\/?$/.exec(resource.path);
	const number = Number(match?.groups?.number);
	if (!match?.groups || !Number.isSafeInteger(number) || number < 1) {
		return undefined;
	}
	const endpoints = deriveGitHubEndpoints(`${resource.scheme}://${resource.authority}`);
	if (endpoints.apiBaseUri.toLowerCase() !== apiBaseUri.replace(/\/$/, '').toLowerCase()) {
		return undefined;
	}
	const { owner, repo } = match.groups;
	return {
		resource: resource.with({ scheme: endpoints.enterpriseHost ? resource.scheme : 'https', authority: endpoints.enterpriseHost ?? 'github.com', path: `/${owner}/${repo}/pull/${number}`, query: '', fragment: '' }),
		apiHost: URI.parse(apiBaseUri).authority.toLowerCase(), owner, repo, number,
	};
}

export function isCurrentPullRequestFragment<T>(fragment: FragmentState<T>, headSha?: string): fragment is FragmentState<T> & { readonly value: T } {
	return fragment.status === 'ready' && fragment.complete && fragment.value !== undefined
		&& (headSha === undefined || fragment.headSha === headSha);
}

export function getPullRequestArtifactThreads(snapshot: PullRequestSnapshot): readonly PullRequestReviewThread[] {
	return snapshot.reviewThreads.value?.filter(thread => !thread.isResolved && thread.comments.some(comment => isPullRequestFeedbackAuthor(comment.author))) ?? [];
}

/**
 * The reviews in effect from collaborators: approvals count only for the pull request's latest commit, while change
 * requests stay in effect until their reviewer approves or they are dismissed, like on GitHub.
 */
export function getPullRequestArtifactReviews(snapshot: PullRequestSnapshot): { readonly approved: readonly PullRequestReview[]; readonly changesRequested: readonly PullRequestReview[] } {
	const headSha = snapshot.core.value?.headSha;
	const reviews = getLatestPullRequestReviews(snapshot.submittedReviews.value).filter(review => isPullRequestFeedbackAuthor(review.author));
	return {
		approved: reviews.filter(review => review.state.toUpperCase() === 'APPROVED' && !!headSha && review.commitId === headSha),
		changesRequested: reviews.filter(review => review.state.toUpperCase() === 'CHANGES_REQUESTED'),
	};
}

export function getPullRequestArtifactChecks(snapshot: PullRequestSnapshot): readonly PullRequestCheck[] {
	const checks = snapshot.checks.value;
	return checks ? [
		...checks.checks,
		...checks.expectedSuites.filter(suite => !suite.checkRunsReported).map(toUnreportedCheckSuiteCheck),
		...getPullRequestArtifactMissingRequiredChecks(snapshot).map(toMissingRequiredCheck),
	] : [];
}

/** The required checks that have not reported on the pull request's head at all, which GitHub waits for before it permits merging. */
export function getPullRequestArtifactMissingRequiredChecks(snapshot: PullRequestSnapshot): readonly string[] {
	return snapshot.checks.value ? classifyRequiredPullRequestChecks(snapshot.checks.value).missing : [];
}

export function getPullRequestArtifactCheckState(check: PullRequestCheck): PullRequestCheckState {
	return getPullRequestCheckState(check);
}

/**
 * The failing checks Fix CI repairs: failed required checks, and the failed
 * checks a required check that has not finished waits for. When the base
 * branch requires no checks, every check counts.
 */
export function getPullRequestArtifactFailedChecks(snapshot: PullRequestSnapshot): readonly PullRequestCheck[] {
	return snapshot.checks.value ? classifyRequiredPullRequestChecks(snapshot.checks.value).failed : [];
}

export function isPullRequestArtifactCheckExcluded(name: string, patterns: readonly string[]): boolean {
	return patterns.some(pattern => new RegExp(`^${convertSimple2RegExpPattern(pattern)}$`).test(name));
}

/**
 * Whether the checks that count pass (see `classifyRequiredPullRequestChecks`),
 * leaving out those matching `ignoredChecks`. When every check counts, a check
 * suite that has not reported yet may still add checks, so the suites must
 * have been read.
 */
export function arePullRequestArtifactChecksReady(snapshot: PullRequestSnapshot, ignoredChecks: readonly string[] = []): boolean {
	const headSha = snapshot.core.value?.headSha;
	if (!headSha || !isCurrentPullRequestFragment(snapshot.checks, headSha) || snapshot.checks.value.headSha !== headSha) {
		return false;
	}
	const checks = classifyRequiredPullRequestChecks(snapshot.checks.value, name => isPullRequestArtifactCheckExcluded(name, ignoredChecks));
	return (!checks.everyCheck || snapshot.checks.value.expectedSuitesComplete) && checks.failed.length === 0 && !checks.pending;
}

export function isPullRequestArtifactReadyForReview(snapshot: PullRequestSnapshot, ignoredChecks: readonly string[]): boolean {
	return isCurrentPullRequestFragment(snapshot.core) && snapshot.core.value.state === 'open' && snapshot.core.value.draft
		&& isCurrentPullRequestFragment(snapshot.reviewThreads)
		&& getPullRequestArtifactThreads(snapshot).length === 0
		&& arePullRequestArtifactChecksReady(snapshot, ignoredChecks);
}

export function isPullRequestArtifactMergeable(snapshot: PullRequestSnapshot, automatic: boolean): boolean {
	return getPullRequestArtifactMergeBlocker(snapshot, automatic) === undefined;
}

/**
 * Why the pull request cannot be merged or added to its merge queue now, as a short English diagnostic for logs, or
 * `undefined` when it can. {@link isPullRequestArtifactMergeable} is exactly the absence of a blocker.
 */
export function getPullRequestArtifactMergeBlocker(snapshot: PullRequestSnapshot, automatic: boolean): string | undefined {
	if (!isCurrentPullRequestFragment(snapshot.core)) {
		return `pull request state is not current (${snapshot.core.status})`;
	}
	if (snapshot.core.value.state !== 'open') {
		return `pull request is ${snapshot.core.value.state}`;
	}
	if (snapshot.core.value.draft) {
		return 'pull request is a draft';
	}
	// GitHub does not compute mergeability while a pull request is queued, so its entry is checked before currency.
	const presented = snapshot.mergeability.value;
	if (presented?.mergeQueueEntryId && presented.headSha === snapshot.core.value.headSha) {
		return `already in the merge queue (${presented.mergeQueueEntryState ?? 'unknown state'})`;
	}
	if (!isCurrentPullRequestFragment(snapshot.mergeability, snapshot.core.value.headSha)) {
		return `mergeability is not current for the head (${snapshot.mergeability.status}${snapshot.mergeability.complete ? '' : ', incomplete'}${snapshot.mergeability.headSha && snapshot.mergeability.headSha !== snapshot.core.value.headSha ? `, read for ${snapshot.mergeability.headSha}` : ''})`;
	}
	const mergeability = snapshot.mergeability.value;
	if (mergeability.mergeQueueEntryId) {
		return `already in the merge queue (${mergeability.mergeQueueEntryState ?? 'unknown state'})`;
	}
	if (mergeability.autoMergeEnabled) {
		return 'GitHub auto-merge is enabled';
	}
	if (!mergeability.viewerCanMerge) {
		return 'the account cannot merge';
	}
	if (mergeability.mergeable !== 'MERGEABLE') {
		return `mergeable is ${mergeability.mergeable}`;
	}
	if (!mergeability.queueRequirementKnown) {
		return 'whether the merge queue is required is unknown';
	}
	if (mergeability.reviewDecision === 'CHANGES_REQUESTED') {
		return 'changes are requested';
	}
	const mergeState = getPullRequestArtifactMergeStateBlocker(snapshot, mergeability);
	if (mergeState) {
		return mergeState;
	}
	if (!automatic) {
		return undefined;
	}
	if (!isCurrentPullRequestFragment(snapshot.reviewThreads)) {
		return `review threads are not current (${snapshot.reviewThreads.status})`;
	}
	const threads = getPullRequestArtifactThreads(snapshot).length;
	if (threads) {
		return `unresolved review feedback threads: ${threads}`;
	}
	return arePullRequestArtifactChecksReady(snapshot) ? undefined : 'required checks are not ready';
}

/**
 * Why GitHub's merge state does not permit merging the pull request, or adding it to the merge queue its base branch
 * requires. Such a branch blocks direct merges, so GitHub reports a pull request that is ready for the queue as
 * `BLOCKED`, the same as one that still lacks a required review, check or conversation resolution. Those are then
 * confirmed directly: the checks only once the base branch's required checks are known, since a required check that
 * never reported is otherwise missed, and every conversation must be resolved, whoever started it, since the branch's
 * protection may require that without the host being able to read it.
 */
function getPullRequestArtifactMergeStateBlocker(snapshot: PullRequestSnapshot, mergeability: PullRequestMergeability): string | undefined {
	switch (mergeability.mergeStateStatus) {
		case 'CLEAN':
		case 'HAS_HOOKS':
		case 'UNSTABLE':
			return undefined;
		case 'BLOCKED':
			return !mergeability.mergeQueueRequired ? 'merge state is BLOCKED and no merge queue is required'
				: mergeability.reviewDecision === 'REVIEW_REQUIRED' ? 'merge state is BLOCKED: a review is required'
					: !arePullRequestArtifactChecksReady(snapshot) ? 'merge state is BLOCKED: required checks are not ready'
						: snapshot.checks.value?.requiredContexts === undefined ? 'merge state is BLOCKED: the required checks are unknown'
							: !isCurrentPullRequestFragment(snapshot.reviewThreads) ? `merge state is BLOCKED: review threads are not current (${snapshot.reviewThreads.status})`
								: !snapshot.reviewThreads.value.every(thread => thread.isResolved) ? 'merge state is BLOCKED: conversations are unresolved'
									: undefined;
		default:
			return `merge state is ${mergeability.mergeStateStatus ?? 'unknown'}`;
	}
}

export interface GitHubPullRequestArtifactWorkspaceSettings {
	readonly chat: string;
	readonly workingDirectory: string;
	readonly ignoredChecks: readonly string[];
}

export function gitHubPullRequestArtifactWorkspaceSettingsKey(artifactId: string): string {
	return `githubPullRequestArtifactSettings.${encodeURIComponent(artifactId)}`;
}

export function isArtifactDataObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readGitHubPullRequestArtifactWorkspaceSettings(value: unknown): GitHubPullRequestArtifactWorkspaceSettings | undefined {
	if (!isArtifactDataObject(value)
		|| typeof value.chat !== 'string' || typeof value.workingDirectory !== 'string' || !isArrayOf(value.ignoredChecks, isString)) {
		return undefined;
	}
	return { chat: value.chat, workingDirectory: value.workingDirectory, ignoredChecks: value.ignoredChecks };
}
