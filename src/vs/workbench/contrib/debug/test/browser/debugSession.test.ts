/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { DebugSession, ThreadStatusScheduler } from '../../browser/debugSession.js';
import { RawDebugSession } from '../../browser/rawDebugSession.js';
import { MockDebugAdapter } from '../common/mockDebug.js';
import { DebugCompoundRoot } from '../../common/debugCompoundRoot.js';
import { ExceptionBreakpoint } from '../../common/debugModel.js';
import { IDebugService, IStackFrame, IThread, IViewModel } from '../../common/debug.js';
import { Source } from '../../common/debugSource.js';
import { LiveTestResult } from '../../../testing/common/testResult.js';
import { ITestResultService } from '../../../testing/common/testResultService.js';
import { createTestSession } from './callStack.test.js';
import { createMockDebugModel } from './mockDebugModel.js';


suite('DebugSession - ThreadStatusScheduler', () => {
	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	test('cancel base case', async () => {
		const scheduler = ds.add(new ThreadStatusScheduler());

		await scheduler.run(Promise.resolve([1]), async (threadId, token) => {
			assert.strictEqual(threadId, 1);
			assert.strictEqual(token.isCancellationRequested, false);
			scheduler.cancel([1]);
			assert.strictEqual(token.isCancellationRequested, true);
		});
	});

	test('cancel global', async () => {
		const scheduler = ds.add(new ThreadStatusScheduler());

		await scheduler.run(Promise.resolve([1]), async (threadId, token) => {
			assert.strictEqual(threadId, 1);
			assert.strictEqual(token.isCancellationRequested, false);
			scheduler.cancel(undefined);
			assert.strictEqual(token.isCancellationRequested, true);
		});
	});

	test('cancels when new work comes in', async () => {
		const scheduler = ds.add(new ThreadStatusScheduler());
		let innerCalled = false;

		await scheduler.run(Promise.resolve([1]), async (threadId, token1) => {
			assert.strictEqual(threadId, 1);
			assert.strictEqual(token1.isCancellationRequested, false);
			await scheduler.run(Promise.resolve([1]), async (_threadId, token2) => {
				innerCalled = true;
				assert.strictEqual(token1.isCancellationRequested, true);
				assert.strictEqual(token2.isCancellationRequested, false);
			});
		});

		assert.strictEqual(innerCalled, true);
	});

	test('cancels slower lookups when new lookup is made', async () => {
		const scheduler = ds.add(new ThreadStatusScheduler());
		const innerCalled1: number[] = [];
		const innerCalled2: number[] = [];

		await Promise.all([
			scheduler.run(Promise.resolve().then(() => { }).then(() => [1, 3]), async threadId => {
				innerCalled1.push(threadId);
			}),
			scheduler.run(Promise.resolve([1, 2]), async threadId => {
				innerCalled2.push(threadId);
			})
		]);

		assert.deepEqual(innerCalled1, [3]);
		assert.deepEqual(innerCalled2, [1, 2]);
	});

	test('allows work with other IDs', async () => {
		const scheduler = ds.add(new ThreadStatusScheduler());
		let innerCalled = false;

		await scheduler.run(Promise.resolve([1]), async (threadId, token1) => {
			assert.strictEqual(threadId, 1);
			assert.strictEqual(token1.isCancellationRequested, false);
			await scheduler.run(Promise.resolve([2]), async (_threadId, token2) => {
				innerCalled = true;
				assert.strictEqual(token1.isCancellationRequested, false);
				assert.strictEqual(token2.isCancellationRequested, false);
			});
		});

		assert.strictEqual(innerCalled, true);
	});

	test('cancels when called during reslution', async () => {
		const scheduler = ds.add(new ThreadStatusScheduler());
		let innerCalled = false;

		await scheduler.run(Promise.resolve().then(() => scheduler.cancel([1])).then(() => [1]), async () => {
			innerCalled = true;
		});

		assert.strictEqual(innerCalled, false);
	});

	test('global cancels when called during reslution', async () => {
		const scheduler = ds.add(new ThreadStatusScheduler());
		let innerCalled = false;

		await scheduler.run(Promise.resolve().then(() => scheduler.cancel(undefined)).then(() => [1]), async () => {
			innerCalled = true;
		});

		assert.strictEqual(innerCalled, false);
	});
});


