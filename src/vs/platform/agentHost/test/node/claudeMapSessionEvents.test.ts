/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import type { AgentSignal } from '../../common/agent.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { chatToolCallReady, chatToolCallStart } from '../common/chatActionBuilders.js';
import { ResponsePartKind, ToolResultContentType } from '../../common/state/sessionState.js';
import { STREAMING_TOOL_DISPLAY_INTERVAL_MS } from '../../common/streamingToolCallDisplay.js';
import { ToolCallConfirmationReason, ToolCallContributorKind } from '../../common/state/protocol/state.js';
import { ClaudeMapperState, mapSDKMessageToAgentSignals } from '../../node/claude/claudeMapSessionEvents.js';
import { CLAUDE_USER_DECLINED_MESSAGE } from '../../node/claude/claudeToolDenial.js';
import { encodeForwardedChatError, PROXY_ERROR_PREFIX } from '../../node/shared/proxyChatError.js';
import { SubagentRegistry } from '../../node/claude/claudeSubagentRegistry.js';
import { SessionClientToolsModel } from '../../node/claude/clientTools/claudeSessionClientToolsModel.js';
import {
	makeAssistantMessage,
	makeContentBlockStartText,
	makeContentBlockStartThinking,
	makeContentBlockStartToolUse,
	makeContentBlockStop,
	makeInputJsonDelta,
	makeMessageStart,
	makeMessageStop,
	makeResultError,
	makeResultSuccess,
	makeStreamEvent,
	makeTextDelta,
	makeThinkingDelta,
	makeUserToolResultMessage,
} from './claudeMapSessionEventsTestUtils.js';

/**
 * Direct unit tests for {@link mapSDKMessageToAgentSignals}.
 *
 * The mapper takes a per-session {@link ClaudeMapperState} and is
 * exercised here as a stand-alone function. The integrated
 * `claudeAgent.test.ts` suite still drives the mapper end-to-end
 * alongside the SDK envelope plumbing.
 */
