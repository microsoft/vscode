/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SessionStatus } from '../../../../services/sessions/common/session.js';
import { InboxNotificationPriority, InboxTab } from '../../common/sessionAttentionService.js';
import { getSessionInboxPriority } from '../../common/sessionInbox.js';
import { buildInboxDecisionsRequest, parseInboxFocusAreas, readInboxDecision } from '../../common/sessionInboxDecisions.js';
import { buildTestSession } from './testSessionBuilder.js';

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
			buildInboxDecisionsRequest({ title: 'Fix list', lastMessage: 'Done.' }, { needsYou, areas: withAreas })?.questions.map(question => question.name);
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

	test('only a session needing the user is raised, and only when it would wait for later', () => {
		const completed = buildTestSession({ id: 'completed', title: 'Completed', status: SessionStatus.Completed }).session;
		const needsInput = buildTestSession({ id: 'input', title: 'Input', status: SessionStatus.NeedsInput }).session;
		const failingCi = { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['ci'], isHistoricalCompletion: false } as const;
		const raising = { needsYou: true };
		assert.deepStrictEqual({
			undecided: getSessionInboxPriority(completed),
			priorityMatch: getSessionInboxPriority(completed, undefined, undefined, { needsYou: false, focusArea: 'Inbox perf' }),
			raised: getSessionInboxPriority(completed, undefined, undefined, raising),
			needsInput: getSessionInboxPriority(needsInput, undefined, undefined, raising),
			notification: getSessionInboxPriority(completed, failingCi, undefined, raising),
		}, {
			undecided: InboxNotificationPriority.Later,
			priorityMatch: InboxNotificationPriority.Later,
			raised: InboxNotificationPriority.Next,
			needsInput: InboxNotificationPriority.Now,
			notification: InboxNotificationPriority.Now,
		});
	});
});