suite('DebugSession - continued events', () => {
	let session: DebugSession | undefined;

	teardown(async () => {
		await session?.disconnect();
		session = undefined;
	});

	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	function createSession(onRestartRequest?: (adapter: MockDebugAdapter, request: DebugProtocol.Request) => void) {
		const model = createMockDebugModel(ds);
		session = ds.add(createTestSession(model));
		model.addSession(session);
		const adapter = ds.add(new class extends MockDebugAdapter {
			override sendMessage(message: DebugProtocol.ProtocolMessage): void {
				if (message.type === 'request') {
					const request = message as DebugProtocol.Request;
					if (request.command === 'restart' && onRestartRequest) {
						onRestartRequest(this, request);
						return;
					}
					if (request.command === 'threads') {
						this.sendResponseBody(request, { threads: [{ id: 1, name: 'first' }, { id: 2, name: 'second' }] });
						return;
					}
					if (request.command === 'stackTrace') {
						this.sendResponseBody(request, { stackFrames: [], totalFrames: 0 });
						return;
					}
				}
				super.sendMessage(message);
			}
		});
		const raw = ds.add(new RawDebugSession(adapter, undefined!, '', '', undefined!, undefined!, undefined!, undefined!));
		session.initializeForTest(raw);
		return { session, adapter };
	}

	function createControlledSession() {
		const model = createMockDebugModel(ds);
		const testSession = ds.add(createTestSession(model));
		model.addSession(testSession);
		const requests: DebugProtocol.Request[] = [];
		const onRequest = ds.add(new Emitter<void>());
		const adapter = ds.add(new class extends MockDebugAdapter {
			override sendMessage(message: DebugProtocol.ProtocolMessage): void {
				const request = message as DebugProtocol.Request;
				if (request.command === 'threads' || request.command === 'stackTrace') {
					requests.push(request);
					onRequest.fire();
				} else {
					super.sendMessage(message);
				}
			}
		});
		testSession.initializeForTest(ds.add(new RawDebugSession(adapter, undefined!, '', '', undefined!, undefined!, undefined!, undefined!)));
		const nextRequest = async (command: string) => {
			while (!requests.some(request => request.command === command)) {
				await Event.toPromise(onRequest.event);
			}
			return requests.splice(requests.findIndex(request => request.command === command), 1)[0];
		};
		session = testSession;
		return { session: testSession, model, adapter, nextRequest, threads: { threads: [{ id: 1, name: 'first' }, { id: 2, name: 'second' }] } };
	}

	test('does not refocus after an explicit source-less frame selection during delayed stack loading', async () => {
		const model = createMockDebugModel(ds);
		let focusedStackFrame: IStackFrame | undefined;
		let focusedThread: IThread | undefined;
		let focusCalls = 0;
		const initialFocus = new DeferredPromise<void>();
		const viewModel = upcastPartial<IViewModel>({
			get focusedStackFrame() { return focusedStackFrame; },
			get focusedThread() { return focusedThread; },
		});
		const debugService = upcastPartial<IDebugService>({
			getViewModel: () => viewModel,
			focusStackFrame: async (_stackFrame, thread) => {
				focusCalls++;
				focusedThread = thread;
				focusedStackFrame = thread?.getTopStackFrame();
				if (focusCalls === 1) {
					initialFocus.complete();
				}
			},
		});
		session = ds.add(createTestSession(model, 'mockSession', undefined, undefined, debugService));
		model.addSession(session);
		const stackTraceRequests: DebugProtocol.Request[] = [];
		const onStackTraceRequest = ds.add(new Emitter<void>());
		const adapter = ds.add(new class extends MockDebugAdapter {
			override sendMessage(message: DebugProtocol.ProtocolMessage): void {
				if (message.type === 'request') {
					const request = message as DebugProtocol.Request;
					if (request.command === 'threads') {
						this.sendResponseBody(request, { threads: [{ id: 1, name: 'first' }, { id: 2, name: 'second' }] });
						return;
					}
					if (request.command === 'stackTrace') {
						stackTraceRequests.push(request);
						onStackTraceRequest.fire();
						return;
					}
				}
				super.sendMessage(message);
			}
		});
		const raw = ds.add(new RawDebugSession(adapter, undefined!, '', '', undefined!, undefined!, undefined!, undefined!));
		session.initializeForTest(raw);
		adapter.sendEventBody('capabilities', { capabilities: { supportsDelayedStackTraceLoading: true, supportsDisassembleRequest: true } });
		adapter.sendEventBody('stopped', { reason: 'pause', threadId: 1, allThreadsStopped: true });

		const nextStackTraceRequest = async () => {
			while (!stackTraceRequests.length) {
				await Event.toPromise(onStackTraceRequest.event);
			}
			return stackTraceRequests.shift()!;
		};
		adapter.sendResponseBody(await nextStackTraceRequest(), {
			stackFrames: [{ id: 1, name: 'address', line: 1, column: 1, instructionPointerReference: '0x1000' }],
			totalFrames: 2,
		});
		await initialFocus.p;
		await Promise.resolve();

		const selectedThread = session.getThread(2)!;
		const explicitStackFrame = upcastPartial<IStackFrame>({
			thread: selectedThread,
			source: upcastPartial<Source>({ available: false }),
		});
		focusedThread = selectedThread;
		focusedStackFrame = explicitStackFrame;

		const stopped = Event.toPromise(session.onDidChangeState);
		adapter.sendResponseBody(await nextStackTraceRequest(), {
			stackFrames: [{ id: 2, name: 'caller', line: 2, column: 1, source: { name: 'main.c', path: '/workspace/main.c' } }],
			totalFrames: 2,
		});
		await stopped;

		assert.deepStrictEqual([focusCalls, focusedStackFrame], [1, explicitStackFrame]);
	});

	for (const allThreadsContinued of [false, true]) {
		test(`preserves a newer stop during ${allThreadsContinued ? 'all-thread' : 'single-thread'} continued cleanup`, async () => {
			const { session, adapter } = createSession();
			const initiallyStopped = Event.toPromise(session.onDidChangeState);
			adapter.sendEventBody('stopped', { reason: 'step', threadId: 1 });
			await initiallyStopped;
			assert.strictEqual(session.getStoppedDetails()?.reason, 'step');

			const stoppedAgain = Event.toPromise(Event.filter(session.onDidChangeState, () => session.getThread(1)?.stopped === true));
			// Adjacent adapter events are dispatched before continued cleanup resumes.
			adapter.sendEventBody('continued', { threadId: 1, allThreadsContinued });
			adapter.sendEventBody('stopped', { reason: 'breakpoint', threadId: 1 });
			await stoppedAgain;

			assert.deepStrictEqual(session.getStoppedDetails(), { reason: 'breakpoint', threadId: 1, totalFrames: 0 });
		});

		test(`clears an earlier stop on ${allThreadsContinued ? 'all-thread' : 'single-thread'} continuation`, async () => {
			const { session, adapter } = createSession();
			const stopped = Event.toPromise(session.onDidChangeState);
			adapter.sendEventBody('stopped', { reason: 'step', threadId: 1 });
			await stopped;

			const continued = Event.toPromise(session.onDidChangeState);
			adapter.sendEventBody('continued', { threadId: 1, allThreadsContinued });
			await continued;

			assert.strictEqual(session.getStoppedDetails(), undefined);
			assert.strictEqual(session.getThread(1)?.stopped, false);
		});
	}

	test('preserves a stopped thread when another thread continues', async () => {
		const { session, adapter } = createSession();
		const stopped = Event.toPromise(session.onDidChangeState);
		adapter.sendEventBody('stopped', { reason: 'breakpoint', threadId: 2 });
		await stopped;

		const continued = Event.toPromise(session.onDidChangeState);
		adapter.sendEventBody('continued', { threadId: 1, allThreadsContinued: false });
		await continued;

		assert.deepStrictEqual(session.getStoppedDetails(), { reason: 'breakpoint', threadId: 2, totalFrames: 0 });
		assert.strictEqual(session.getThread(2)?.stopped, true);
	});

	test('a late threads response for a superseded stop keeps the newer call stack', async () => {
		const { session, adapter, nextRequest } = createControlledSession();
		const threads = { threads: [{ id: 1, name: 'main' }] };

		adapter.sendEventBody('stopped', { reason: 'step', threadId: 1, allThreadsStopped: true, preserveFocusHint: true });
		const staleThreads = await nextRequest('threads');
		adapter.sendEventBody('stopped', { reason: 'step', threadId: 1, allThreadsStopped: true, preserveFocusHint: true });
		adapter.sendResponseBody(await nextRequest('threads'), threads);
		const stackTrace = await nextRequest('stackTrace');
		// the first stop's threads response arrives while the second stop is loading its call stack
		adapter.sendResponseBody(staleThreads, threads);
		const stopped = Event.toPromise(session.onDidChangeState);
		adapter.sendResponseBody(stackTrace, { stackFrames: [{ id: 1, name: 'main', line: 42, column: 1 }], totalFrames: 1 });
		await stopped;

		assert.deepStrictEqual(session.getThread(1)?.getCallStack().map(frame => frame.range.startLineNumber), [42]);
	});

	test('a partial continue retains an all-thread stop for unaffected threads', async () => {
		const { session, model, adapter, nextRequest, threads } = createControlledSession();

		adapter.sendEventBody('stopped', { reason: 'pause', threadId: 1, allThreadsStopped: true });
		const stoppedThreads = await nextRequest('threads');

		const continued = Event.toPromise(Event.filter(session.onDidChangeState, () => session.getThread(1)?.stopped === false));
		adapter.sendEventBody('continued', { threadId: 1, allThreadsContinued: false });
		adapter.sendResponseBody(await nextRequest('threads'), threads);
		await continued;

		const updated = Event.toPromise(model.onDidChangeCallStack);
		adapter.sendResponseBody(stoppedThreads, threads);
		await updated;

		assert.deepStrictEqual(session.getAllThreads().map(thread => [thread.threadId, thread.stopped]), [[1, false], [2, true]]);
	});

	test('a later all-thread stop preserves earlier exception details on another thread', async () => {
		const { session, adapter, nextRequest, threads } = createControlledSession();

		adapter.sendEventBody('stopped', { reason: 'exception', text: 'first exception', threadId: 1, allThreadsStopped: true });
		const exceptionThreads = await nextRequest('threads');
		adapter.sendEventBody('stopped', { reason: 'breakpoint', threadId: 2, allThreadsStopped: true });
		adapter.sendResponseBody(await nextRequest('threads'), threads);
		const secondStackTrace = await nextRequest('stackTrace');
		adapter.sendResponseBody(secondStackTrace, { stackFrames: [], totalFrames: 0 });

		adapter.sendResponseBody(exceptionThreads, threads);
		await nextRequest('stackTrace');

		assert.deepStrictEqual(session.getThread(1)?.stoppedDetails, { reason: 'exception', text: 'first exception', threadId: 1, allThreadsStopped: true });
	});

	test('clears a stop without a thread ID when all threads continue', async () => {
		const { session, adapter } = createSession();
		const stopped = Event.toPromise(session.onDidChangeState);
		adapter.sendEventBody('stopped', { reason: 'pause', allThreadsStopped: true });
		await stopped;

		const continued = Event.toPromise(Event.filter(session.onDidChangeState, () => session.getAllThreads().every(thread => !thread.stopped)));
		adapter.sendEventBody('continued', { threadId: 1 });
		await continued;

		assert.strictEqual(session.getStoppedDetails(), undefined);
	});

	test('clears the stopped state when restarted with a restart request', async () => {
		const { session, adapter } = createSession();
		adapter.sendEventBody('capabilities', { capabilities: { supportsRestartRequest: true } });
		const stopped = Event.toPromise(session.onDidChangeState);
		adapter.sendEventBody('stopped', { reason: 'breakpoint', threadId: 1 });
		await stopped;
		const threads = session.getAllThreads();
		const thread = session.getThread(1);

		await session.restart();

		assert.deepStrictEqual([session.getStoppedDetails(), session.getAllThreads(), session.getAllThreads().map(thread => thread.stopped)], [undefined, threads, [false, false]]);
		assert.strictEqual(session.getThread(1), thread);
	});

	test('preserves the stopped state when the restart request fails', async () => {
		const { session, adapter } = createSession((adapter, request) => {
			const response: DebugProtocol.Response = {
				seq: 0,
				type: 'response',
				request_seq: request.seq,
				command: request.command,
				success: false,
				message: 'restart failed'
			};
			adapter.acceptMessage(response);
		});
		adapter.sendEventBody('capabilities', { capabilities: { supportsRestartRequest: true } });
		const stopped = Event.toPromise(session.onDidChangeState);
		adapter.sendEventBody('stopped', { reason: 'breakpoint', threadId: 1 });
		await stopped;

		await assert.rejects(session.restart(), /restart failed/);

		assert.deepStrictEqual([session.getStoppedDetails()?.reason, session.getThread(1)?.stopped], ['breakpoint', true]);
	});
});

