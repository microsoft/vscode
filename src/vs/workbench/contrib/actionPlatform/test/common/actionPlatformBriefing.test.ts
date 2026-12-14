/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildBriefing, contextUpdateRequest, estimateTokens, isSecretLine, parseContextUpdates } from '../../common/actionPlatformBriefing.js';

const FAKE_KEY = ['ghp', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');

suite('ActionPlatform briefing', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('notes are ranked against the task when they do not all fit, and memory gets its own section', () => {
		const task = { title: 'Add a health endpoint', description: 'Return 200 on the health endpoint.' };
		const app = { name: 'api', defaultBranch: 'develop', path: '.' };
		const health = 'The health endpoint lives in src/health.ts.';
		const notes = [
			{ id: 'a-db', title: 'Database', body: 'Postgres migrations run with knex. '.repeat(60) },
			{ id: 'b-health', title: 'Health', body: health },
			{ id: 'c-off', title: 'Off', body: 'health', selected: false },
		];
		const base = buildBriefing(task, app, [], ['Rule one.'], 100000).tokens;
		const budget = base + estimateTokens(`## Health\n\n${health}`) + 20;
		const ranked = buildBriefing(task, app, notes, ['Rule one.'], budget);
		const withMemory = buildBriefing(task, app, [], ['Rule one.'], 12000, { memory: '- api: tests failed (tests)' });

		assert.deepStrictEqual({
			included: ranked.notes.map(note => [note.id, note.included]),
			overBudget: ranked.overBudget,
			memory: withMemory.markdown.includes('- Rule one.\n\n# Task memory\n\n- api: tests failed (tests)\n\n# Output contract'),
		}, {
			included: [['a-db', false], ['b-health', true], ['c-off', false]],
			overBudget: false,
			memory: true,
		});
	});

	test('full briefing snapshot', () => {
		const briefing = buildBriefing(
			{ title: 'Add a health endpoint', description: 'Return 200 on /health.', issue: { number: 12, url: 'https://git.example/api/issues/12' } },
			{ name: 'api', defaultBranch: 'develop', path: '.', branch: 'feature/12-add-a-health-endpoint', testCommand: ['pnpm', 'test'] },
			[{ id: 'n1', title: 'Conventions', body: 'Use zod.' }, { id: 'n2', title: 'Skip', body: 'x', selected: false }],
			['Rule one.'],
			12000
		);

		assert.strictEqual(briefing.markdown, [
			'# Task',
			'',
			'**Add a health endpoint**',
			'',
			'Return 200 on /health.',
			'',
			'Issue: #12 https://git.example/api/issues/12',
			'',
			'# App',
			'',
			'- Name: api',
			'- Default branch: develop',
			'- Path: .',
			'- Branch: feature/12-add-a-health-endpoint',
			'- Tests: `pnpm test`',
			'',
			'# Rules',
			'',
			'- Rule one.',
			'',
			'# Context notes',
			'',
			'## Conventions',
			'',
			'Use zod.',
			'',
			'# Output contract',
			'',
			'Work until the change is complete and the tests pass, then commit. When you finish, propose updates to the app Context notes that would help the next agent, in one fenced block:',
			'',
			'```context-updates',
			'[{"kind": "add", "title": "...", "body": "...", "tags": ["..."]}, {"kind": "edit", "entryId": "...", "title": "...", "body": "...", "tags": []}]',
			'```',
			'',
			'Use an empty list when there is nothing worth keeping. Nothing is saved until the developer approves it.',
			'',
		].join('\n'));
		assert.deepStrictEqual(briefing.notes.map(note => [note.id, note.included]), [['n1', true], ['n2', false]]);
	});

	test('budget warning and secret dropping', () => {
		const briefing = buildBriefing(
			{ title: 'T', description: `Use the key\nGITHUB_TOKEN=${FAKE_KEY}\nand ${FAKE_KEY} inline\nthen go` },
			{ name: 'api', defaultBranch: 'develop', path: '.' },
			[{ id: 'n', title: 'Env', body: 'DATABASE_URL=postgres://user:hunter22@db/x\nAWS_SECRET_ACCESS_KEY: abcDEF123456\nharmless' }],
			undefined,
			50
		);

		assert.deepStrictEqual([briefing.droppedLines, briefing.markdown.includes(FAKE_KEY), briefing.markdown.includes('hunter22'), briefing.markdown.includes('harmless'), briefing.notes[0].included, briefing.overBudget], [4, false, false, false, false, true]);
		assert.deepStrictEqual([isSecretLine('const port = 8080;'), isSecretLine('token: string')], [false, false]);
	});

	test('parseContextUpdates', () => {
		const valid = 'Done.\n```context-updates\n[{"kind":"add","title":"Health","body":"Lives in src/health.ts","tags":["api"]},{"kind":"edit","entryId":"e1","title":"Old","body":"New","tags":[]},{"kind":"add","title":"","body":"x"}]\n```';
		const trailingComma = '```context-updates\n[{"kind":"edit","title":"No id","body":"b",},]\n```';

		assert.deepStrictEqual({
			valid: parseContextUpdates(valid),
			trailing: parseContextUpdates(trailingComma),
			malformed: parseContextUpdates('```context-updates\n[{oops\n```'),
			missing: parseContextUpdates('no block here'),
		}, {
			valid: [
				{ kind: 'add', title: 'Health', body: 'Lives in src/health.ts', tags: ['api'] },
				{ kind: 'edit', entryId: 'e1', title: 'Old', body: 'New', tags: [] },
			],
			trailing: [{ kind: 'add', title: 'No id', body: 'b', tags: [] }],
			malformed: [],
			missing: [],
		});
		assert.deepStrictEqual([
			contextUpdateRequest({ kind: 'add', title: 'a', body: 'b', tags: [] }, 'p', 'a1'),
			contextUpdateRequest({ kind: 'edit', entryId: 'e/1', title: 'a', body: 'b', tags: ['t'] }, 'p', 'a1'),
		], [
			{ method: 'POST', path: '/api/v1/projects/p/apps/a1/context', body: { title: 'a', body: 'b', tags: [] } },
			{ method: 'PATCH', path: '/api/v1/projects/p/apps/a1/context/e%2F1', body: { title: 'a', body: 'b', tags: ['t'] } },
		]);
	});
});
