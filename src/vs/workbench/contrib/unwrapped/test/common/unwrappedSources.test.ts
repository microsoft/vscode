/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ChatOriginKind, MessageKind, ResponsePartKind, ToolCallConfirmationReason, ToolCallState, ToolCallStatus, Turn, TurnState } from '../../../../../platform/agentHost/common/state/protocol/channels-chat/state.js';
import { ResponseModelState } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ISerializableChatData } from '../../../../../workbench/contrib/chat/common/model/chatModel.js';
import { agentHarness, agentHistoryToUnwrapped, copilotEventsToUnwrapped, copilotWorkspaceProject, localHistoryToUnwrapped } from '../../common/unwrappedSources.js';

suite('VS Code Unwrapped history normalization', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const startedAt = new Date(2026, 3, 10, 12).toISOString();
	const nativeTurn = (id: string): Turn => ({ id, startedAt, duration: 100, message: { text: 'Not used by the recap', origin: { kind: MessageKind.User } }, responseParts: [], usage: undefined, state: TurnState.Complete });

	test('excludes latest-call tokens and uses explicit completion time rather than elapsed work', () => {
		const data: ISerializableChatData = {
			version: 3, sessionId: 'session', creationDate: 1, customTitle: undefined, initialLocation: undefined, responderUsername: '',
			requests: [{
				requestId: 'request', message: '', response: [], variableData: { variables: [] },
				timestamp: Date.parse(startedAt), elapsedMs: 100, promptTokens: 10, completionTokens: 5, modelState: { value: ResponseModelState.Complete, completedAt: Date.parse(startedAt) + 500 },
			}],
		};
		const [turn] = localHistoryToUnwrapped(data);
		assert.deepStrictEqual({ duration: turn.duration, completed: turn.completed, tokens: turn.tokens, endedAt: turn.endedAt }, {
			duration: 100, completed: true, tokens: undefined, endedAt: Date.parse(startedAt) + 500,
		});
	});

	test('excludes tool-spawned usage and inherited turns from forks', () => {
		const turns = [nativeTurn('inherited'), nativeTurn('new')];
		assert.deepStrictEqual([
			agentHistoryToUnwrapped(turns, 's', 'c', 'h', { kind: ChatOriginKind.Tool, chat: 'parent', toolCallId: 'tool' }),
			agentHistoryToUnwrapped(turns, 's', 'c', 'h', { kind: ChatOriginKind.Fork, chat: 'parent', turnId: 'inherited' }).map(turn => turn.id),
			agentHistoryToUnwrapped(turns, 's', 'c', 'h', { kind: ChatOriginKind.Fork, chat: 'parent', turnId: 'missing' }),
		], [[], [JSON.stringify(['c', 'new'])], []]);
	});

	test('labels turns by agent harness rather than by client', () => {
		assert.deepStrictEqual(['copilotcli', 'claude', 'codex', undefined].map(agentHarness), ['Copilot', 'Claude', 'Codex', 'Copilot']);
	});

	test('uses chat-qualified turn identity while preserving session identity', () => {
		const first = agentHistoryToUnwrapped([nativeTurn('turn')], 'session', 'chat-a', 'harness')[0];
		const second = agentHistoryToUnwrapped([nativeTurn('turn')], 'session', 'chat-b', 'harness')[0];
		assert.deepStrictEqual([first.session === second.session, first.id === second.id, first.endedAt], [true, false, Date.parse(startedAt) + 100]);
	});

	test('keeps the reported model distinct from the saved selection', () => {
		const turn = nativeTurn('model');
		const selected = { ...turn, message: { ...turn.message, model: { id: 'auto' } } };
		const reported = { ...selected, usage: { model: 'historical-model' } };
		assert.deepStrictEqual(agentHistoryToUnwrapped([selected, reported], 'session', 'chat', 'claude').map(turn => turn.model), [
			{ id: 'auto', attribution: 'selected', provider: 'claude' },
			{ id: 'historical-model', attribution: 'reported', provider: 'claude' },
		]);
	});

	test('reads Copilot event logs, merging continuations and notifications into the preceding turn', () => {
		const at = (seconds: number) => new Date(Date.parse(startedAt) + seconds * 1000).toISOString();
		const usage = (seconds: number, model: string, inputTokens: number) => ({ type: 'session.usage_record', timestamp: at(seconds), data: { usage: { model, inputTokens, outputTokens: 1, cacheReadTokens: 2 } } });
		const events = [
			{ type: 'session.usage_record', timestamp: at(0), data: { usage: { model: 'orphan', inputTokens: 1 } } },
			{ type: 'user.message', timestamp: at(0), data: { interactionId: 'a', content: 'Private' } },
			usage(1, 'gpt', 10),
			{ type: 'skill.invoked', timestamp: at(2), data: { interactionId: 'a', name: 'launch' } },
			{ type: 'tool.execution_start', timestamp: at(2), data: { interactionId: 'a', mcpServerName: 'github', mcpServerDisplayName: 'GitHub' } },
			{ type: 'tool.execution_start', timestamp: at(2), data: { interactionId: 'a', mcpServerName: 'custom-mcp', toolTitle: 'List Issues' } },
			{ type: 'assistant.turn_end', timestamp: at(5), data: { interactionId: 'a' } },
			{ type: 'user.message', timestamp: at(6), data: { interactionId: 'b', source: 'autopilot' } },
			usage(7, 'gpt', 20),
			{ type: 'assistant.turn_end', timestamp: at(9), data: { interactionId: 'b' } },
			{ type: 'user.message', timestamp: at(20), data: { interactionId: 'c', source: 'agent-workspace' } },
			usage(21, 'claude', 5),
			{ type: 'assistant.turn_end', timestamp: at(30), data: { interactionId: 'c' } },
			'not json',
			{ type: 'user.message', timestamp: at(40), data: { interactionId: 'd', source: 'agent-0123abcd-0000-4000-8000-000000000000' } },
			{ type: 'abort', timestamp: at(41), data: { interactionId: 'd' } },
		].map(event => typeof event === 'string' ? event : JSON.stringify(event)).join('\n');
		assert.deepStrictEqual(copilotEventsToUnwrapped(events, 'session', 'Copilot').map(turn => ({ id: turn.id, duration: turn.duration, completed: turn.completed, model: turn.model, tokens: turn.tokens, skills: turn.skills, mcpServers: turn.mcpServers })), [
			{ id: 'a', duration: 9000, completed: true, model: { id: 'gpt', attribution: 'reported', provider: 'copilotcli' }, tokens: [{ model: 'gpt', inputTokens: 30, outputTokens: 2, cachedTokens: 4 }, { model: 'claude', inputTokens: 5, outputTokens: 1, cachedTokens: 2 }], skills: ['launch'], mcpServers: [{ name: 'github', displayName: 'GitHub' }, { name: 'custom-mcp' }] },
			{ id: 'd', duration: undefined, completed: false, model: undefined, tokens: undefined, skills: [], mcpServers: [] },
		]);
	});

	test('treats explicit user-source messages as new turns', () => {
		const events = [
			{ type: 'user.message', timestamp: startedAt, data: { interactionId: 'first', source: 'user' } },
			{ type: 'assistant.turn_end', timestamp: new Date(Date.parse(startedAt) + 100).toISOString(), data: { interactionId: 'first' } },
			{ type: 'user.message', timestamp: new Date(Date.parse(startedAt) + 200).toISOString(), data: { interactionId: 'second', source: 'user' } },
		].map(event => JSON.stringify(event)).join('\n');
		assert.deepStrictEqual(copilotEventsToUnwrapped(events, 'session', 'Copilot').map(turn => turn.id), ['first', 'second']);
	});

	test('collects attributed MCP servers from saved tool calls once per tool-call ID', () => {
		const toolCall: ToolCallState = {
			toolCallId: 'call', toolName: 'mcp_tool', displayName: 'MCP tool', status: ToolCallStatus.Completed,
			invocationMessage: '', confirmed: ToolCallConfirmationReason.NotNeeded, success: true, pastTenseMessage: '',
			_meta: { mcpServerName: 'github', 'vscode.mcpServerDisplayName': 'GitHub' },
		};
		const turn: Turn = {
			...nativeTurn('mcp'), responseParts: [
				{ kind: ResponsePartKind.ToolCall, toolCall },
				{ kind: ResponsePartKind.ToolCall, toolCall },
			]
		};
		assert.deepStrictEqual(agentHistoryToUnwrapped([turn], 'session', 'chat', 'copilotcli')[0].mcpServers, [{ name: 'github', displayName: 'GitHub' }]);
	});

	test('names Copilot projects by repository, then git folder, never by plain directory', () => {
		assert.deepStrictEqual([
			copilotWorkspaceProject('cwd: C:\\src\\app\ngit_root: C:\\src\\app\nrepository: owner/app\n'),
			copilotWorkspaceProject('cwd: /home/me/tool/src\ngit_root: /home/me/tool\n'),
			copilotWorkspaceProject('cwd: /home/me\n'),
		], ['owner/app', 'tool', undefined]);
	});
});