suite('DebugSession - value format', () => {
	let session: DebugSession | undefined;

	teardown(async () => {
		await session?.disconnect();
		session = undefined;
	});

	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	test('preserves hexadecimal format when editing values', async () => {
		const model = createMockDebugModel(ds);
		session = ds.add(createTestSession(model, 'mockSession', undefined, { hex: true }));
		const adapter = ds.add(new class extends MockDebugAdapter {
			readonly requests: DebugProtocol.Request[] = [];

			override sendMessage(message: DebugProtocol.ProtocolMessage): void {
				if (message.type === 'request') {
					this.requests.push(message as DebugProtocol.Request);
				}
				super.sendMessage(message);
			}
		});
		const raw = ds.add(new RawDebugSession(adapter, undefined!, '', '', undefined!, undefined!, undefined!, undefined!));
		raw.capabilities.supportsValueFormattingOptions = true;
		raw.capabilities.supportsSetVariable = true;
		raw.capabilities.supportsSetExpression = true;
		session.initializeForTest(raw);

		await session.setVariable(1, 'value', '2');
		await session.setExpression(0, 'value', '2');

		assert.deepStrictEqual(adapter.requests.map(({ command, arguments: args }) => ({ command, args })), [
			{ command: 'setVariable', args: { variablesReference: 1, name: 'value', value: '2', format: { hex: true } } },
			{ command: 'setExpression', args: { expression: 'value', value: '2', frameId: 0, format: { hex: true } } },
		]);
	});
});

