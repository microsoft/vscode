/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { mockObject, upcastDeepPartial, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IDebugSession, IInstructionBreakpoint, IStackFrame } from '../../common/debug.js';
import { DebugModel, ExceptionBreakpoint, ExpressionContainer, FunctionBreakpoint, Thread, Variable } from '../../common/debugModel.js';
import { Source } from '../../common/debugSource.js';
import { MockDebugStorage } from './mockDebug.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';

suite('DebugModel', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	suite('Lazy variables', () => {
		function createVariable(variables: IDebugSession['variables']) {
			const session = upcastPartial<IDebugSession>({ variables });
			const parent = new ExpressionContainer(session, 1, 1, 'parent');
			return new Variable(session, 1, parent, 2, 'lazyThrow', undefined, '<lazy>', 0, 0, undefined, { lazy: true });
		}

		test('displays a lazy Variables error and permits retry', async () => {
			let fail = true;
			const variable = createVariable(async () => {
				if (fail) {
					throw new Error('Cannot evaluate variable');
				}
				return { seq: 1, type: 'response', request_seq: 1, success: true, command: 'variables', body: { variables: [{ name: 'resolved', value: '42', variablesReference: 0 }] } };
			});
			ExpressionContainer.allValues.set(variable.getId(), variable.value);
			variable.valueChanged = false;
			await variable.evaluateLazy();
			assert.deepStrictEqual({ value: variable.value, failed: variable.lazyEvaluationFailed, reference: variable.reference, lazy: variable.presentationHint?.lazy, valueChanged: variable.valueChanged, trackedValue: ExpressionContainer.allValues.get(variable.getId()) }, { value: 'Cannot evaluate variable', failed: true, reference: 2, lazy: true, valueChanged: false, trackedValue: '<lazy>' });
			fail = false;
			await variable.evaluateLazy();
			assert.deepStrictEqual({ value: variable.value, failed: variable.lazyEvaluationFailed, reference: variable.reference, lazy: variable.presentationHint?.lazy, valueChanged: variable.valueChanged, trackedValue: ExpressionContainer.allValues.get(variable.getId()) }, { value: '42', failed: false, reference: 0, lazy: undefined, valueChanged: false, trackedValue: '<lazy>' });
		});

		for (const staleFailure of [true, false]) {
			test(`ignores stale lazy evaluation completions (stale failure: ${staleFailure})`, async () => {
				const requests = [new DeferredPromise<DebugProtocol.VariablesResponse>(), new DeferredPromise<DebugProtocol.VariablesResponse>()];
				let request = 0;
				const variable = createVariable(() => requests[request++].p);
				const first = variable.evaluateLazy();
				const second = variable.evaluateLazy();
				const response: DebugProtocol.VariablesResponse = { seq: 1, type: 'response', request_seq: 1, success: true, command: 'variables', body: { variables: [{ name: 'resolved', value: '42', variablesReference: 0 }] } };
				if (staleFailure) {
					await requests[1].complete(response);
				} else {
					await requests[1].error(new Error('Current failure'));
				}
				await second;
				if (staleFailure) {
					await requests[0].error(new Error('Stale failure'));
				} else {
					await requests[0].complete(response);
				}
				await first;
				assert.deepStrictEqual({ value: variable.value, reference: variable.reference, lazy: variable.presentationHint?.lazy }, staleFailure ? { value: '42', reference: 0, lazy: undefined } : { value: 'Current failure', reference: 2, lazy: true });
			});
		}

		test('preserves sibling variables when automatic lazy expansion fails', async () => {
			const session = upcastPartial<IDebugSession>({
				autoExpandLazyVariables: true,
				variables: async reference => {
					if (reference === 2) {
						throw new Error('Cannot evaluate variable');
					}
					return { seq: 1, type: 'response', request_seq: 1, success: true, command: 'variables', body: { variables: [{ name: 'lazy', value: '<lazy>', variablesReference: 2, presentationHint: { lazy: true } }, { name: 'sibling', value: '42', variablesReference: 0 }] } };
				}
			});
			const parent = new ExpressionContainer(session, 1, 1, 'parent');
			assert.deepStrictEqual((await parent.getChildren()).map(v => [v.name, v.value]), [['lazy', 'Cannot evaluate variable'], ['sibling', '42']]);
		});

		test('does not replace a value when the lazy response has no variable', async () => {
			const variable = createVariable(async () => ({ seq: 1, type: 'response', request_seq: 1, success: true, command: 'variables', body: { variables: [] } }));
			await variable.evaluateLazy();
			assert.strictEqual(variable.value, '<lazy>');
		});
	});

	suite('FunctionBreakpoint', () => {
		test('Id is saved', () => {
			const fbp = new FunctionBreakpoint({ name: 'function', enabled: true, hitCondition: 'hit condition', condition: 'condition', logMessage: 'log message' });
			const strigified = JSON.stringify(fbp);
			const parsed = JSON.parse(strigified);
			assert.equal(parsed.id, fbp.getId());
		});
	});

	suite('InstructionBreakpoint', () => {
		function createModel(disposable: DisposableStore): DebugModel {
			const storage = disposable.add(new TestStorageService());
			const model = new DebugModel(
				disposable.add(new MockDebugStorage(storage)),
				upcastPartial<ITextFileService>({ isDirty: (_: unknown) => false }),
				undefined!,
				new NullLogService()
			);
			disposable.add(model);
			return model;
		}

		// Regression test for microsoft/vscode#289678: if the debug adapter hands
		// out a new `instructionReference` for the same memory location (e.g.
		// after a symbol reload or certain stepping operations), removal by
		// reference+offset must still succeed when the caller supplies the
		// resolved address.
		test('removeInstructionBreakpoints prefers address match when instructionReference has changed', () => {
			const disposable = store.add(new DisposableStore());
			const model = createModel(disposable);
			const address = BigInt(0x1000);
			model.addInstructionBreakpoint({
				instructionReference: 'oldRef',
				offset: 0,
				address,
				canPersist: false,
				enabled: true,
				hitCondition: undefined,
				condition: undefined,
				logMessage: undefined,
			});

			assert.strictEqual(model.getInstructionBreakpoints().length, 1);

			// Simulate the disassembly view asking for removal after the
			// debug adapter handed out a new instruction reference.
			model.removeInstructionBreakpoints('newRef', 0, address);

			assert.strictEqual(model.getInstructionBreakpoints().length, 0);
		});

		test('removeInstructionBreakpoints falls back to instructionReference+offset when address not supplied', () => {
			const disposable = store.add(new DisposableStore());
			const model = createModel(disposable);
			model.addInstructionBreakpoint({
				instructionReference: 'ref',
				offset: 4,
				address: BigInt(0x2000),
				canPersist: false,
				enabled: true,
				hitCondition: undefined,
				condition: undefined,
				logMessage: undefined,
			});

			// Non-matching reference leaves the breakpoint in place.
			model.removeInstructionBreakpoints('other', 4);
			assert.strictEqual(model.getInstructionBreakpoints().length, 1);

			// Matching reference+offset removes it.
			model.removeInstructionBreakpoints('ref', 4);
			assert.strictEqual(model.getInstructionBreakpoints().length, 0);
		});

		test('removeInstructionBreakpoints with only address removes the matching entry and leaves others', () => {
			const disposable = store.add(new DisposableStore());
			const model = createModel(disposable);
			const keep: IInstructionBreakpoint[] = [];

			model.addInstructionBreakpoint({
				instructionReference: 'refA',
				offset: 0,
				address: BigInt(0x3000),
				canPersist: false,
				enabled: true,
				hitCondition: undefined,
				condition: undefined,
				logMessage: undefined,
			});
			model.addInstructionBreakpoint({
				instructionReference: 'refB',
				offset: 0,
				address: BigInt(0x4000),
				canPersist: false,
				enabled: true,
				hitCondition: undefined,
				condition: undefined,
				logMessage: undefined,
			});

			model.removeInstructionBreakpoints(undefined, undefined, BigInt(0x3000));

			const remaining = model.getInstructionBreakpoints();
			assert.strictEqual(remaining.length, 1);
			assert.strictEqual(remaining[0].address, BigInt(0x4000));
			keep.push(...remaining);
			assert.strictEqual(keep.length, 1);
		});
	});

	suite('ExceptionBreakpoint', () => {
		test('Restored matches new', () => {
			const ebp = new ExceptionBreakpoint({
				conditionDescription: 'condition description',
				description: 'description',
				filter: 'condition',
				label: 'label',
				supportsCondition: true,
				enabled: true,
			}, 'id');
			const strigified = JSON.stringify(ebp);
			const parsed = JSON.parse(strigified);
			const newEbp = new ExceptionBreakpoint(parsed);
			assert.ok(ebp.matches(newEbp));
		});
	});

	suite('Thread', () => {
		async function fetchCallStack(supportsDelayedStackTraceLoading: boolean) {
			const requests: { startFrame: number; levels: number | undefined }[] = [];
			const session = upcastPartial<IDebugSession>({
				capabilities: { supportsDelayedStackTraceLoading },
				getSource: () => upcastPartial<Source>({}),
				stackTrace: async (_threadId: number, startFrame: number, levels: number | undefined) => {
					requests.push({ startFrame, levels });
					const count = Math.min(levels || 30, 30 - startFrame);
					const stackFrames = Array.from({ length: count }, (_, i) => ({ id: startFrame + i, name: `frame${startFrame + i}`, line: 1, column: 1 }));
					return upcastPartial<DebugProtocol.StackTraceResponse>({ body: { stackFrames } });
				},
			});
			const thread = new Thread(session, 'thread', 1);
			thread.stopped = true;
			await thread.fetchCallStack();
			return { requests, frames: thread.getCallStack().length, reachedEnd: thread.reachedEndOfCallStack };
		}

		test('fetchCallStack pages the stack when the adapter supports delayed stack trace loading', async () => {
			assert.deepStrictEqual(await fetchCallStack(true), { requests: [{ startFrame: 0, levels: 20 }], frames: 20, reachedEnd: false });
		});

		test('fetchCallStack requests the whole stack when the adapter does not support delayed stack trace loading', async () => {
			assert.deepStrictEqual(await fetchCallStack(false), { requests: [{ startFrame: 0, levels: undefined }], frames: 30, reachedEnd: true });
		});
	});

	suite('DebugModel', () => {
		test('refreshTopOfCallstack notifies when a repeated stop confirms the stack is complete without changing frames', async () => {
			await runWithFakedTimers({}, async () => {
				const frame = upcastPartial<IStackFrame>({});
				const fakeThread = upcastPartial<Thread>({
					session: upcastDeepPartial<IDebugSession>({ capabilities: { supportsDelayedStackTraceLoading: true } }),
					getCallStack: () => [frame],
					getStaleCallStack: () => [frame],
					reachedEndOfCallStack: false,
					fetchCallStack: async (levels: number) => {
						if (levels > 1) {
							fakeThread.reachedEndOfCallStack = true;
						}
					},
					getId: () => '1',
				});

				const disposable = new DisposableStore();
				const storage = disposable.add(new TestStorageService());
				const model = new DebugModel(disposable.add(new MockDebugStorage(storage)), upcastPartial<ITextFileService>({ isDirty: (_: unknown) => false }), undefined!, new NullLogService());
				disposable.add(model);

				let callStackChangeCount = 0;
				disposable.add(model.onDidChangeCallStack(() => callStackChangeCount++));
				const refresh = model.refreshTopOfCallstack(fakeThread);
				await refresh.topCallStack;
				assert.strictEqual(callStackChangeCount, 1);

				// Match the 420 ms delay hard-coded in refreshTopOfCallstack before it fetches the rest of the stack.
				await timeout(420);
				await refresh.wholeCallStack;
				assert.strictEqual(callStackChangeCount, 2);

				disposable.dispose();
			});
		});

		test('refreshTopOfCallstack resolves all returned promises when called multiple times', async () => {
			return runWithFakedTimers({}, async () => {
				const topFrameDeferred = new DeferredPromise<void>();
				const wholeStackDeferred = new DeferredPromise<void>();
				const fakeThread = mockObject<Thread>()({
					session: upcastDeepPartial<IDebugSession>({ capabilities: { supportsDelayedStackTraceLoading: true } }),
					getCallStack: () => [],
					getStaleCallStack: () => [],
				});
				fakeThread.fetchCallStack.callsFake((levels: number) => {
					return levels === 1 ? topFrameDeferred.p : wholeStackDeferred.p;
				});
				fakeThread.getId.returns(1);

				const disposable = new DisposableStore();
				const storage = disposable.add(new TestStorageService());
				const model = new DebugModel(disposable.add(new MockDebugStorage(storage)), upcastPartial<ITextFileService>({ isDirty: (e: unknown) => false }), undefined!, new NullLogService());
				disposable.add(model);

				let top1Resolved = false;
				let whole1Resolved = false;
				let top2Resolved = false;
				let whole2Resolved = false;
				// eslint-disable-next-line local/code-no-any-casts
				const result1 = model.refreshTopOfCallstack(fakeThread as any);
				result1.topCallStack.then(() => top1Resolved = true);
				result1.wholeCallStack.then(() => whole1Resolved = true);

				// eslint-disable-next-line local/code-no-any-casts
				const result2 = model.refreshTopOfCallstack(fakeThread as any);
				result2.topCallStack.then(() => top2Resolved = true);
				result2.wholeCallStack.then(() => whole2Resolved = true);

				assert.ok(!top1Resolved);
				assert.ok(!whole1Resolved);
				assert.ok(!top2Resolved);
				assert.ok(!whole2Resolved);

				await topFrameDeferred.complete();
				await result1.topCallStack;
				await result2.topCallStack;
				assert.ok(!whole1Resolved);
				assert.ok(!whole2Resolved);

				await wholeStackDeferred.complete();
				await result1.wholeCallStack;
				await result2.wholeCallStack;

				disposable.dispose();
			});
		});
	});
});
