/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildInboxDecisionsRequest, parseInboxFocusAreas, readInboxDecision } from '../../common/sessionInboxDecisions.js';

suite('SessionInboxDecisions', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads priorities from headings, ignoring a file title and fenced code', () => {
		assert.deepStrictEqual({
			titled: parseInboxFocusAreas([
				'# My priorities',
				'## Keyboard navigation',
				'Ship arrow-key support in the sessions list.',
				'### Details',
				'Also Home and End.',
				'',
				'## Inbox perf',
				'```md',
				'# not a heading',
				'```',
			].join('\n')),
			flat: parseInboxFocusAreas('# One\n# Two\ntext'),
			none: parseInboxFocusAreas('Just some notes\n- a bullet'),
			commented: parseInboxFocusAreas('<!--\nGuidance\n\n## Example\n-->\n\n## Real\nDetails <!-- hidden --> kept'),
		}, {
			titled: [
				{ name: 'Keyboard navigation', description: 'Ship arrow-key support in the sessions list.\n### Details\nAlso Home and End.' },
				{ name: 'Inbox perf', description: '```md\n# not a heading\n```' },
			],
			flat: [{ name: 'One', description: '' }, { name: 'Two', description: 'text' }],
			none: [],
			commented: [{ name: 'Real', description: 'Details  kept' }],
		});
	});

	test('asks about priorities only when there are some, and raises only confident answers', () => {
		const areas = [{ name: 'Keyboard navigation', description: 'Arrow keys' }, { name: 'Inbox perf', description: '' }];
		const request = buildInboxDecisionsRequest({ title: 'Fix list', lastMessage: 'Should I also handle Home and End?' }, { needsYou: true, areas });
		const answer = (probability: number, value: string, confidence: number, tied = false) => readInboxDecision({
			model: 'm',
			answers: [
				{ kind: 'boolean', name: 'needsYou', probability },
				{ kind: 'choice', name: 'focusArea', value, tied, confidence, probabilities: [] },
			],
		}, areas);
		const questionNames = (needsYou: boolean, withAreas: readonly typeof areas[number][]) =>
			buildInboxDecisionsRequest({ title: 'Fix list', lastMessage: 'Which branch?' }, { needsYou, areas: withAreas })?.questions.map(question => question.name);
		assert.deepStrictEqual({
			questions: request?.questions.map(question => question.kind === 'choice' ? question.options.map(option => [option.value, option.description]) : question.name),
			needsYouOnly: questionNames(true, []),
			prioritiesOnly: questionNames(false, areas),
			nothing: questionNames(false, []),
			confident: answer(0.9, '0', 0.8),
			unsure: answer(0.5, '1', 0.5),
			tied: answer(0.1, '1', 0.9, true),
			none: answer(0.1, 'none', 0.9),
		}, {
			questions: ['needsYou', [['0', 'Keyboard navigation: Arrow keys'], ['1', 'Inbox perf'], ['none', 'None of these priorities.']]],
			needsYouOnly: ['needsYou'],
			prioritiesOnly: ['focusArea'],
			nothing: undefined,
			confident: { needsYou: true, focusArea: 'Keyboard navigation' },
			unsure: { needsYou: false },
			tied: { needsYou: false },
			none: { needsYou: false },
		});
	});

	test('asks needs-you only when the response ends in a question, without skipping priorities', () => {
		const messages = [
			'Implemented the fix. Tests passed.',
			'Please review and test the changes.',
			'Which branch should I use?\n\nI used main and finished the fix.',
			'Example:\n```text\nWhich branch?\n```',
			'Which branch should I use?',
			'Implemented the fix.\n\n**Should I also update the tests?**\n',
			'_Which option?_\n',
			'Use the new API (or keep the old one?)',
			'要更新测试吗？',
			'هل أتابع؟',
			'',
		];
		const context = (lastMessage: string) => ({ title: 'Which branch?', lastMessage });
		assert.deepStrictEqual({
			needsYouOnly: messages.map(lastMessage => buildInboxDecisionsRequest(context(lastMessage), { needsYou: true, areas: [] })?.questions.map(question => question.name)),
			withPriorities: buildInboxDecisionsRequest(context(messages[0]), { needsYou: true, areas: [{ name: 'Tests', description: '' }] })?.questions.map(question => question.name),
		}, {
			needsYouOnly: [undefined, undefined, undefined, undefined, ['needsYou'], ['needsYou'], ['needsYou'], ['needsYou'], ['needsYou'], ['needsYou'], undefined],
			withPriorities: ['focusArea'],
		});
	});
});