suite('DebugSession - exception breakpoints', () => {
	let session: DebugSession | undefined;

	teardown(async () => {
		await session?.disconnect();
		session = undefined;
	});

	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	async function createSession() {
		const model = createMockDebugModel(ds);
		session = ds.add(createTestSession(model));
		model.addSession(session);
		const exceptionFilterOptions: DebugProtocol.ExceptionFilterOptions[][] = [];
		const adapter = ds.add(new class extends MockDebugAdapter {
			override sendMessage(message: DebugProtocol.ProtocolMessage): void {
				if (message.type === 'request') {
					const request = message as DebugProtocol.Request;
					if (request.command === 'setExceptionBreakpoints') {
						exceptionFilterOptions.push((request.arguments as DebugProtocol.SetExceptionBreakpointsArguments).filterOptions ?? []);
					}
				}
				super.sendMessage(message);
			}
		});
		const raw = ds.add(new RawDebugSession(adapter, undefined!, '', '', undefined!, undefined!, undefined!, undefined!));
		const initialized = Event.toPromise(raw.onDidInitialize);
		adapter.sendEventBody('capabilities', { capabilities: { supportsExceptionFilterOptions: true } });
		adapter.sendEventBody('initialized', {});
		await initialized;
		session.initializeForTest(raw);
		return { session, exceptionFilterOptions };
	}

	test('sends the condition and mode of exception breakpoints', async () => {
		const { session, exceptionFilterOptions } = await createSession();
		const options = { label: 'Label', supportsCondition: true, enabled: true, description: undefined, conditionDescription: undefined };

		await session.sendExceptionBreakpoints([
			new ExceptionBreakpoint({ ...options, filter: 'plain' }),
			new ExceptionBreakpoint({ ...options, filter: 'conditional', condition: 'x > 1' }),
			new ExceptionBreakpoint({ ...options, filter: 'moded', mode: 'userUnhandled' }),
			new ExceptionBreakpoint({ ...options, filter: 'both', condition: 'y', mode: 'always' }),
		]);

		assert.deepStrictEqual(exceptionFilterOptions, [[
			{ filterId: 'plain' },
			{ filterId: 'conditional', condition: 'x > 1' },
			{ filterId: 'moded', mode: 'userUnhandled' },
			{ filterId: 'both', condition: 'y', mode: 'always' },
		]]);
	});
});

