/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	paginate,
	buildBriefing,
	estimateTokens,
	eventTone,
	formatDuration,
	latestReleaseTag,
	lineCount,
	matchesNote,
	mergeLogChunk,
	nextTabIndex,
	parseTags,
	readinessChecks,
	releaseTimeline,
	RunAction,
	runActionBlock,
	scopeAccess,
	statusTone,
} from '../../common/actionPlatformApp.js';

suite('ActionPlatform app page', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('maps statuses to tones', () => {
		assert.deepStrictEqual(
			['success', 'FAILED', 'running', 'aborted', 'healthy', 'rolled_back', 'whatever', undefined].map(statusTone),
			['ok', 'bad', 'info', 'muted', 'ok', 'warn', 'muted', 'muted']
		);
		assert.deepStrictEqual(['deploy.failed', 'rollback.started', 'health.passed', 'requested'].map(eventTone), ['bad', 'warn', 'ok', 'info']);
	});

	test('formats durations', () => {
		assert.deepStrictEqual([undefined, null, 0, 6_000, 192_000, 3_725_000].map(formatDuration), ['—', '—', '0m 00s', '0m 06s', '3m 12s', '1h 02m']);
	});

	test('merges log chunks', () => {
		const first = mergeLogChunk(undefined, { text: 'a\nb\n', start: 0, next_start: 4, more: true });
		const overlap = mergeLogChunk(first, { text: 'b\nc\n', start: 2, next_start: 6, more: true });
		const append = mergeLogChunk(overlap, { text: 'd\n', start: 6, next_start: 8, more: false });

		assert.deepStrictEqual({ append, lines: lineCount(append.text) }, { append: { text: 'a\nb\nc\nd\n', next: 8, more: false, truncated: false }, lines: 4 });
	});

	test('blocks run actions by scope and status', () => {
		assert.deepStrictEqual([
			runActionBlock(RunAction.Rerun, 'failed', false),
			runActionBlock(RunAction.Rerun, 'running', true),
			runActionBlock(RunAction.Retry, 'success', true),
			runActionBlock(RunAction.Retry, 'failed', true),
			runActionBlock(RunAction.Cancel, 'success', true),
			runActionBlock(RunAction.Cancel, 'running', true),
		], ['scope', 'running', 'notFailed', 'none', 'notRunning', 'none']);
	});

	test('moves between tabs with the keyboard', () => {
		assert.deepStrictEqual(
			['ArrowRight', 'ArrowLeft', 'Home', 'End', 'ArrowDown', 'Enter'].map(key => nextTabIndex(3, key, 4)),
			[0, 2, 0, 3, 0, undefined]
		);
	});

	test('reads token scopes', () => {
		assert.deepStrictEqual([
			scopeAccess(undefined),
			scopeAccess({ scope: ['read'] }),
			scopeAccess({ scope: ['read', 'write'] }),
			scopeAccess({ scope: ['admin'] }),
		], [
			{ known: false, read: true, write: true, release: true, admin: true },
			{ known: true, read: true, write: false, release: false, admin: false },
			{ known: true, read: true, write: true, release: false, admin: false },
			{ known: true, read: true, write: true, release: true, admin: true },
		]);
	});

	test('builds the agent briefing and searches notes', () => {
		const notes = [
			{ title: 'Rate limit', body: 'Token bucket.\n', tags: ['design'], updated_at: '2026-12-01' },
			{ title: 'Setup', body: 'pnpm dev', tags: [] },
		];
		const briefing = buildBriefing('Acme / core / api', notes);

		assert.deepStrictEqual({
			briefing,
			tokens: estimateTokens(briefing),
			found: notes.filter(note => matchesNote(note, 'DESIGN')).map(note => note.title),
			tags: parseTags(' Design, ops,,design '),
		}, {
			briefing: '# Context briefing: Acme / core / api\n\nNotes: 2\n\n## Rate limit\nTags: design\nUpdated: 2026-12-01\n\nToken bucket.\n\n## Setup\n\npnpm dev\n',
			tokens: Math.ceil(briefing.length / 4),
			found: ['Rate limit'],
			tags: ['design', 'ops'],
		});
	});

	test('summarizes releases, readiness and timeline', () => {
		const release = (tag: string, published: string | null, flags: { prerelease?: boolean; draft?: boolean } = {}) => ({ tag, published_at: published, prerelease: !!flags.prerelease, draft: !!flags.draft });
		const timeline = releaseTimeline({
			release: { tag: 'v1.0.0', published_at: '2026-01-02T00:00:00Z' },
			pull_requests: [{ number: 7, title: 'Add x', merged_at: '2026-01-01T00:00:00Z', created_at: '2025-12-30T00:00:00Z' }],
			ci_runs: [{ number: 3, status: 'failed', started_at: '2026-01-01T12:00:00Z' }],
			deployments: [{ target: 'k8s', stage: 'prod', status: 'succeeded', finished_at: '2026-01-03T00:00:00Z' }],
		});

		assert.deepStrictEqual({
			latest: latestReleaseTag([release('v2.0.0-rc.1', '2026-03-01', { prerelease: true }), release('v1.1.0', '2026-02-01'), release('v1.0.0', '2026-01-01'), release('v2.0.0', null, { draft: true })]),
			readiness: readinessChecks([{ stage: 'prod', status: 'done', verdict: 'blocked', checks: [{ id: 'ci', ok: true }, { id: 'soak', ok: false, fix: 'Wait' }] }]),
			timeline: timeline.map(entry => [entry.kind, entry.subject, entry.tone]),
		}, {
			latest: 'v1.1.0',
			readiness: { checks: [{ id: 'ci', ok: true, stage: 'prod' }, { id: 'soak', ok: false, fix: 'Wait', stage: 'prod' }], passed: 1 },
			timeline: [['pullRequest', '#7 Add x', 'ok'], ['ciRun', '#3', 'bad'], ['released', 'v1.0.0', 'info'], ['deployment', 'prod · k8s', 'ok']],
		});
	});

	test('paginate clamps the page and slices', () => {
		const items = [1, 2, 3, 4, 5];

		assert.deepStrictEqual(
			[paginate(items, 0, 2), paginate(items, 2, 2), paginate(items, 9, 2), paginate([], 3, 2)],
			[
				{ items: [1, 2], page: 0, pages: 3 },
				{ items: [5], page: 2, pages: 3 },
				{ items: [5], page: 2, pages: 3 },
				{ items: [], page: 0, pages: 1 },
			]
		);
	});
});
