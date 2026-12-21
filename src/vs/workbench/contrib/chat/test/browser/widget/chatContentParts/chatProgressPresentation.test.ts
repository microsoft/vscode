/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { ChatProgressVerbosity, ThinkingDisplayMode } from '../../../../common/constants.js';
import { getChatProgressPresentationPolicy, getProgressPartPersistenceKey, normalizePersistentProgressVerbosity } from '../../../../browser/widget/chatContentParts/chatProgressPresentation.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { HookType } from '../../../../common/promptSyntax/hookTypes.js';
import { MarkdownString } from '../../../../../../../base/common/htmlContent.js';

suite('ChatProgressPresentation', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('normalizePersistentProgressVerbosity recognizes all known values and falls back to Compact', () => {
		assert.strictEqual(normalizePersistentProgressVerbosity(ChatProgressVerbosity.Verbose), ChatProgressVerbosity.Verbose);
		assert.strictEqual(normalizePersistentProgressVerbosity(ChatProgressVerbosity.Compact), ChatProgressVerbosity.Compact);
		assert.strictEqual(normalizePersistentProgressVerbosity(ChatProgressVerbosity.Conversation), ChatProgressVerbosity.Conversation);
		assert.strictEqual(normalizePersistentProgressVerbosity(ChatProgressVerbosity.Folded), ChatProgressVerbosity.Folded);
		assert.strictEqual(normalizePersistentProgressVerbosity('unknown'), ChatProgressVerbosity.Compact);
		assert.strictEqual(normalizePersistentProgressVerbosity(undefined), ChatProgressVerbosity.Compact);
	});

	test('Folded policy keeps items collapsed without mid-turn expansion or collapse', () => {
		const policy = getChatProgressPresentationPolicy(true, ChatProgressVerbosity.Folded, ThinkingDisplayMode.FixedScrolling);
		assert.deepStrictEqual(policy, {
			verbosity: ChatProgressVerbosity.Folded,
			thinkingDisplayMode: ThinkingDisplayMode.Collapsed,
			expandReasoningByDefault: false,
			expandToolChainByDefault: false,
			autoExpandWhileStreaming: false,
			autoCollapseMidTurn: false,
			groupIntoConversationSection: false,
			groupSingleTool: true,
			fadeInAppendedItems: true,
			preserveUserExpandedOnComplete: true,
			promoteSingleItemOnComplete: false,
		});
	});

	test('Compact, Verbose, and Conversation policies preserve existing invariants', () => {
		assert.deepStrictEqual(
			getChatProgressPresentationPolicy(true, ChatProgressVerbosity.Compact, ThinkingDisplayMode.FixedScrolling),
			{
				verbosity: ChatProgressVerbosity.Compact,
				thinkingDisplayMode: ThinkingDisplayMode.CollapsedPreview,
				expandReasoningByDefault: false,
				expandToolChainByDefault: false,
				autoExpandWhileStreaming: true,
				autoCollapseMidTurn: true,
				groupIntoConversationSection: false,
				groupSingleTool: false,
				fadeInAppendedItems: false,
				preserveUserExpandedOnComplete: false,
				promoteSingleItemOnComplete: true,
			}
		);
		assert.deepStrictEqual(
			getChatProgressPresentationPolicy(true, ChatProgressVerbosity.Verbose, ThinkingDisplayMode.FixedScrolling),
			{
				verbosity: ChatProgressVerbosity.Verbose,
				thinkingDisplayMode: ThinkingDisplayMode.CollapsedPreview,
				expandReasoningByDefault: true,
				expandToolChainByDefault: true,
				autoExpandWhileStreaming: true,
				autoCollapseMidTurn: false,
				groupIntoConversationSection: false,
				groupSingleTool: true,
				fadeInAppendedItems: false,
				preserveUserExpandedOnComplete: false,
				promoteSingleItemOnComplete: true,
			}
		);
		assert.deepStrictEqual(
			getChatProgressPresentationPolicy(true, ChatProgressVerbosity.Conversation, ThinkingDisplayMode.FixedScrolling),
			{
				verbosity: ChatProgressVerbosity.Conversation,
				thinkingDisplayMode: ThinkingDisplayMode.Collapsed,
				expandReasoningByDefault: false,
				expandToolChainByDefault: false,
				autoExpandWhileStreaming: false,
				autoCollapseMidTurn: true,
				groupIntoConversationSection: true,
				groupSingleTool: true,
				fadeInAppendedItems: false,
				preserveUserExpandedOnComplete: false,
				promoteSingleItemOnComplete: true,
			}
		);
	});

	test('legacy mode preserves fallback thinking display mode', () => {
		const fixed = getChatProgressPresentationPolicy(false, ChatProgressVerbosity.Folded, ThinkingDisplayMode.FixedScrolling);
		assert.strictEqual(fixed.verbosity, undefined);
		assert.strictEqual(fixed.thinkingDisplayMode, ThinkingDisplayMode.FixedScrolling);
		assert.strictEqual(fixed.autoExpandWhileStreaming, false);
		assert.strictEqual(fixed.autoCollapseMidTurn, true);
		assert.strictEqual(fixed.fadeInAppendedItems, false);
		assert.strictEqual(fixed.preserveUserExpandedOnComplete, false);
		assert.strictEqual(fixed.promoteSingleItemOnComplete, true);

		const preview = getChatProgressPresentationPolicy(false, ChatProgressVerbosity.Folded, ThinkingDisplayMode.CollapsedPreview);
		assert.strictEqual(preview.thinkingDisplayMode, ThinkingDisplayMode.CollapsedPreview);
		assert.strictEqual(preview.autoExpandWhileStreaming, true);
		assert.strictEqual(preview.autoCollapseMidTurn, true);
	});

	test('getProgressPartPersistenceKey produces stable keys per content kind', () => {
		const tool = { kind: 'toolInvocationSerialized' as const, toolCallId: 'call-42' } as Parameters<typeof getProgressPartPersistenceKey>[0];
		assert.strictEqual(getProgressPartPersistenceKey(tool, 3, false), 'tool:call-42');
		assert.strictEqual(getProgressPartPersistenceKey(tool, 3, true), 'chain:tool:call-42');

		const thinkingWithId = { kind: 'thinking' as const, id: 'think-abc', value: 'x' };
		assert.strictEqual(getProgressPartPersistenceKey(thinkingWithId, 2), 'thinking:think-abc');
		const thinkingNoId = { kind: 'thinking' as const, value: 'x' };
		assert.strictEqual(getProgressPartPersistenceKey(thinkingNoId, 2), 'thinking:2');

		const externalEdit = { kind: 'externalEdit' as const, uri: URI.file('/tmp/a.ts'), undoStopId: 'u1' } as Parameters<typeof getProgressPartPersistenceKey>[0];
		assert.strictEqual(getProgressPartPersistenceKey(externalEdit, 5, true), 'chain:externalEdit:file:///tmp/a.ts:u1');

		const hook = { kind: 'hook' as const, hookType: HookType.PreToolUse, toolDisplayName: 'Bash' } as Parameters<typeof getProgressPartPersistenceKey>[0];
		assert.strictEqual(getProgressPartPersistenceKey(hook, 4, true), 'chain:hook:PreToolUse:Bash:4');

		const markdown = { kind: 'markdownContent' as const, content: new MarkdownString('hi'), codeblockUri: { kind: 'codeblockUri' as const, uri: URI.file('/tmp/b.ts'), isEdit: true } };
		assert.strictEqual(getProgressPartPersistenceKey(markdown, 1, false), 'markdown:file:///tmp/b.ts');

		assert.strictEqual(getProgressPartPersistenceKey(undefined, 7, false), 'unknown:7');
		assert.strictEqual(getProgressPartPersistenceKey(undefined, 7, true), 'chain:unknown:7');
	});
});
