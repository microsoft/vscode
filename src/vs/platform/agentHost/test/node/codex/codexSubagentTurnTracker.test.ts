/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ActionType, type ChatAction } from '../../../common/state/sessionActions.js';
import { CodexSubagentTurnTracker, type CodexSubagentTurnEvent } from '../../../node/codex/codexSubagentTurnTracker.js';

suite('Codex subagent turn tracker', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function toolStart(toolCallId: string): ChatAction {
		return { type: ActionType.ChatToolCallStart, turnId: 'child-turn', toolCallId, toolName: 'test', displayName: 'Test' };
	}

	function toolComplete(toolCallId: string): ChatAction {
		return { type: ActionType.ChatToolCallComplete, turnId: 'child-turn', toolCallId, result: { success: true, pastTenseMessage: 'Completed test tool' } };
	}

	function reply(content: string): ChatAction {
		return { type: ActionType.ChatDelta, turnId: 'child-turn', partId: 'answer', content };
	}

	function summarize(events: readonly CodexSubagentTurnEvent[]): string[] {
		return events.map(event => {
			if (event.kind === 'resumed') {
				return `resumed:${event.text}`;
			}
			if (event.kind === 'completed') {
				return 'completed';
			}
			const { action } = event;
			if (action.type === ActionType.ChatToolCallStart || action.type === ActionType.ChatToolCallComplete) {
				return `${action.type}:${action.toolCallId}`;
			}
			return action.type;
		});
	}

	function acceptedUserMessage(tracker: CodexSubagentTurnTracker, text: string): readonly CodexSubagentTurnEvent[] {
		const events = tracker.onUserMessage(text);
		assert.ok(events);
		return events;
	}

	test('skips the initial prompt once and resumes the same text later', () => {
		const tracker = new CodexSubagentTurnTracker('Edit the file');
		assert.strictEqual(tracker.onUserMessage('Edit the file'), undefined);

		const events = [
			...tracker.onTurnCompleted(),
			...acceptedUserMessage(tracker, 'Edit the file'),
		];

		assert.deepStrictEqual(summarize(events), ['completed', 'resumed:Edit the file']);
	});

	test('holds a follow-up and its reply behind the preceding tool completion', () => {
		const tracker = new CodexSubagentTurnTracker('Edit the file');
		tracker.onUserMessage('Edit the file');
		tracker.onTurnCompleted();

		const events = [
			...acceptedUserMessage(tracker, 'First follow-up'),
			...tracker.onActions([toolStart('old-tool')]),
			...acceptedUserMessage(tracker, 'Second follow-up'),
			...tracker.onActions([reply('Later reply')]),
			...tracker.onActions([toolComplete('old-tool')]),
		];

		assert.deepStrictEqual(summarize(events), [
			'resumed:First follow-up',
			`${ActionType.ChatToolCallStart}:old-tool`,
			`${ActionType.ChatToolCallComplete}:old-tool`,
			'completed',
			'resumed:Second follow-up',
			ActionType.ChatDelta,
		]);
	});

	test('drains multiple follow-ups in order without moving old tools into later turns', () => {
		const tracker = new CodexSubagentTurnTracker('Edit the file');
		tracker.onUserMessage('Edit the file');
		tracker.onTurnCompleted();

		const events = [
			...acceptedUserMessage(tracker, 'First follow-up'),
			...tracker.onActions([toolStart('first-tool')]),
			...acceptedUserMessage(tracker, 'Second follow-up'),
			...tracker.onActions([toolStart('second-tool')]),
			...acceptedUserMessage(tracker, 'Third follow-up'),
			...tracker.onActions([reply('Later reply')]),
			...tracker.onActions([toolComplete('second-tool')]),
			...tracker.onActions([toolComplete('first-tool')]),
		];

		assert.deepStrictEqual(summarize(events), [
			'resumed:First follow-up',
			`${ActionType.ChatToolCallStart}:first-tool`,
			`${ActionType.ChatToolCallComplete}:first-tool`,
			'completed',
			'resumed:Second follow-up',
			`${ActionType.ChatToolCallStart}:second-tool`,
			`${ActionType.ChatToolCallComplete}:second-tool`,
			'completed',
			'resumed:Third follow-up',
			ActionType.ChatDelta,
		]);
	});
});
