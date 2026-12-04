/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IRange, Range } from '../../../../../editor/common/core/range.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { createDebugSessionEntry, createPausedLocationEntry, DebugSessionContextPick } from '../../browser/debugChatIntegration.js';
import { formatDebugSessionSnapshot } from '../../../chat/common/attachments/chatVariableEntries.js';
import { IDebugService, State } from '../../common/debug.js';
import { Scope, StackFrame, Thread, Variable } from '../../common/debugModel.js';
import { Source } from '../../common/debugSource.js';
import { ReplEvaluationInput, ReplOutputElement } from '../../common/replModel.js';
import { createTestSession } from './callStack.test.js';
import { createMockDebugModel, mockUriIdentityService } from './mockDebugModel.js';

suite('Debug - Chat Integration', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createPausedLocation(range: IRange, frameName = 'main') {
		const session = disposables.add(createTestSession(createMockDebugModel(disposables)));
		const thread = new Thread(session, 'mockthread', 1);
		const source = new Source({ name: 'main.c', path: '/src/main.c' }, 'aDebugSessionId', mockUriIdentityService, new NullLogService());
		const entry = createPausedLocationEntry(new StackFrame(thread, 1, source, frameName, 'normal', range, 0, true));
		return { source, value: entry.value, modelDescription: entry.modelDescription };
	}

	test('paused location covers a valid range when the adapter reports an unknown column', () => {
		const empty = createPausedLocation({ startLineNumber: 5, startColumn: 3, endLineNumber: 5, endColumn: 3 });
		// The Debug Adapter Protocol uses 0 for a column that is unknown
		const unknownColumn = createPausedLocation({ startLineNumber: 5, startColumn: 0, endLineNumber: 5, endColumn: 0 });

		assert.deepStrictEqual(
			[empty.value, unknownColumn.value],
			[
				{ uri: empty.source.uri, range: new Range(5, 3, 6, 1) },
				{ uri: unknownColumn.source.uri, range: new Range(5, 1, 6, 1) },
			]
		);
	});

	test('paused location does not point at a line when the adapter reports an unknown line', () => {
		// The Debug Adapter Protocol uses 0 for a line that is unknown
		const unknownLine = createPausedLocation({ startLineNumber: 0, startColumn: 0, endLineNumber: 0, endColumn: 0 });
		const unnamedFrame = createPausedLocation({ startLineNumber: 0, startColumn: 0, endLineNumber: 0, endColumn: 0 }, '');

		assert.deepStrictEqual(
			[
				{ value: unknownLine.value, modelDescription: unknownLine.modelDescription },
				{ value: unnamedFrame.value, modelDescription: unnamedFrame.modelDescription },
			],
			[
				{ value: unknownLine.source.uri, modelDescription: 'The debugger is currently paused somewhere in this file in "main". The debug adapter did not report the line it is paused on.' },
				{ value: unnamedFrame.source.uri, modelDescription: 'The debugger is currently paused somewhere in this file. The debug adapter did not report the line it is paused on.' },
			]
		);
	});

	test('DebugSessionContextPick is enabled for both running and paused sessions', () => {
		const model = createMockDebugModel(disposables);
		const debugService = {
			getModel: () => model,
			getViewModel: () => ({ focusedSession: undefined, focusedStackFrame: undefined }),
		} as unknown as IDebugService;

		const pick = new DebugSessionContextPick(debugService);
		assert.strictEqual(pick.isEnabled(), false);

		const session = disposables.add(createTestSession(model, 'App'));
		session.setConfiguration({ resolved: { type: 'node', name: 'App', request: 'launch' }, unresolved: undefined });
		model.addSession(session);

		assert.strictEqual(pick.isEnabled(), true);
	});

	test('createDebugSessionEntry captures session state, call stack, breakpoints, watches, locals, and console output', async () => {
		const model = createMockDebugModel(disposables);
		const session = disposables.add(createTestSession(model, 'Server'));
		session.setConfiguration({ resolved: { type: 'node', name: 'Server', request: 'launch' }, unresolved: undefined });
		model.addSession(session);
		const otherSession = disposables.add(createTestSession(model, 'Other'));
		otherSession.setConfiguration({ resolved: { type: 'node', name: 'Other', request: 'launch' }, unresolved: undefined });
		model.addSession(otherSession);

		const source = new Source({ name: 'server.ts', path: '/workspace/src/server.ts' }, session.getId(), mockUriIdentityService, new NullLogService());
		const thread = new Thread(session, 'Main Thread', 1);
		thread.stopped = true;
		const frame = new StackFrame(thread, 1, source, 'handleRequest', 'normal', { startLineNumber: 42, startColumn: 5, endLineNumber: 42, endColumn: 20 }, 0, true);
		const localsScope = new Scope(frame, 1, 'Locals', 1, false, 1, 0);
		const localVar = new Variable(session, 1, localsScope, 0, 'statusCode', 'statusCode', '500', 0, 0, undefined, {}, 'number');
		localsScope.getChildren = async () => [localVar];
		const expensiveScope = new Scope(frame, 2, 'Globals', 2, true, 100, 0);
		expensiveScope.getChildren = async () => [new Variable(session, 2, expensiveScope, 0, 'globalThis', 'globalThis', '{...}', 0, 0, undefined, {})];
		frame.getScopes = async () => [localsScope, expensiveScope];
		thread.getCallStack = () => [frame];
		session.getAllThreads = () => [thread];
		session.getStoppedDetails = () => ({ reason: 'exception', description: 'Paused on exception', text: 'TypeError: boom' });
		Object.defineProperty(session, 'state', { value: State.Stopped });
		session.appendToRepl({ output: 'Listening on :3000\n', sev: 1 });
		session.appendToRepl({ output: 'Unhandled error: boom\n', sev: 3 });

		const bpUri = URI.file('/workspace/src/server.ts');
		model.addBreakpoints(bpUri, [{ lineNumber: 42, enabled: true, condition: 'statusCode >= 500' }]);
		model.addWatchExpression('req.url');

		const debugService = {
			getModel: () => model,
			getViewModel: () => ({ focusedSession: otherSession, focusedThread: undefined, focusedStackFrame: undefined }),
		} as unknown as IDebugService;

		const entry = await createDebugSessionEntry(session, debugService);
		assert.deepStrictEqual({
			kind: entry.kind,
			debugSessionId: entry.debugSessionId,
			sessionName: entry.sessionName,
			sessionType: entry.sessionType,
			sessionState: entry.sessionState,
			requestType: entry.requestType,
			stoppedDetails: entry.stoppedDetails,
			callStack: entry.callStack?.map(f => ({ threadName: f.threadName, frameName: f.frameName, uri: f.uri?.toString(), line: f.line, column: f.column })),
			breakpoints: entry.breakpoints?.map(bp => ({ uri: bp.uri.toString(), line: bp.line, enabled: bp.enabled, condition: bp.condition })),
			watches: entry.watches,
			watchValueIncluded: entry.value.includes('req.url:'),
			scopes: entry.scopes,
			hasConsoleOutput: !!entry.consoleOutput && entry.consoleOutput.includes('Listening on :3000') && entry.consoleOutput.includes('Unhandled error: boom'),
		}, {
			kind: 'debugSession',
			debugSessionId: session.getId(),
			sessionName: 'Server',
			sessionType: 'node',
			sessionState: 'stopped',
			requestType: 'launch',
			stoppedDetails: { reason: 'exception', description: 'Paused on exception', text: 'TypeError: boom' },
			callStack: [{ threadName: 'Main Thread', frameName: 'handleRequest', uri: source.uri.toString(), line: 42, column: 5 }],
			breakpoints: [{ uri: bpUri.toString(), line: 42, enabled: true, condition: 'statusCode >= 500' }],
			watches: [{ name: 'req.url' }],
			watchValueIncluded: false,
			scopes: [{ name: 'Locals', variables: [{ name: 'statusCode', value: '500', type: 'number' }] }],
			hasConsoleOutput: true,
		});
	});

	test('debug console snapshot excludes expressions entered by the user', async () => {
		const model = createMockDebugModel(disposables);
		const session = disposables.add(createTestSession(model, 'App'));
		session.setConfiguration({ resolved: { type: 'node', name: 'App', request: 'launch' }, unresolved: undefined });
		model.addSession(session);
		session.appendToRepl({ output: 'Server started\n', sev: 1 });
		const outputElements = session.getReplElements();
		session.getReplElements = () => [...outputElements, new ReplEvaluationInput('process.env.API_TOKEN')];

		const debugService = {
			getModel: () => model,
			getViewModel: () => ({ focusedSession: session, focusedThread: undefined, focusedStackFrame: undefined }),
		} as unknown as IDebugService;

		const entry = await createDebugSessionEntry(session, debugService);
		assert.deepStrictEqual(entry.consoleOutput, 'Server started');
	});

	test('debug console snapshot records repetitions without expanding them', async () => {
		const model = createMockDebugModel(disposables);
		const session = disposables.add(createTestSession(model, 'App'));
		session.setConfiguration({ resolved: { type: 'node', name: 'App', request: 'launch' }, unresolved: undefined });
		model.addSession(session);
		session.appendToRepl({ output: 'Repeated output\n', sev: 1 });
		const output = session.getReplElements()[0];
		assert.ok(output instanceof ReplOutputElement);
		output.count = 1_000_000_000;

		const debugService = {
			getModel: () => model,
			getViewModel: () => ({ focusedSession: session, focusedThread: undefined, focusedStackFrame: undefined }),
		} as unknown as IDebugService;

		const entry = await createDebugSessionEntry(session, debugService);
		assert.strictEqual(entry.consoleOutput, 'Repeated output (repeated 1000000000 times)');
	});

	test('debug session snapshot caps the total formatted content', () => {
		const longValue = 'x'.repeat(4_000);
		const summary = formatDebugSessionSnapshot({
			debugSessionId: 'session',
			sessionName: 'Large snapshot',
			sessionType: 'mock',
			sessionState: 'stopped',
			scopes: Array.from({ length: 10 }, (_, scopeIndex) => ({
				name: `Scope ${scopeIndex}`,
				variables: Array.from({ length: 50 }, (_, variableIndex) => ({
					name: `variable${variableIndex}`,
					value: longValue,
				})),
			})),
		});

		assert.ok(summary.length <= 32_000);
		assert.ok(!summary.includes(longValue));
		assert.ok(summary.endsWith('…'));
	});
});
