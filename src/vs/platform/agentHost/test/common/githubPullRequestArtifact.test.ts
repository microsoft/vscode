/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { PullRequestCheck, PullRequestMergeability, PullRequestReviewThread } from '../../../github/common/githubPullRequestService.js';
import { arePullRequestArtifactChecksReady, getPullRequestArtifactChecks, getPullRequestArtifactCheckState, getPullRequestArtifactFailedChecks, getPullRequestArtifactMergeBlocker, getPullRequestArtifactMissingRequiredChecks, getPullRequestArtifactThreads, gitHubPullRequestArtifactOptions, isPullRequestArtifactCheckExcluded, isPullRequestArtifactMergeable, isPullRequestArtifactReadyForReview, parseGitHubPullRequestArtifact, readGitHubPullRequestArtifactWorkspaceSettings } from '../../common/githubPullRequestArtifact.js';
import { createPullRequestArtifactSnapshot } from './githubPullRequestArtifactTestUtils.js';

suite('GitHub pull request artifact rules', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('merge policy labels keep readiness explicit and distinct from native auto-merge without changing stored consent values', () => {
		const option = gitHubPullRequestArtifactOptions.find(option => option.id === 'merge');
		assert.deepStrictEqual(option?.kind === 'enum' ? {
			label: option.label, defaultValue: option.defaultValue, disabledValue: option.disabledValue, choices: option.choices.map(({ value, label }) => ({ value, label })), actionIds: option.actionIds,
			separateFromNativeAutoMerge: option.description?.includes('separate from GitHub\'s native auto-merge'),
		} : undefined, {
			label: 'Merge Automatically When Ready', defaultValue: 'never', disabledValue: 'never', separateFromNativeAutoMerge: true,
			choices: [{ value: 'never', label: 'Off' }, { value: 'ifUnchanged', label: 'When Not Changed' }, { value: 'always', label: 'On' }],
			actionIds: ['merge'],
		});
	});

	test('matches only configured GitHub hosts and canonicalizes PR subpages', () => {
		assert.deepStrictEqual([
			parseGitHubPullRequestArtifact(URI.parse('https://www.github.com/Octo/Repo/pull/42/files?view=split#file'), 'https://api.github.com')?.resource.toString(),
			parseGitHubPullRequestArtifact(URI.parse('https://tenant.ghe.com/Octo/Repo/pull/42'), 'https://api.tenant.ghe.com')?.apiHost,
			parseGitHubPullRequestArtifact(URI.parse('https://github.example/Octo/Repo/pull/42'), 'https://github.example/api/v3')?.apiHost,
			parseGitHubPullRequestArtifact(URI.parse('https://elsewhere.example/Octo/Repo/pull/42'), 'https://api.github.com'),
			parseGitHubPullRequestArtifact(URI.parse('https://github.com/Octo/Repo/pull/0'), 'https://api.github.com'),
			parseGitHubPullRequestArtifact(URI.parse('https://github.com/Octo/Repo/issues/42'), 'https://api.github.com'),
			parseGitHubPullRequestArtifact(URI.parse('command:Octo/Repo/pull/42'), 'https://api.github.com'),
		], ['https://github.com/Octo/Repo/pull/42', 'api.tenant.ghe.com', 'github.example', undefined, undefined, undefined, undefined]);
	});

	test('counts unresolved threads with maintainer or Copilot feedback, not discussion or resolved history', () => {
		const threads = ['OWNER', 'MEMBER', 'COLLABORATOR', 'CONTRIBUTOR', 'NONE'].map(association => ({
			id: association, isResolved: false, comments: [{ id: association, author: { login: 'reviewer', association }, body: 'Feedback' }],
		}));
		const snapshot = createPullRequestArtifactSnapshot({
			reviewThreads: {
				status: 'ready', complete: true, value: [
					...threads,
					{ id: 'resolved', isResolved: true, comments: threads[0].comments },
					{ id: 'copilot', isResolved: false, comments: [{ id: 'bot', author: { login: 'copilot-pull-request-reviewer[bot]' } }] },
					{ id: 'copilot-id', isResolved: false, comments: [{ id: 'bot-id', author: { login: 'renamed', id: '175728472' } }] },
					{ id: 'unknown', isResolved: false, comments: [{ id: 'unknown' }] },
				]
			},
		});
		assert.deepStrictEqual(getPullRequestArtifactThreads(snapshot).map(thread => thread.id), ['OWNER', 'MEMBER', 'COLLABORATOR', 'copilot', 'copilot-id']);
	});

	test('classifies optional checks, legacy statuses, skipped checks, and unknown conclusions', () => {
		assert.deepStrictEqual([
			getPullRequestArtifactCheckState({ id: '1', name: 'Optional', type: 'checkRun', required: false, status: 'COMPLETED', conclusion: 'FAILURE' }),
			getPullRequestArtifactCheckState({ id: '2', name: 'Skipped', type: 'checkRun', status: 'COMPLETED', conclusion: 'SKIPPED' }),
			getPullRequestArtifactCheckState({ id: '3', name: 'Neutral', type: 'checkRun', status: 'COMPLETED', conclusion: 'NEUTRAL' }),
			getPullRequestArtifactCheckState({ id: '4', name: 'Unknown', type: 'checkRun', status: 'COMPLETED' }),
			getPullRequestArtifactCheckState({ id: '5', name: 'Queued', type: 'checkRun', status: 'QUEUED' }),
			getPullRequestArtifactCheckState({ id: '6', name: 'Status', type: 'statusContext', status: 'ERROR' }),
		], ['failed', 'passed', 'passed', 'pending', 'pending', 'failed']);
	});

	test('check-name patterns are case-sensitive, anchored, and treat regex characters literally', () => {
		assert.deepStrictEqual([
			isPullRequestArtifactCheckExcluded('Optional / macOS', ['Optional *']),
			isPullRequestArtifactCheckExcluded('optional / macOS', ['Optional *']),
			isPullRequestArtifactCheckExcluded('Build (Linux)', ['Build (Linux)']),
			isPullRequestArtifactCheckExcluded('Build Linux', ['Build (Linux)']),
			isPullRequestArtifactCheckExcluded('My Build', ['Build']),
			isPullRequestArtifactCheckExcluded('Build', []),
		], [true, false, true, false, false, false]);
	});

	test('exclusions relax only marking ready, not merging or the visible check set', () => {
		const base = createPullRequestArtifactSnapshot();
		const checks = {
			...base.checks, value: {
				...base.checks.value!, checks: [
					...base.checks.value!.checks,
					{ id: 'required', name: 'Required / Linux', type: 'checkRun' as const, required: true, status: 'COMPLETED', conclusion: 'FAILURE' },
				]
			}
		};
		const draft = createPullRequestArtifactSnapshot({ core: { ...base.core, value: { ...base.core.value!, draft: true } }, checks });
		const open = createPullRequestArtifactSnapshot({ checks });
		assert.deepStrictEqual({
			readyWithoutExclusions: isPullRequestArtifactReadyForReview(draft, []),
			readyWithExclusions: isPullRequestArtifactReadyForReview(draft, ['Required *']),
			autoMerge: isPullRequestArtifactMergeable(open, true),
			manualMerge: isPullRequestArtifactMergeable(open, false),
			checks: getPullRequestArtifactChecks(draft).map(check => check.name),
		}, { readyWithoutExclusions: false, readyWithExclusions: true, autoMerge: false, manualMerge: true, checks: ['Build', 'Required / Linux'] });
	});

	test('optional checks stay visible but block neither readiness, merging, nor need a repair', () => {
		const base = createPullRequestArtifactSnapshot();
		const checks = {
			...base.checks, value: {
				...base.checks.value!, checks: [
					...base.checks.value!.checks,
					{ id: 'optional', name: 'Optional / Linux', type: 'checkRun' as const, required: false, status: 'COMPLETED', conclusion: 'FAILURE' },
					{ id: 'running', name: 'Optional / macOS', type: 'checkRun' as const, required: false, status: 'IN_PROGRESS' },
				]
			}
		};
		const draft = createPullRequestArtifactSnapshot({ core: { ...base.core, value: { ...base.core.value!, draft: true } }, checks });
		const open = createPullRequestArtifactSnapshot({ checks });
		assert.deepStrictEqual({
			ready: isPullRequestArtifactReadyForReview(draft, []),
			autoMerge: isPullRequestArtifactMergeable(open, true),
			failed: getPullRequestArtifactFailedChecks(open).map(check => check.name),
			checks: getPullRequestArtifactChecks(draft).map(check => check.name),
		}, { ready: true, autoMerge: true, failed: [], checks: ['Build', 'Optional / Linux', 'Optional / macOS'] });
	});

	test('incomplete, stale, or previous-head data cannot authorize readiness', () => {
		const base = createPullRequestArtifactSnapshot();
		// When nothing is required every check counts, so a check suite that has not reported may still add one.
		const unprotected = { ...base.checks.value!, requiredContexts: [], checks: base.checks.value!.checks.map(check => ({ ...check, required: false })) };
		const variants = [
			{ ...base.checks, complete: false },
			{ ...base.checks, status: 'stale' as const },
			{ ...base.checks, headSha: 'previous' },
			{ ...base.checks, value: { ...base.checks.value!, headSha: 'previous' } },
			{ ...base.checks, value: { ...unprotected, expectedSuitesComplete: false } },
			{ ...base.checks, value: { ...unprotected, expectedSuites: [{ id: 'suite', name: 'Not reported', status: 'QUEUED', checkRunsReported: false }] } },
		];
		assert.deepStrictEqual(variants.map(checks => arePullRequestArtifactChecksReady({ ...base, checks })), variants.map(() => false));
	});

	test('surfaces failed suites even when no check runs were reported', () => {
		const base = createPullRequestArtifactSnapshot();
		const snapshot = {
			...base, checks: {
				...base.checks, value: {
					...base.checks.value!, expectedSuites: [
						{ id: 'suite', name: 'Invalid workflow', status: 'COMPLETED', conclusion: 'FAILURE', checkRunsReported: false },
					]
				}
			}
		};
		assert.deepStrictEqual(getPullRequestArtifactChecks(snapshot).map(check => [check.id, getPullRequestArtifactCheckState(check)]), [['build', 'passed'], ['suite:suite', 'failed']]);
	});

	test('lists required checks that never reported as pending, so the pull request does not look ready while GitHub blocks merging', () => {
		const base = createPullRequestArtifactSnapshot();
		const snapshot = {
			...base,
			checks: { ...base.checks, value: { ...base.checks.value!, requiredContexts: ['Build', 'PR Gate'] } },
			mergeability: { ...base.mergeability, value: { ...base.mergeability.value!, mergeStateStatus: 'BLOCKED' } },
		};
		assert.deepStrictEqual({
			checks: getPullRequestArtifactChecks(snapshot).map(check => [check.name, getPullRequestArtifactCheckState(check)]),
			missing: getPullRequestArtifactMissingRequiredChecks(snapshot),
			autoMerge: isPullRequestArtifactMergeable(snapshot, true),
		}, { checks: [['Build', 'passed'], ['PR Gate', 'pending']], missing: ['PR Gate'], autoMerge: false });
	});

	test('merge gates respect draft state, feedback, permission, conflicts, and existing queues', () => {
		const base = createPullRequestArtifactSnapshot();
		const variants = [
			{ ...base, core: { ...base.core, value: { ...base.core.value!, draft: true } } },
			{ ...base, core: { ...base.core, value: { ...base.core.value!, state: 'closed' as const } } },
			{ ...base, reviewThreads: { status: 'loading' as const, complete: false } },
			...[
				{ viewerCanMerge: false }, { mergeable: 'CONFLICTING' as const }, { mergeStateStatus: 'BEHIND' },
				{ queueRequirementKnown: false }, { autoMergeEnabled: true }, { mergeQueueEntryId: 'queue' }, { reviewDecision: 'CHANGES_REQUESTED' },
			].map(overrides => ({ ...base, mergeability: { ...base.mergeability, value: { ...base.mergeability.value!, ...overrides } } })),
		];
		assert.deepStrictEqual([isPullRequestArtifactMergeable(base, true), ...variants.map(snapshot => isPullRequestArtifactMergeable(snapshot, true))], [true, ...variants.map(() => false)]);
	});

	test('names what blocks merging, including a queued pull request whose mergeability GitHub does not compute', () => {
		const base = createPullRequestArtifactSnapshot();
		const mergeability = (overrides: Partial<PullRequestMergeability>, complete = true) => ({ ...base, mergeability: { ...base.mergeability, complete, value: { ...base.mergeability.value!, ...overrides } } });
		const feedback: PullRequestReviewThread = { id: 'thread', isResolved: false, comments: [{ id: 'comment', author: { login: 'reviewer', association: 'MEMBER' }, body: 'Fix this' }] };
		assert.deepStrictEqual({
			ready: getPullRequestArtifactMergeBlocker(base, true),
			queued: getPullRequestArtifactMergeBlocker(mergeability({ mergeable: 'UNKNOWN', mergeQueueEntryId: 'MQE1', mergeQueueEntryState: 'AWAITING_CHECKS' }, false), true),
			behind: getPullRequestArtifactMergeBlocker(mergeability({ mergeStateStatus: 'BEHIND' }), true),
			reviewRequired: getPullRequestArtifactMergeBlocker(mergeability({ mergeStateStatus: 'BLOCKED', mergeQueueRequired: true, reviewDecision: 'REVIEW_REQUIRED' }), true),
			feedbackManual: getPullRequestArtifactMergeBlocker({ ...base, reviewThreads: { ...base.reviewThreads, value: [feedback] } }, false),
			feedbackAutomatic: getPullRequestArtifactMergeBlocker({ ...base, reviewThreads: { ...base.reviewThreads, value: [feedback] } }, true),
		}, {
			ready: undefined,
			queued: 'already in the merge queue (AWAITING_CHECKS)',
			behind: 'merge state is BEHIND',
			reviewRequired: 'merge state is BLOCKED: a review is required',
			feedbackManual: undefined,
			feedbackAutomatic: 'unresolved review feedback threads: 1',
		});
	});

	test('a pull request blocked only by its required merge queue can be added to it, but not one that lacks a required review, check or conversation resolution', () => {
		const base = createPullRequestArtifactSnapshot();
		const conversation = (association: string, isResolved: boolean): PullRequestReviewThread => ({
			id: `${association}-${isResolved}`, isResolved, comments: [{ id: association, author: { login: 'someone', association }, body: 'Question' }],
		});
		// A base branch that requires a merge queue blocks direct merges, so GitHub reports even a ready pull request as blocked.
		const blocked = (overrides: Partial<PullRequestMergeability>, { checks = [], requiredContexts = ['Build'], threads = [] }: { checks?: PullRequestCheck[]; requiredContexts?: readonly string[] | null; threads?: PullRequestReviewThread[] } = {}) => ({
			...base,
			checks: { ...base.checks, value: { ...base.checks.value!, ...requiredContexts ? { requiredContexts } : {}, checks: [...base.checks.value!.checks, ...checks] } },
			reviewThreads: { ...base.reviewThreads, value: threads },
			mergeability: { ...base.mergeability, value: { ...base.mergeability.value!, mergeStateStatus: 'BLOCKED', reviewDecision: 'APPROVED', mergeQueueRequired: true, ...overrides } },
		});
		const variants = {
			ready: blocked({}),
			reviewsNotRequired: blocked({ reviewDecision: undefined }),
			resolvedConversation: blocked({}, { threads: [conversation('MEMBER', true)] }),
			reviewRequired: blocked({ reviewDecision: 'REVIEW_REQUIRED' }),
			requiredCheckFailed: blocked({}, { checks: [{ id: 'gate', name: 'PR Gate', type: 'checkRun', required: true, status: 'COMPLETED', conclusion: 'FAILURE' }] }),
			requiredCheckRunning: blocked({}, { checks: [{ id: 'gate', name: 'PR Gate', type: 'checkRun', required: true, status: 'IN_PROGRESS' }] }),
			// When the branch rules could not be read, a required check that never reported would go unnoticed.
			requiredChecksUnknown: blocked({}, { requiredContexts: null }),
			// The branch may require resolving every conversation, including one that is not review feedback.
			unresolvedContributorConversation: blocked({}, { threads: [conversation('CONTRIBUTOR', false)] }),
			noMergeQueue: blocked({ mergeQueueRequired: false }),
		};
		assert.deepStrictEqual(Object.fromEntries(Object.entries(variants).map(([name, snapshot]) => [name, [isPullRequestArtifactMergeable(snapshot, true), isPullRequestArtifactMergeable(snapshot, false)]])), {
			ready: [true, true], reviewsNotRequired: [true, true], resolvedConversation: [true, true], reviewRequired: [false, false],
			requiredCheckFailed: [false, false], requiredCheckRunning: [false, false], requiredChecksUnknown: [false, false],
			unresolvedContributorConversation: [false, false], noMergeQueue: [false, false],
		});
	});

	test('validates serialized workspace exclusions without accepting malformed values', () => {
		const valid = { chat: 'chat', workingDirectory: 'file:///workspace', ignoredChecks: ['Optional *'] };
		assert.deepStrictEqual([
			readGitHubPullRequestArtifactWorkspaceSettings(valid),
			readGitHubPullRequestArtifactWorkspaceSettings({ ...valid, ignoredChecks: [42] }),
			readGitHubPullRequestArtifactWorkspaceSettings({ ...valid, chat: undefined }),
			readGitHubPullRequestArtifactWorkspaceSettings(null),
		], [valid, undefined, undefined, undefined]);
	});
});