suite('claudeMapSessionEvents — direct mapper tests', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const SESSION = URI.parse('agent-session://test/abc');
	const SESSION_STR = SESSION.toString();
	const SESSION_ID = 'sid-1';
	const TURN_ID = 'turn-1';
	let clock: sinon.SinonFakeTimers | undefined;

	teardown(() => {
		clock?.restore();
		clock = undefined;
	});

	/**
	 * Captures `warn` calls so defense-in-depth tests can assert the
	 * mapper logged the dropped diagnostic.
	 */
	class CapturingLogService extends NullLogService {
		readonly warns: string[] = [];
		override warn(message: string, ...args: unknown[]): void {
			this.warns.push([message, ...args.map(a => String(a))].join(' '));
		}
	}

	/**
	 * Fresh real {@link SubagentRegistry} so the per-test registry can
	 * record subagent state writes the mapper makes (Phase 12: spawning
	 * entries, inner-tool→parent edges, etc). Tests that don't touch
	 * subagent paths simply pass `r()` through to satisfy the mapper
	 * signature.
	 */
	function r(): SubagentRegistry {
		return disposables.add(new SubagentRegistry());
	}

	test('message_start emits no signals', () => {
		const signals = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeMessageStart()),
			SESSION,
			TURN_ID,
			new ClaudeMapperState(),
			new NullLogService(),
			r(),
		);

		assert.deepStrictEqual(signals, []);
	});

	test('canonical assistant message reports one completed model call', () => {
		const signals = mapSDKMessageToAgentSignals(
			makeAssistantMessage(SESSION_ID, []),
			SESSION,
			TURN_ID,
			new ClaudeMapperState(),
			new NullLogService(),
			r(),
		);

		assert.deepStrictEqual(signals, [{
			kind: 'model_call_completed',
			resource: SESSION,
			turnId: TURN_ID,
			modelCallId: 'msg_test',
		}]);
	});

	test('aborted canonical assistant message does not report a completed model call', () => {
		const signals = mapSDKMessageToAgentSignals(
			{ ...makeAssistantMessage(SESSION_ID, []), aborted: true as const },
			SESSION,
			TURN_ID,
			new ClaudeMapperState(),
			new NullLogService(),
			r(),
		);

		assert.deepStrictEqual(signals, []);
	});

	test('error_during_execution result emits a ChatError carrying duration and _meta', () => {
		const marker = encodeForwardedChatError({ fetchError: { type: 'quotaExceeded', capiError: { code: 'quota_exceeded', message: 'You have exceeded your monthly quota' } } });
		const signals = mapSDKMessageToAgentSignals(
			makeResultError(SESSION_ID, [`CAPI request failed: 402 Payment Required \u2014 quota ${marker}`]),
			SESSION,
			TURN_ID,
			new ClaudeMapperState(),
			new NullLogService(),
			r(),
			undefined,
			123,
		);

		const errorSignal = signals.find(s => s.kind === 'action' && s.action.type === ActionType.ChatError);
		assert.ok(errorSignal && errorSignal.kind === 'action' && errorSignal.action.type === ActionType.ChatError);
		assert.strictEqual(errorSignal.action.duration, 123);
		const error = errorSignal.action.part.error;
		const meta = error._meta as { chatError?: { fetchError?: { type?: string } } } | undefined;
		assert.strictEqual(meta?.chatError?.fetchError?.type, 'quotaExceeded');
		assert.ok(!error.message.includes(PROXY_ERROR_PREFIX), 'proxy marker should be stripped from the human-readable message');
	});

	test('successful result is_error with a proxy marker emits a ChatError carrying _meta', () => {
		const marker = encodeForwardedChatError({ fetchError: { type: 'quotaExceeded', capiError: { code: 'quota_exceeded' } } });
		const result = makeResultSuccess(SESSION_ID);
		const signals = mapSDKMessageToAgentSignals(
			{ ...result, is_error: true, result: `quota ${marker}` },
			SESSION,
			TURN_ID,
			new ClaudeMapperState(),
			new NullLogService(),
			r(),
		);

		const errorSignal = signals.find(s => s.kind === 'action' && s.action.type === ActionType.ChatError);
		assert.ok(errorSignal && errorSignal.kind === 'action' && errorSignal.action.type === ActionType.ChatError);
		const meta = errorSignal.action.part.error._meta as { chatError?: { fetchError?: { type?: string } } } | undefined;
		assert.strictEqual(meta?.chatError?.fetchError?.type, 'quotaExceeded');
	});

	test('text content block: start emits ChatResponsePart, deltas emit ChatDelta', () => {
		const out: AgentSignal[] = [];
		const log = new NullLogService();
		const state = new ClaudeMapperState();
		const resolver = r();
		const push = (msgs: AgentSignal[]) => out.push(...msgs);

		push(mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeMessageStart()), SESSION, TURN_ID, state, log, resolver));
		push(mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartText(0)), SESSION, TURN_ID, state, log, resolver));
		push(mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeTextDelta(0, 'Hello, ')), SESSION, TURN_ID, state, log, resolver));
		push(mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeTextDelta(0, 'world!')), SESSION, TURN_ID, state, log, resolver));
		push(mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStop(0)), SESSION, TURN_ID, state, log, resolver));

		assert.strictEqual(out.length, 3);
		const start = out[0];
		assert.ok(start.kind === 'action' && start.action.type === ActionType.ChatResponsePart);
		assert.strictEqual(start.resource.toString(), SESSION_STR);
		assert.strictEqual(start.action.turnId, TURN_ID);
		assert.strictEqual(start.action.part.kind, ResponsePartKind.Markdown);
		const partId = start.action.part.id;
		assert.ok(partId.length > 0);

		assert.deepStrictEqual(out.slice(1), [
			{
				kind: 'action',
				resource: SESSION,
				action: {
					type: ActionType.ChatDelta,
					turnId: TURN_ID,
					partId,
					content: 'Hello, ',
				},
			},
			{
				kind: 'action',
				resource: SESSION,
				action: {
					type: ActionType.ChatDelta,
					turnId: TURN_ID,
					partId,
					content: 'world!',
				},
			},
		]);
	});

	test('thinking content block: start emits Reasoning part, deltas emit ChatReasoning', () => {
		const log = new NullLogService();
		const state = new ClaudeMapperState();


		const startSignals = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeContentBlockStartThinking(0)),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);
		assert.strictEqual(startSignals.length, 1);
		const start = startSignals[0];
		assert.ok(start.kind === 'action' && start.action.type === ActionType.ChatResponsePart);
		assert.strictEqual(start.action.part.kind, ResponsePartKind.Reasoning);
		const partId = start.action.part.id;

		const deltaSignals = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeThinkingDelta(0, 'pondering')),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);
		assert.deepStrictEqual(deltaSignals, [{
			kind: 'action',
			resource: SESSION,
			action: {
				type: ActionType.ChatReasoning,
				turnId: TURN_ID,
				partId,
				content: 'pondering',
			},
		}]);
	});

	// #region Phase 7 §3.3 tool_use / tool_result — Tests 8/9/10/11

	test('Test 8 — content_block_start tool_use emits ChatToolCallStart with displayName', () => {
		const log = new CapturingLogService();
		const state = new ClaudeMapperState();


		const signals = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeContentBlockStartToolUse(0, 'tu_1', 'Read')),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);

		assert.deepStrictEqual(signals, [{
			kind: 'action',
			resource: SESSION,
			action: chatToolCallStart(TURN_ID, 'tu_1', 'Read', 'Read file', { _meta: { toolKind: 'read' } }),
		}]);
		assert.deepStrictEqual(log.warns, []);
	});

	test('Test 8b — content_block_start for an mcp__client__* tool sets the Client contributor', () => {
		// Regression: the mapper used to emit an invalid `toolClientId` field
		// on the ChatToolCallStart action. Because the spread bypassed
		// TypeScript's excess-property check and the reducer reads
		// `action.contributor`, the contributor came through as `undefined`,
		// so the workbench routed client tools to the server-tool path and
		// never executed them — the in-process MCP handler hung forever.
		const log = new CapturingLogService();
		const state = new ClaudeMapperState();
		const CLIENT_ID = 'client-abc';
		const clientTools = new SessionClientToolsModel();
		clientTools.setTools(CLIENT_ID, [{ name: 'problems', inputSchema: { type: 'object' } }]);

		const signals = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeContentBlockStartToolUse(0, 'tu_c', 'mcp__client__problems')),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
			clientTools,
		);

		assert.deepStrictEqual(signals, [{
			kind: 'action',
			resource: SESSION,
			action: chatToolCallStart(TURN_ID, 'tu_c', 'problems', 'problems', { contributor: { kind: ToolCallContributorKind.Client, clientId: CLIENT_ID } }),
		}]);
		assert.deepStrictEqual(log.warns, []);
	});

	test('Test 10b — a tool denied by the user maps to result.error.code = denied', () => {
		const log = new NullLogService();
		const state = new ClaudeMapperState();
		const resolver = r();

		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartToolUse(0, 'tu_d', 'Bash')), SESSION, TURN_ID, state, log, resolver);
		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStop(0)), SESSION, TURN_ID, state, log, resolver);

		const signals = mapSDKMessageToAgentSignals(
			makeUserToolResultMessage(SESSION_ID, 'tu_d', CLAUDE_USER_DECLINED_MESSAGE, { isError: true }),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);

		const signal = signals[0];
		if (signal.kind !== 'action' || signal.action.type !== ActionType.ChatToolCallComplete) {
			throw new Error(`expected a ChatToolCallComplete action, got ${signal.kind}`);
		}
		assert.strictEqual(signal.action.result.success, false);
		assert.deepStrictEqual(signal.action.result.error, { message: CLAUDE_USER_DECLINED_MESSAGE, code: 'denied' });
	});

	test('Test 9 — input_json_delta emits ChatToolCallDelta scoped to the open tool_use block', () => {
		const log = new NullLogService();
		const state = new ClaudeMapperState();
		const resolver = r();

		// Open the block first so the per-message map knows about index 0.
		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartToolUse(0, 'tu_1', 'Read')), SESSION, TURN_ID, state, log, resolver);

		const signals = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeInputJsonDelta(0, '{"file_pa')),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);

		assert.deepStrictEqual(signals, [{
			kind: 'action',
			resource: SESSION,
			action: {
				type: ActionType.ChatToolCallDelta,
				turnId: TURN_ID,
				toolCallId: 'tu_1',
				content: '{"file_pa',
			},
		}]);
	});

	test('file-edit input deltas emit compact rich invocation messages', () => {
		clock = sinon.useFakeTimers({ toFake: ['performance'] });
		const log = new NullLogService();
		const state = new ClaudeMapperState();
		const resolver = r();
		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartToolUse(0, 'tu_write', 'Write')), SESSION, TURN_ID, state, log, resolver);

		const first = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeInputJsonDelta(0, '{"file_path":"/src/new.ts","content":"one\\ntwo')),
			SESSION,
			TURN_ID,
			state,
			log,
			resolver,
		);
		clock.tick(STREAMING_TOOL_DISPLAY_INTERVAL_MS);
		const second = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeInputJsonDelta(0, '\\nthree\\nfour\\nfive"')),
			SESSION,
			TURN_ID,
			state,
			log,
			resolver,
		);

		assert.deepStrictEqual([...first, ...second], [
			{
				kind: 'action',
				resource: SESSION,
				action: {
					type: ActionType.ChatToolCallDelta,
					turnId: TURN_ID,
					toolCallId: 'tu_write',
					content: '',
					invocationMessage: { markdown: 'Creating [new.ts](file:///src/new.ts) (2 lines)' },
				},
			},
			{
				kind: 'action',
				resource: SESSION,
				action: {
					type: ActionType.ChatToolCallDelta,
					turnId: TURN_ID,
					toolCallId: 'tu_write',
					content: '',
					invocationMessage: { markdown: 'Creating [new.ts](file:///src/new.ts) (5 lines)' },
				},
			},
		]);
	});

	test('content_block_stop flushes the final rich file-edit message held back by the throttle', () => {
		clock = sinon.useFakeTimers({ toFake: ['performance'] });
		const log = new NullLogService();
		const state = new ClaudeMapperState();
		const resolver = r();
		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartToolUse(0, 'tu_write', 'Write')), SESSION, TURN_ID, state, log, resolver);

		const first = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeInputJsonDelta(0, '{"file_path":"/src/new.ts","content":"one')),
			SESSION,
			TURN_ID,
			state,
			log,
			resolver,
		);
		const withinInterval = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeInputJsonDelta(0, '\\ntwo"}')),
			SESSION,
			TURN_ID,
			state,
			log,
			resolver,
		);
		const stopped = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeContentBlockStop(0)),
			SESSION,
			TURN_ID,
			state,
			log,
			resolver,
		);

		assert.deepStrictEqual({
			first: first.map(signal => signal.kind === 'action' ? signal.action : undefined),
			withinInterval,
			stopped: stopped.map(signal => signal.kind === 'action' ? signal.action : undefined),
		}, {
			first: [{
				type: ActionType.ChatToolCallDelta,
				turnId: TURN_ID,
				toolCallId: 'tu_write',
				content: '',
				invocationMessage: { markdown: 'Creating [new.ts](file:///src/new.ts) (1 line)' },
			}],
			withinInterval: [],
			stopped: [{
				type: ActionType.ChatToolCallDelta,
				turnId: TURN_ID,
				toolCallId: 'tu_write',
				content: '',
				invocationMessage: { markdown: 'Creating [new.ts](file:///src/new.ts) (2 lines)' },
			}, {
				type: ActionType.ChatToolCallReady,
				turnId: TURN_ID,
				toolCallId: 'tu_write',
				invocationMessage: { markdown: 'Edit [new.ts](file:///src/new.ts)' },
				toolInput: '{\n  "file_path": "/src/new.ts",\n  "content": "one\\ntwo"\n}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			}],
		});
	});

	test('client tools with Claude built-in names preserve client semantics throughout the lifecycle', () => {
		const state = new ClaudeMapperState();
		const resolver = r();
		const clientTools = new SessionClientToolsModel();
		clientTools.setTools('client-1', [{ name: 'Write', inputSchema: { type: 'object' } }]);
		const start = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeContentBlockStartToolUse(0, 'tu_client_write', 'mcp__client__Write')),
			SESSION,
			TURN_ID,
			state,
			new NullLogService(),
			resolver,
			clientTools,
		);

		const delta = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeInputJsonDelta(0, '{"value":"client input"}')),
			SESSION,
			TURN_ID,
			state,
			new NullLogService(),
			resolver,
		);
		const ready = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeContentBlockStop(0)),
			SESSION,
			TURN_ID,
			state,
			new NullLogService(),
			resolver,
		);
		const complete = mapSDKMessageToAgentSignals(
			makeUserToolResultMessage(SESSION_ID, 'tu_client_write', 'done'),
			SESSION,
			'turn-2-irrelevant',
			state,
			new NullLogService(),
			resolver,
		);

		assert.deepStrictEqual([...start, ...delta, ...ready, ...complete], [
			{
				kind: 'action',
				resource: SESSION,
				action: chatToolCallStart(TURN_ID, 'tu_client_write', 'Write', 'Write', { contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-1' } }),
			},
			{
				kind: 'action',
				resource: SESSION,
				action: {
					type: ActionType.ChatToolCallDelta,
					turnId: TURN_ID,
					toolCallId: 'tu_client_write',
					content: '{"value":"client input"}',
				},
			},
			{
				kind: 'action',
				resource: SESSION,
				action: chatToolCallReady(TURN_ID, 'tu_client_write', 'Write', { toolInput: '{\n  "value": "client input"\n}', confirmed: ToolCallConfirmationReason.NotNeeded }),
			},
			{
				kind: 'action',
				resource: SESSION,
				action: {
					type: ActionType.ChatToolCallComplete,
					turnId: TURN_ID,
					toolCallId: 'tu_client_write',
					result: {
						success: true,
						pastTenseMessage: 'Write',
						content: [{ type: ToolResultContentType.Text, text: 'done' }],
					},
				},
			},
		]);
	});

	test('Test 9.5 — content_block_stop emits ChatToolCallReady so auto-allowed tools leave Streaming', () => {
		const log = new CapturingLogService();
		const state = new ClaudeMapperState();
		const resolver = r();

		// Drive a Bash tool_use through start → input deltas → stop. The
		// fix: `content_block_stop` must emit `ChatToolCallReady` with
		// `confirmed: NotNeeded`, the parsed input as `toolInput`, the
		// rich `invocationMessage`, and `_meta.toolKind` — otherwise an
		// auto-allowed tool (SDK skips `canUseTool`) stays in Streaming
		// and the reducer drops the subsequent Complete.
		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartToolUse(0, 'tu_b', 'Bash')), SESSION, TURN_ID, state, log, resolver);
		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeInputJsonDelta(0, '{"command":"git status"}')), SESSION, TURN_ID, state, log, resolver);
		const signals = mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStop(0)), SESSION, TURN_ID, state, log, resolver);

		assert.deepStrictEqual(signals, [{
			kind: 'action',
			resource: SESSION,
			action: {
				type: ActionType.ChatToolCallReady,
				turnId: TURN_ID,
				toolCallId: 'tu_b',
				invocationMessage: { markdown: 'Running `git status`' },
				toolInput: 'git status',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				_meta: { toolKind: 'terminal' },
			},
		}]);
		assert.deepStrictEqual(log.warns, []);
	});

	test('Test 10 — synthetic user tool_result emits ChatToolCallComplete with the originating turnId', () => {
		const log = new CapturingLogService();
		const state = new ClaudeMapperState();
		const resolver = r();

		// Drive the tool_use through state, simulating the multi-message
		// flow: the tool_use lands on TURN_ID, content_block_stop drains
		// the per-message map, then a synthetic user message in the next
		// (separate) turn carries the tool_result. Cross-message lookup
		// must recover the original turnId.
		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartToolUse(0, 'tu_1', 'Read')), SESSION, TURN_ID, state, log, resolver);
		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStop(0)), SESSION, TURN_ID, state, log, resolver);

		const signals = mapSDKMessageToAgentSignals(
			makeUserToolResultMessage(SESSION_ID, 'tu_1', 'file contents'),
			SESSION,
			'turn-2-irrelevant',
			state,
			log,
			r(),
		);

		assert.deepStrictEqual(signals, [{
			kind: 'action',
			resource: SESSION,
			action: {
				type: ActionType.ChatToolCallComplete,
				turnId: TURN_ID,
				toolCallId: 'tu_1',
				result: {
					success: true,
					pastTenseMessage: 'Read file',
					content: [{ type: ToolResultContentType.Text, text: 'file contents' }],
				},
			},
		}]);
		assert.deepStrictEqual(log.warns, []);
	});

	test('Test 11 — tool_result for unknown tool_use_id emits no signal and warns', () => {
		const log = new CapturingLogService();
		const state = new ClaudeMapperState();


		const signals = mapSDKMessageToAgentSignals(
			makeUserToolResultMessage(SESSION_ID, 'unknown-id', 'orphan content'),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);

		assert.deepStrictEqual(signals, []);
		assert.strictEqual(log.warns.length, 1);
		assert.ok(log.warns[0].includes('tool_result for unknown tool_use_id unknown-id'));
	});

	test('tool_result with is_error: true reports success=false', () => {
		const log = new NullLogService();
		const state = new ClaudeMapperState();
		const resolver = r();

		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartToolUse(0, 'tu_err', 'Bash')), SESSION, TURN_ID, state, log, resolver);

		const signals = mapSDKMessageToAgentSignals(
			makeUserToolResultMessage(SESSION_ID, 'tu_err', 'permission denied', { isError: true }),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);

		assert.strictEqual(signals.length, 1);
		const complete = signals[0];
		assert.ok(complete.kind === 'action' && complete.action.type === ActionType.ChatToolCallComplete);
		assert.strictEqual(complete.action.result.success, false);
		// A genuine failure whose message is not one of the known deny strings
		// must NOT be classified as a cancellation: no `error.code` is set, so
		// telemetry reports `error` rather than `userCancelled`.
		assert.strictEqual(complete.action.result.error?.code, undefined);
	});

	test('tool_result content as TextBlock array unwraps to ToolResultTextContent[]', () => {
		const log = new NullLogService();
		const state = new ClaudeMapperState();
		const resolver = r();

		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartToolUse(0, 'tu_2', 'Read')), SESSION, TURN_ID, state, log, resolver);

		const signals = mapSDKMessageToAgentSignals(
			makeUserToolResultMessage(SESSION_ID, 'tu_2', [
				{ type: 'text', text: 'first' },
				{ type: 'text', text: 'second' },
			]),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);

		const complete = signals[0];
		assert.ok(complete.kind === 'action' && complete.action.type === ActionType.ChatToolCallComplete);
		assert.deepStrictEqual(complete.action.result.content, [
			{ type: ToolResultContentType.Text, text: 'first' },
			{ type: ToolResultContentType.Text, text: 'second' },
		]);
	});

	// #endregion

	// #region Phase 8 — file-edit cache

	test('Phase 8 — cached file edit is appended to ChatToolCallComplete.result.content', () => {
		const log = new NullLogService();
		const state = new ClaudeMapperState();
		const resolver = r();

		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartToolUse(0, 'tu_edit', 'Write')), SESSION, TURN_ID, state, log, resolver);

		const fileEdit = {
			type: ToolResultContentType.FileEdit as const,
			before: { uri: 'file:///tmp/a', content: { uri: 'session-db://abc/before' } },
			after: { uri: 'file:///tmp/a', content: { uri: 'session-db://abc/after' } },
			diff: { added: 3, removed: 1 },
		};
		state.cacheFileEdit('tu_edit', fileEdit);

		const signals = mapSDKMessageToAgentSignals(
			makeUserToolResultMessage(SESSION_ID, 'tu_edit', 'wrote file'),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);

		const complete = signals[0];
		assert.ok(complete.kind === 'action' && complete.action.type === ActionType.ChatToolCallComplete);
		assert.deepStrictEqual(complete.action.result.content, [
			{ type: ToolResultContentType.Text, text: 'wrote file' },
			fileEdit,
		]);
	});

	test('Phase 8 — no cached edit leaves content text-only (no regression)', () => {
		const log = new NullLogService();
		const state = new ClaudeMapperState();
		const resolver = r();

		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartToolUse(0, 'tu_read', 'Read')), SESSION, TURN_ID, state, log, resolver);

		const signals = mapSDKMessageToAgentSignals(
			makeUserToolResultMessage(SESSION_ID, 'tu_read', 'file contents'),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);

		const complete = signals[0];
		assert.ok(complete.kind === 'action' && complete.action.type === ActionType.ChatToolCallComplete);
		assert.deepStrictEqual(complete.action.result.content, [
			{ type: ToolResultContentType.Text, text: 'file contents' },
		]);
	});

	test('Phase 8 — takeFileEdit returns undefined on cache miss and consumes on hit', () => {
		const state = new ClaudeMapperState();

		assert.strictEqual(state.takeFileEdit('absent'), undefined);

		const fileEdit = {
			type: ToolResultContentType.FileEdit as const,
			before: { uri: 'file:///tmp/x', content: { uri: 'session-db://x/before' } },
			after: { uri: 'file:///tmp/x', content: { uri: 'session-db://x/after' } },
			diff: undefined,
		};
		state.cacheFileEdit('tu_x', fileEdit);
		assert.strictEqual(state.takeFileEdit('tu_x'), fileEdit);
		// Second take is a miss — the entry was consumed.
		assert.strictEqual(state.takeFileEdit('tu_x'), undefined);
	});

	// #endregion

	test('canonical assistant envelope drops tool_use blocks silently (partial stream owns ChatToolCallStart)', () => {
		const log = new CapturingLogService();
		const state = new ClaudeMapperState();


		const signals = mapSDKMessageToAgentSignals(
			makeAssistantMessage(SESSION_ID, [
				{ type: 'text', text: 'final', citations: null },
				{ type: 'tool_use', id: 'tu_a', name: 'Bash', input: {} },
			]),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);

		assert.deepStrictEqual(signals, [{
			kind: 'model_call_completed',
			resource: SESSION,
			turnId: TURN_ID,
			modelCallId: 'msg_test',
		}]);
		assert.deepStrictEqual(log.warns, []);
	});

	test('canonical assistant envelope without tool_use emits nothing and does not warn', () => {
		const log = new CapturingLogService();
		const state = new ClaudeMapperState();


		const signals = mapSDKMessageToAgentSignals(
			makeAssistantMessage(SESSION_ID, [{ type: 'text', text: 'final answer', citations: null }]),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);

		assert.deepStrictEqual(signals, [{
			kind: 'model_call_completed',
			resource: SESSION,
			turnId: TURN_ID,
			modelCallId: 'msg_test',
		}]);
		assert.deepStrictEqual(log.warns, []);
	});

	test('result success emits ChatUsage (with model); ChatTurnComplete now lives on the pipeline, not the mapper', () => {
		const result = makeResultSuccess(SESSION_ID);
		result.usage.input_tokens = 12;
		result.usage.output_tokens = 34;
		result.usage.cache_read_input_tokens = 5;
		result.modelUsage = {
			'claude-test': {
				inputTokens: 12,
				outputTokens: 34,
				cacheReadInputTokens: 5,
				cacheCreationInputTokens: 0,
				webSearchRequests: 0,
				costUSD: 0,
				contextWindow: 200_000,
				maxOutputTokens: 8192,
			},
		};

		const signals = mapSDKMessageToAgentSignals(result, SESSION, TURN_ID, new ClaudeMapperState(), new NullLogService(), r());

		// Pipeline (Phase 9 refactor) owns the protocol-Turn boundary; it
		// fires ChatTurnComplete via `onTurnComplete` only on the FINAL
		// result of a turn (intermediate results during steering preempt do
		// NOT close the protocol Turn). The mapper therefore emits only
		// ChatUsage for `result` messages.
		assert.deepStrictEqual(signals, [
			{
				kind: 'action',
				resource: SESSION,
				action: {
					type: ActionType.ChatUsage,
					turnId: TURN_ID,
					usage: {
						inputTokens: 12,
						outputTokens: 34,
						cacheReadTokens: 5,
						model: 'claude-test',
						_meta: {
							turnTokenTotals: [{ model: 'claude-test', inputTokens: 12, cachedTokens: 5, outputTokens: 34 }],
							directTurnTokenTotals: [{ model: 'claude-test', inputTokens: 12, cachedTokens: 5, outputTokens: 34 }],
						},
					},
				},
			},
		]);
	});

	/** The cumulative `modelUsage` entry of one model, as the SDK reports it in a result. */
	function makeModelUsage(inputTokens: number, outputTokens: number) {
		return { inputTokens, outputTokens, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: 0, contextWindow: 1_000_000, maxOutputTokens: 128_000 };
	}

	for (const otherModelFirst of [true, false]) {
		test(`the usage of a turn belongs to the model that answered, whatever the session's modelUsage lists (another model first: ${otherModelFirst})`, () => {
			const state = new ClaudeMapperState();
			const registry = r();
			const log = new NullLogService();
			const assistant = makeAssistantMessage(SESSION_ID, [{ type: 'text', text: 'ok', citations: null }]);
			assistant.message.model = 'claude-opus-5-5';
			mapSDKMessageToAgentSignals(assistant, SESSION, TURN_ID, state, log, registry);
			const result = makeResultSuccess(SESSION_ID);
			// An earlier turn of the session ran on Haiku. Only `usage` is about this turn.
			const entries = [['claude-haiku-5-5', makeModelUsage(4, 239)], ['claude-opus-5-5', makeModelUsage(2, 4)]] as const;
			result.modelUsage = Object.fromEntries(otherModelFirst ? entries : [...entries].reverse());
			result.usage.input_tokens = 2;
			result.usage.output_tokens = 4;
			const [signal] = mapSDKMessageToAgentSignals(result, SESSION, TURN_ID, state, log, registry);
			assert.ok(signal.kind === 'action' && signal.action.type === ActionType.ChatUsage);
			const turnTotals = [{ model: 'claude-opus-5-5', inputTokens: 2, cachedTokens: 0, outputTokens: 4 }];
			assert.deepStrictEqual(signal.action.usage, {
				inputTokens: 2, outputTokens: 4, cacheReadTokens: 0, model: 'claude-opus-5-5',
				_meta: { turnTokenTotals: turnTotals, directTurnTokenTotals: turnTotals },
			});
		});
	}

	test('the usage of a turn keeps its per-model totals when modelUsage names the model differently', () => {
		const state = new ClaudeMapperState();
		const registry = r();
		const log = new NullLogService();
		const assistant = makeAssistantMessage(SESSION_ID, [{ type: 'text', text: 'ok', citations: null }]);
		assistant.message.model = 'claude-fable-5-1';
		mapSDKMessageToAgentSignals(assistant, SESSION, TURN_ID, state, log, registry);
		const result = makeResultSuccess(SESSION_ID);
		result.modelUsage = { 'claude-fable-5-1[1m]': makeModelUsage(2, 4) };
		result.usage.input_tokens = 2;
		result.usage.output_tokens = 4;
		const [signal] = mapSDKMessageToAgentSignals(result, SESSION, TURN_ID, state, log, registry);
		assert.ok(signal.kind === 'action' && signal.action.type === ActionType.ChatUsage);
		const turnTotals = [{ model: 'claude-fable-5-1', inputTokens: 2, cachedTokens: 0, outputTokens: 4 }];
		assert.deepStrictEqual(signal.action.usage, {
			inputTokens: 2, outputTokens: 4, cacheReadTokens: 0, model: 'claude-fable-5-1',
			_meta: { turnTokenTotals: turnTotals, directTurnTokenTotals: turnTotals },
		});
	});

	test('the final top-level assistant model wins after a model change', () => {
		const state = new ClaudeMapperState();
		const registry = r();
		const log = new NullLogService();
		const assistant = makeAssistantMessage(SESSION_ID, []);
		assistant.message.model = 'claude-opus';
		mapSDKMessageToAgentSignals(assistant, SESSION, TURN_ID, state, log, registry);
		assistant.message.model = 'claude-sonnet';
		mapSDKMessageToAgentSignals(assistant, SESSION, TURN_ID, state, log, registry);
		const [signal] = mapSDKMessageToAgentSignals(makeResultSuccess(SESSION_ID), SESSION, TURN_ID, state, log, registry);
		assert.ok(signal.kind === 'action' && signal.action.type === ActionType.ChatUsage);
		assert.strictEqual(signal.action.usage.model, 'claude-sonnet');
	});

	test('ambiguous modelUsage without an assistant message does not invent a model or per-model totals', () => {
		const result = makeResultSuccess(SESSION_ID);
		result.modelUsage = { 'claude-haiku': makeModelUsage(2, 4), 'claude-opus': makeModelUsage(2, 4) };
		const [signal] = mapSDKMessageToAgentSignals(result, SESSION, TURN_ID, new ClaudeMapperState(), new NullLogService(), r());
		assert.ok(signal.kind === 'action' && signal.action.type === ActionType.ChatUsage);
		assert.deepStrictEqual(signal.action.usage, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 });
	});

	test('subagent, aborted and synthetic messages do not overwrite the answering model', () => {
		const state = new ClaudeMapperState();
		const registry = r();
		const log = new NullLogService();
		const assistant = makeAssistantMessage(SESSION_ID, []);
		assistant.message.model = 'claude-opus';
		mapSDKMessageToAgentSignals(assistant, SESSION, TURN_ID, state, log, registry);
		const subagent = makeAssistantMessage(SESSION_ID, []);
		subagent.message.model = 'claude-haiku';
		subagent.parent_tool_use_id = 'toolu_subagent';
		mapSDKMessageToAgentSignals(subagent, SESSION, TURN_ID, state, log, registry);
		const aborted = makeAssistantMessage(SESSION_ID, []);
		aborted.aborted = true;
		mapSDKMessageToAgentSignals(aborted, SESSION, TURN_ID, state, log, registry);
		const synthetic = makeAssistantMessage(SESSION_ID, []);
		synthetic.message.model = '<synthetic>';
		mapSDKMessageToAgentSignals(synthetic, SESSION, TURN_ID, state, log, registry);
		const [signal] = mapSDKMessageToAgentSignals(makeResultSuccess(SESSION_ID), SESSION, TURN_ID, state, log, registry);
		assert.ok(signal.kind === 'action' && signal.action.type === ActionType.ChatUsage);
		assert.strictEqual(signal.action.usage.model, 'claude-opus');
	});

	for (const boundary of ['success', 'error', 'new-turn'] as const) {
		test(`answering model does not leak after ${boundary}`, () => {
			const state = new ClaudeMapperState();
			const registry = r();
			const log = new NullLogService();
			mapSDKMessageToAgentSignals(makeAssistantMessage(SESSION_ID, []), SESSION, TURN_ID, state, log, registry);
			if (boundary !== 'new-turn') {
				const result = boundary === 'success' ? makeResultSuccess(SESSION_ID) : makeResultError(SESSION_ID, ['failure']);
				mapSDKMessageToAgentSignals(result, SESSION, TURN_ID, state, log, registry);
			}
			const [signal] = mapSDKMessageToAgentSignals(makeResultSuccess(SESSION_ID), SESSION, boundary === 'new-turn' ? 'turn-2' : TURN_ID, state, log, registry);
			assert.ok(signal.kind === 'action' && signal.action.type === ActionType.ChatUsage);
			assert.strictEqual(signal.action.usage.model, undefined);
		});
	}

	test('result success does not derive credits from total_cost_usd', () => {
		// Per-turn credits come from CAPI `copilot_usage` via the proxy, not
		// from the SDK's Anthropic-list-price `total_cost_usd`. The mapper
		// must never attach a `_meta.cost` (it would mislabel USD as credits).
		const result = makeResultSuccess(SESSION_ID);
		result.total_cost_usd = 0.1234;

		const signals = mapSDKMessageToAgentSignals(result, SESSION, TURN_ID, new ClaudeMapperState(), new NullLogService(), r());

		assert.strictEqual(signals.length, 1);
		const usage = signals[0];
		assert.ok(usage.kind === 'action' && usage.action.type === ActionType.ChatUsage);
		assert.strictEqual(usage.action.usage._meta, undefined);
	});

	test('result success without modelUsage omits the model field on ChatUsage', () => {
		const result = makeResultSuccess(SESSION_ID);
		result.modelUsage = {};

		const signals = mapSDKMessageToAgentSignals(result, SESSION, TURN_ID, new ClaudeMapperState(), new NullLogService(), r());

		assert.strictEqual(signals.length, 1);
		const usage = signals[0];
		assert.ok(usage.kind === 'action' && usage.action.type === ActionType.ChatUsage);
		assert.strictEqual(usage.action.usage.model, undefined);
	});

	test('result drains pending tool_use entries that never received a tool_result and warns once per orphan', () => {
		const log = new CapturingLogService();
		const state = new ClaudeMapperState();

		const TOOL_USE_ID = 'toolu_orphan_1';

		// Open a tool_use block that will never be paired with a tool_result.
		mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeContentBlockStartToolUse(0, TOOL_USE_ID, 'Read')),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);

		// Turn ends with no tool_result for the tool_use.
		const resultSignals = mapSDKMessageToAgentSignals(
			makeResultSuccess(SESSION_ID),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);

		assert.strictEqual(resultSignals.length, 1);
		assert.strictEqual(log.warns.length, 1);
		assert.ok(log.warns[0].includes(TOOL_USE_ID), `expected warn to mention orphan id, got: ${log.warns[0]}`);
		assert.ok(log.warns[0].includes('Read'), `expected warn to mention tool name, got: ${log.warns[0]}`);

		// A late-arriving tool_result for the orphan must now be treated
		// as unknown — proving the cross-message state was actually cleared.
		const lateSignals = mapSDKMessageToAgentSignals(
			makeUserToolResultMessage(SESSION_ID, TOOL_USE_ID, 'late content'),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);

		assert.deepStrictEqual(lateSignals, []);
		assert.strictEqual(log.warns.length, 2);
		assert.ok(log.warns[1].includes(`tool_result for unknown tool_use_id ${TOOL_USE_ID}`));
	});


	test('message_stop and unknown stream events emit nothing', () => {
		const log = new NullLogService();
		const state = new ClaudeMapperState();


		const stop = mapSDKMessageToAgentSignals(
			makeStreamEvent(SESSION_ID, makeMessageStop()),
			SESSION,
			TURN_ID,
			state,
			log,
			r(),
		);
		assert.deepStrictEqual(stop, []);
	});

	test('multi-block ordering: text @0 then thinking @1 keep distinct part ids and route deltas correctly', () => {
		const log = new NullLogService();
		const state = new ClaudeMapperState();
		const resolver = r();

		const text0 = mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartText(0)), SESSION, TURN_ID, state, log, resolver);
		const think1 = mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartThinking(1)), SESSION, TURN_ID, state, log, resolver);

		const text0Start = text0[0];
		const think1Start = think1[0];
		assert.ok(text0Start.kind === 'action' && text0Start.action.type === ActionType.ChatResponsePart);
		assert.ok(think1Start.kind === 'action' && think1Start.action.type === ActionType.ChatResponsePart);
		assert.strictEqual(text0Start.action.part.kind, ResponsePartKind.Markdown);
		assert.strictEqual(think1Start.action.part.kind, ResponsePartKind.Reasoning);
		const textPartId = text0Start.action.part.id;
		const thinkPartId = think1Start.action.part.id;
		assert.notStrictEqual(textPartId, thinkPartId);

		const dText = mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeTextDelta(0, 'A')), SESSION, TURN_ID, state, log, resolver);
		const dThink = mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeThinkingDelta(1, 'B')), SESSION, TURN_ID, state, log, resolver);

		assert.ok(dText[0].kind === 'action' && dText[0].action.type === ActionType.ChatDelta);
		assert.strictEqual(dText[0].action.partId, textPartId);
		assert.ok(dThink[0].kind === 'action' && dThink[0].action.type === ActionType.ChatReasoning);
		assert.strictEqual(dThink[0].action.partId, thinkPartId);
	});

	test('two SDK messages within one turn at the same content-block index produce distinct part ids', () => {
		// Regression: pre-tool message had thinking@0; post-tool-result
		// message has text@0. Same turnId, same content-block index.
		// The Anthropic SDK resets `event.index` on each message_start,
		// so the part id must include the SDK message id to avoid
		// collision with the earlier Reasoning part (which would cause
		// the reducer to drop the new Markdown part as a duplicate).
		const log = new NullLogService();
		const state = new ClaudeMapperState();
		const resolver = r();

		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeMessageStart('msg_a')), SESSION, TURN_ID, state, log, resolver);
		const thinkStart = mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartThinking(0)), SESSION, TURN_ID, state, log, resolver);
		const thinkDelta = mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeThinkingDelta(0, 'plan')), SESSION, TURN_ID, state, log, resolver);

		mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeMessageStart('msg_b')), SESSION, TURN_ID, state, log, resolver);
		const textStart = mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeContentBlockStartText(0)), SESSION, TURN_ID, state, log, resolver);
		const textDelta = mapSDKMessageToAgentSignals(makeStreamEvent(SESSION_ID, makeTextDelta(0, 'done')), SESSION, TURN_ID, state, log, resolver);

		const thinkStartSignal = thinkStart[0];
		const textStartSignal = textStart[0];
		assert.ok(thinkStartSignal.kind === 'action' && thinkStartSignal.action.type === ActionType.ChatResponsePart);
		assert.ok(textStartSignal.kind === 'action' && textStartSignal.action.type === ActionType.ChatResponsePart);
		assert.strictEqual(thinkStartSignal.action.part.kind, ResponsePartKind.Reasoning);
		assert.strictEqual(textStartSignal.action.part.kind, ResponsePartKind.Markdown);
		const thinkPartId = thinkStartSignal.action.part.id;
		const textPartId = textStartSignal.action.part.id;
		assert.notStrictEqual(thinkPartId, textPartId, 'text@0 in second message must not collide with thinking@0 in first message');

		const thinkDeltaSignal = thinkDelta[0];
		const textDeltaSignal = textDelta[0];
		assert.ok(thinkDeltaSignal.kind === 'action' && thinkDeltaSignal.action.type === ActionType.ChatReasoning);
		assert.strictEqual(thinkDeltaSignal.action.partId, thinkPartId);
		assert.ok(textDeltaSignal.kind === 'action' && textDeltaSignal.action.type === ActionType.ChatDelta);
		assert.strictEqual(textDeltaSignal.action.partId, textPartId);
	});
});