suite('DebugSession - terminate', () => {
	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	async function terminateAndGetRequests(request: 'launch' | 'attach', capabilities: DebugProtocol.Capabilities) {
		const session = ds.add(createTestSession(createMockDebugModel(ds)));
		session.configuration.request = request;
		const requests: string[] = [];
		const adapter = ds.add(new class extends MockDebugAdapter {
			override sendMessage(message: DebugProtocol.ProtocolMessage): void {
				if (message.type === 'request') {
					requests.push((message as DebugProtocol.Request).command);
				}
				super.sendMessage(message);
			}
		});
		const raw = ds.add(new RawDebugSession(adapter, undefined!, '', '', undefined!, undefined!, undefined!, undefined!));
		const initialized = Event.toPromise(raw.onDidInitialize);
		adapter.sendEventBody('capabilities', { capabilities });
		adapter.sendEventBody('initialized', {});
		await initialized;
		session.initializeForTest(raw);
		await session.terminate();
		await session.disconnect();
		return requests[0];
	}

	test('sends terminate for attach sessions when the adapter supports terminating the debuggee', async () => {
		assert.deepStrictEqual([
			await terminateAndGetRequests('launch', { supportsTerminateRequest: true }),
			await terminateAndGetRequests('attach', { supportsTerminateRequest: true, supportTerminateDebuggee: true }),
			await terminateAndGetRequests('attach', { supportsTerminateRequest: true }),
		], ['terminate', 'terminate', 'disconnect']);
	});
});

