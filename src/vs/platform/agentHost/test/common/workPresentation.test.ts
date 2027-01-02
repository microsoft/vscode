/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { parseWorkPresentation, parseWorkPresentationDecisionsMessage, toWorkPresentationDecisionsMessage } from '../../common/workPresentation.js';

suite('Work presentation parser', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('parses a fix with defaults for omitted fields', () => {
		const result = parseWorkPresentation(JSON.stringify({
			kind: 'fix',
			title: ' Tab title no longer flickers ',
			issue: 'https://github.com/microsoft/vscode/issues/123',
			problem: 'Titles flicker.',
			summary: 'Render titles only when they change.',
			media: [
				{ type: 'video', role: 'before', path: '/tmp/before.mp4' },
				{ type: 'mermaid', source: 'graph TD; A-->B' },
			],
			actions: [{ label: 'Create PR', prompt: 'Create a pull request.', primary: true }],
			unknown: 'ignored',
		}));
		assert.deepStrictEqual(result, {
			presentation: {
				kind: 'fix',
				title: 'Tab title no longer flickers',
				issue: { label: '#123', url: 'https://github.com/microsoft/vscode/issues/123' },
				problem: 'Titles flicker.',
				solution: 'Render titles only when they change.',
				changes: [],
				media: [
					{ type: 'video', label: undefined, caption: undefined, path: '/tmp/before.mp4', source: undefined, role: 'before', checks: undefined },
					{ type: 'mermaid', label: undefined, caption: undefined, path: undefined, source: 'graph TD; A-->B', role: undefined, checks: undefined },
				],
				metrics: [],
				variants: [],
				openItems: [],
				notes: [],
				actions: [{ label: 'Create PR', prompt: 'Create a pull request.', primary: true }],
			}
		});
	});

	test('infers the variants kind', () => {
		const { presentation } = parseWorkPresentation(JSON.stringify({
			title: 'Two toolbar designs',
			solution: 'Built both.',
			variants: [{ id: 'A', title: 'Inline' }, { id: 'B', title: 'Floating' }],
		}));
		assert.strictEqual(presentation?.kind, 'variants');
	});

	test('rejects invalid presentations with a reason', () => {
		assert.deepStrictEqual([
			'{',
			JSON.stringify({ title: 'No solution' }),
			JSON.stringify({ title: 'T', solution: 'S', media: [{ type: 'video', path: 'https://example.com/a.mp4' }] }),
			JSON.stringify({ title: 'T', solution: 'S', media: [{ type: 'image' }] }),
			JSON.stringify({ title: 'T', solution: 'S', metrics: [{ label: 'Render', after: '1 ms', tone: 'great' }] }),
			JSON.stringify({ title: 'T', solution: 'S', actions: new Array(7).fill({ label: 'L', prompt: 'P' }) }),
			JSON.stringify({ title: 'T', solution: 'S', openItems: [{ title: 'No options' }] }),
		].map(source => parseWorkPresentation(source).error?.replace(/: .*$/s, ': …')), [
			'The presentation is not valid JSON: …',
			'"solution" is required.',
			'"media[0].path" must be an absolute local path or a file URI.',
			'"media[0].path" is required for an image.',
			'"metrics[0].tone" must be one of: …',
			'"actions" has more than 6 items.',
			'"openItems[0].options" needs at least one option.',
		]);
	});

	test('sends the decisions on open items as one message that a later render reads back', () => {
		const { presentation } = parseWorkPresentation(JSON.stringify({
			title: 'T',
			solution: 'S',
			openItems: [
				{ title: 'Flicker on Linux', options: [{ label: 'Fix', prompt: 'Fix it.' }, { label: 'Fix Now', prompt: 'Fix it. Now.' }] },
				{ title: 'Old setting', options: [{ label: 'Remove', prompt: 'Remove it.' }] },
				{ title: 'Hover delay', options: [{ label: 'Match', prompt: 'Match the editor.\nUse its setting.' }] },
			],
		}));
		const message = toWorkPresentationDecisionsMessage(presentation!, [1, undefined, 0]);
		assert.deepStrictEqual({
			message,
			parsed: parseWorkPresentationDecisionsMessage(presentation!, message),
			firstOptionOnly: parseWorkPresentationDecisionsMessage(presentation!, toWorkPresentationDecisionsMessage(presentation!, [0, 0, undefined])),
			unrelated: parseWorkPresentationDecisionsMessage(presentation!, 'Fix it.'),
		}, {
			message: 'My decisions on the open items:\n1. Flicker on Linux: Fix it. Now.\n2. Old setting: No decision yet.\n3. Hover delay: Match the editor.\nUse its setting.',
			parsed: [1, undefined, 0],
			firstOptionOnly: [0, 0, undefined],
			unrelated: undefined,
		});
	});
});
