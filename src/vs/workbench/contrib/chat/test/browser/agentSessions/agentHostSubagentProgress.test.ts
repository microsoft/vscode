/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AgentHostSubagentProgress } from '../../../browser/agentSessions/agentHost/agentHostSubagentProgress.js';
import { IChatProgress, ToolConfirmKind } from '../../../common/chatService/chatService.js';
import { ChatToolInvocation } from '../../../common/model/chatProgressTypes/chatToolInvocation.js';
import { ToolDataSource } from '../../../common/tools/languageModelToolsService.js';

suite('AgentHostSubagentProgress', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const toolData = { id: 'task', displayName: 'Task', modelDescription: 'Delegate work', source: ToolDataSource.Internal };

	test('waits for actual start through preparation, launch completion and repeated updates', async () => {
		const received: IChatProgress[] = [];
		const publisher = store.add(new AgentHostSubagentProgress(parts => received.push(...parts)));
		const invocation = new ChatToolInvocation({
			invocationMessage: 'Delegating work',
			toolSpecificData: { kind: 'subagent', hasStarted: false },
		}, toolData, 'task', undefined, {});
		publisher.publish([invocation]);
		invocation.toolSpecificData = { kind: 'subagent', description: 'Prepared work' };
		await invocation.didExecuteTool({ content: [{ kind: 'text', value: 'Agent started in background.' }] });
		const beforeStart = received.length;
		invocation.toolSpecificData = { kind: 'subagent', hasStarted: true, isActive: true };
		invocation.notifyToolSpecificDataChanged();
		invocation.notifyToolSpecificDataChanged();

		assert.deepStrictEqual({ beforeStart, received }, { beforeStart: 0, received: [invocation] });
	});

	const endings: Record<string, { readonly published: boolean; end(invocation: ChatToolInvocation): unknown }> = {
		'blocked by a hook': {
			published: true,
			end: invocation => {
				invocation.summary = { kind: 'blockedByHook' };
				return invocation.didExecuteTool({ content: [], toolResultError: 'Denied by preToolUse hook: no' });
			},
		},
		'failed without a summary': { published: true, end: invocation => invocation.didExecuteTool({ content: [], toolResultError: true }) },
		'denied': { published: true, end: invocation => invocation.didCancelTool({ type: ToolConfirmKind.Denied }) },
		'skipped without a reason': {
			published: true,
			end: invocation => {
				invocation.summary = { kind: 'skipped' };
				return invocation.didExecuteTool({ content: [] });
			},
		},
		'launched in the background': {
			published: false,
			end: invocation => {
				invocation.summary = { kind: 'unknown' };
				return invocation.didExecuteTool({ content: [{ kind: 'text', value: 'Agent started in background.' }] });
			},
		},
		'settled without an outcome': { published: false, end: invocation => invocation.didExecuteTool(undefined) },
	};
	for (const [name, { published, end }] of Object.entries(endings)) {
		test(`${published ? 'publishes' : 'holds'} an unstarted subagent that was ${name}, live and restored`, async () => {
			const live: IChatProgress[] = [];
			const publisher = store.add(new AgentHostSubagentProgress(parts => live.push(...parts)));
			const invocation = new ChatToolInvocation({
				toolSpecificData: { kind: 'subagent', hasStarted: false },
			}, toolData, 'task', undefined, {});
			publisher.publish([invocation]);
			const beforeEnd = live.length;
			await end(invocation);
			invocation.notifyToolSpecificDataChanged();

			const restored: IChatProgress[] = [];
			const serialized = invocation.toJSON();
			store.add(new AgentHostSubagentProgress(parts => restored.push(...parts))).publish([serialized]);

			assert.deepStrictEqual({ beforeEnd, live, restored }, {
				beforeEnd: 0,
				live: published ? [invocation] : [],
				restored: published ? [serialized] : [],
			});
		});
	}

	test('does not publish an unstarted subagent after disposal', () => {
		const received: IChatProgress[] = [];
		const publisher = store.add(new AgentHostSubagentProgress(parts => received.push(...parts)));
		const invocation = new ChatToolInvocation({
			toolSpecificData: { kind: 'subagent', hasStarted: false },
		}, toolData, 'task', undefined, {});
		publisher.publish([invocation]);
		publisher.dispose();
		invocation.toolSpecificData = { kind: 'subagent', hasStarted: true };
		invocation.notifyToolSpecificDataChanged();

		assert.deepStrictEqual(received, []);
	});

	test('publishes a queued launch once when its child is discovered already settled', () => {
		const received: IChatProgress[] = [];
		const publisher = store.add(new AgentHostSubagentProgress(parts => received.push(...parts)));
		const invocation = new ChatToolInvocation({
			toolSpecificData: { kind: 'subagent', hasStarted: false },
		}, toolData, 'task', undefined, {});
		publisher.publish([invocation]);
		const beforeDiscovery = received.length;
		invocation.toolSpecificData = { kind: 'subagent', isChatAvailable: true, isActive: false };
		invocation.notifyToolSpecificDataChanged();
		const afterDiscovery = received.length;
		invocation.toolSpecificData = { kind: 'subagent', hasStarted: true, isChatAvailable: true, isActive: true };
		invocation.notifyToolSpecificDataChanged();
		assert.deepStrictEqual({ beforeDiscovery, afterDiscovery, received }, { beforeDiscovery: 0, afterDiscovery: 1, received: [invocation] });
	});

	test('publishes a pending launch when it requires confirmation', () => {
		const received: IChatProgress[] = [];
		const publisher = store.add(new AgentHostSubagentProgress(parts => received.push(...parts)));
		const invocation = new ChatToolInvocation({
			toolSpecificData: { kind: 'subagent', hasStarted: false },
		}, toolData, 'task', undefined, {});
		publisher.publish([invocation]);
		const beforeConfirmation = received.length;
		invocation.requestConfirmation({
			confirmationMessages: { title: 'Approve work', message: 'Continue?' },
			toolSpecificData: { kind: 'subagent', hasStarted: false },
		});
		invocation.notifyToolSpecificDataChanged();

		assert.deepStrictEqual({ beforeConfirmation, received }, { beforeConfirmation: 0, received: [invocation] });
	});

	test('preserves required confirmations and legacy subagent publication', () => {
		const received: IChatProgress[] = [];
		const publisher = store.add(new AgentHostSubagentProgress(parts => received.push(...parts)));
		const confirmation = new ChatToolInvocation({
			toolSpecificData: { kind: 'subagent', hasStarted: false },
			confirmationMessages: { title: 'Approve work', message: 'Continue?' },
		}, toolData, 'confirmation', undefined, {});
		const legacy = new ChatToolInvocation({
			toolSpecificData: { kind: 'subagent' },
		}, toolData, 'legacy', undefined, {});
		publisher.publish([confirmation, legacy]);

		assert.deepStrictEqual(received, [confirmation, legacy]);
	});
});