suite('DebugSession - correlated test run', () => {
	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	function createSession() {
		const onComplete = ds.add(new Emitter<void>());
		const testRun = { completedAt: undefined as number | undefined, onComplete: onComplete.event };
		const testResultService = upcastPartial<ITestResultService>({ getResult: () => upcastPartial<LiveTestResult>(testRun) });
		const session = ds.add(createTestSession(createMockDebugModel(ds), 'mockSession', { testRun: { runId: 'run', taskId: 'task' } }, undefined, undefined, testResultService));
		let adapterEnds = 0;
		ds.add(session.onDidEndAdapter(() => adapterEnds++));

		return {
			session,
			getAdapterEnds: () => adapterEnds,
			startAdapter: () => {
				const adapter = ds.add(new MockDebugAdapter());
				session.initializeForTest(ds.add(new RawDebugSession(adapter, undefined!, '', '', undefined!, undefined!, undefined!, undefined!)));
				return adapter;
			},
			completeTestRun: () => {
				testRun.completedAt = 1;
				onComplete.fire();
			},
		};
	}

	test('does not end the session again when the test run completes after the adapter ended (#350699)', async () => {
		const { session, getAdapterEnds, startAdapter, completeTestRun } = createSession();
		const adapter = startAdapter();
		const ended = Event.toPromise(session.onDidEndAdapter);
		adapter.sendEventBody('terminated', {});
		await ended;
		completeTestRun();

		assert.strictEqual(getAdapterEnds(), 1);
	});

	test('ends the session when the test run completes first', async () => {
		const running = createSession();
		running.startAdapter();
		const ended = Event.toPromise(running.session.onDidEndAdapter);
		running.completeTestRun();
		await ended;

		const notStarted = createSession();
		notStarted.completeTestRun();

		assert.deepStrictEqual([running.getAdapterEnds(), notStarted.getAdapterEnds()], [1, 1]);
	});
});

suite('DebugSession - stopAll compound', () => {
	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	test('disconnect stops the compound unless stopCompound is false', async () => {
		const compoundRoot = new DebugCompoundRoot();
		const session = ds.add(createTestSession(createMockDebugModel(ds), 'mockSession', { compoundRoot }));
		let compoundStops = 0;
		ds.add(compoundRoot.onDidSessionStop(() => compoundStops++));

		await session.disconnect(false, false, false);
		const afterSingle = compoundStops;
		await session.disconnect();

		assert.deepStrictEqual([afterSingle, compoundStops], [0, 1]);
	});
});