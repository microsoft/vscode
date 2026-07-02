/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, Dimension } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IListService, ListService } from '../../../../../platform/list/browser/listService.js';
import { TestEditorGroupView, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { breakpoint, debugStackframe } from '../../browser/debugIcons.js';
import { disassemblyNotAvailable, DisassemblyView, DisassemblyViewContribution, IDisassembledInstructionEntry, shouldReloadDisassembly } from '../../browser/disassemblyView.js';
import { IDebugService, IDebugSession, IStackFrame, IThread, IViewModel, State } from '../../common/debug.js';
import { DisassemblyViewInput } from '../../common/disassemblyViewInput.js';
import { createMockDebugModel } from './mockDebugModel.js';
import { IEditorIdentifier } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';

suite('Debug - Disassembly View', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createContribution(closeOnEnd: boolean) {
		const store = disposables.add(new DisposableStore());
		const configurationService = new TestConfigurationService({ debug: { disassemblyView: { closeOnEnd } } });
		const contextKeyService = store.add(new ContextKeyService(configurationService));
		const sessionA = upcastPartial<IDebugSession>({ getId: () => 'a' });
		const sessionB = upcastPartial<IDebugSession>({ getId: () => 'b' });
		const onDidEndSession = store.add(new Emitter<{ session: IDebugSession; restart: boolean }>());
		const onDidFocusSession = store.add(new Emitter<IDebugSession | undefined>());
		const input = store.add(DisassemblyViewInput.instance);
		const editors: IEditorIdentifier[] = [{ groupId: 1, editor: input }];
		let closeCalls = 0;
		let closedEditors: readonly IEditorIdentifier[] = [];
		const editorService = upcastPartial<IEditorService>({
			activeTextEditorControl: undefined,
			onDidActiveEditorChange: Event.None,
			getEditors: () => editors,
			closeEditors: async editorsToClose => {
				closeCalls++;
				closedEditors = editorsToClose;
			}
		});
		const debugService = upcastPartial<IDebugService>({
			onDidEndSession: onDidEndSession.event,
			getViewModel: () => upcastPartial<IViewModel>({
				focusedSession: sessionB,
				onDidFocusSession: onDidFocusSession.event
			})
		});
		const contribution = new DisassemblyViewContribution(editorService, debugService, contextKeyService, configurationService);
		store.add(contribution);

		return { closeCalls: () => closeCalls, closedEditors: () => closedEditors, input, sessionA, sessionB, onDidEndSession, onDidFocusSession };
	}

	test('closes the Disassembly View when its focused session ends', () => {
		const { closeCalls, closedEditors, input, sessionA, sessionB, onDidEndSession, onDidFocusSession } = createContribution(true);

		onDidEndSession.fire({ session: sessionA, restart: false });
		assert.deepStrictEqual([closeCalls(), closedEditors()], [0, []]);

		onDidFocusSession.fire(sessionA);
		onDidEndSession.fire({ session: sessionA, restart: true });
		assert.deepStrictEqual([closeCalls(), closedEditors()], [0, []]);

		onDidEndSession.fire({ session: sessionB, restart: false });
		assert.deepStrictEqual([closeCalls(), closedEditors()], [0, []]);

		onDidEndSession.fire({ session: sessionA, restart: false });
		assert.deepStrictEqual([closeCalls(), closedEditors()], [1, [{ groupId: 1, editor: input }]]);
	});

	test('closes the Disassembly View after a failed restart clears session focus', () => {
		const { closeCalls, closedEditors, input, sessionA, onDidEndSession, onDidFocusSession } = createContribution(true);

		onDidFocusSession.fire(sessionA);
		onDidEndSession.fire({ session: sessionA, restart: true });
		onDidFocusSession.fire(undefined);
		onDidEndSession.fire({ session: sessionA, restart: false });

		assert.deepStrictEqual([closeCalls(), closedEditors()], [1, [{ groupId: 1, editor: input }]]);
	});

	test('tracks a new session focused during a failed restart', () => {
		const { closeCalls, closedEditors, input, sessionA, sessionB, onDidEndSession, onDidFocusSession } = createContribution(true);

		onDidFocusSession.fire(sessionA);
		onDidEndSession.fire({ session: sessionA, restart: true });
		onDidFocusSession.fire(undefined);
		onDidFocusSession.fire(sessionB);
		onDidEndSession.fire({ session: sessionA, restart: false });
		assert.deepStrictEqual([closeCalls(), closedEditors()], [0, []]);

		onDidEndSession.fire({ session: sessionB, restart: false });
		assert.deepStrictEqual([closeCalls(), closedEditors()], [1, [{ groupId: 1, editor: input }]]);
	});

	test('keeps the Disassembly View open when closing on session end is disabled', () => {
		const { closeCalls, closedEditors, sessionB, onDidEndSession } = createContribution(false);

		onDidEndSession.fire({ session: sessionB, restart: false });
		assert.deepStrictEqual([closeCalls(), closedEditors()], [0, []]);
	});

	test('renders and updates a breakpoint when reopened at a different instruction reference', async () => {
		const store = disposables.add(new DisposableStore());
		const model = createMockDebugModel(store);
		const previousReference = '0x1000';
		const currentReference = '0x1004';
		const address = BigInt(currentReference);
		const breakpointOptions = { instructionReference: previousReference, offset: 4, address, canPersist: false };
		model.addInstructionBreakpoint(breakpointOptions);
		const delayedDisassembly = new DeferredPromise<Awaited<ReturnType<IDebugSession['disassemble']>>>();
		let delayFirst4000Request = true;

		const thread = upcastPartial<IThread>({ getTopStackFrame: (): IStackFrame => stackFrame });
		const stackFrame = upcastPartial<IStackFrame>({ thread, instructionPointerReference: currentReference });
		const session = upcastPartial<IDebugSession>({
			disassemble: async (reference, _offset, instructionOffset, instructionCount) => {
				if (reference === '0x4000' && delayFirst4000Request) {
					delayFirst4000Request = false;
					return delayedDisassembly.p;
				}
				if (reference === '0xdead') {
					return undefined;
				}
				if (reference === '0x3000') {
					const referenceAddress = BigInt(reference);
					return Array.from({ length: instructionCount }, (_, index) => {
						const offset = instructionOffset + index;
						return {
							address: '0x' + (referenceAddress + BigInt(offset * 4)).toString(16),
							instruction: 'nop',
							presentationHint: offset === 0 ? 'invalid' as const : 'normal' as const,
						};
					});
				}
				if (reference !== currentReference) {
					const referenceAddress = BigInt(reference);
					return Array.from({ length: instructionCount }, (_, index) => {
						const offset = instructionOffset + index;
						return { address: '0x' + (referenceAddress + BigInt(offset * 4)).toString(16), instruction: 'nop' };
					});
				}
				return Array.from({ length: instructionCount }, (_, index) => {
					const offset = instructionOffset + index;
					return { address: offset === -1 ? previousReference : offset === 0 ? currentReference : '-1', instruction: 'nop' };
				});
			},
		});
		const viewModel = upcastPartial<IViewModel>({
			focusedSession: session,
			focusedStackFrame: stackFrame,
			onDidFocusSession: Event.None,
			onDidFocusStackFrame: Event.None,
		});
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({ debug: { disassemblyView: { showSourceCode: false } }, editor: {} }),
		}, store);
		instantiationService.stub(IListService, store.add(new ListService()));
		instantiationService.stub(IDebugService, upcastPartial<IDebugService>({
			state: State.Stopped,
			onDidChangeState: Event.None,
			getModel: () => model,
			getViewModel: () => viewModel,
		}));

		const container = mainWindow.document.body.appendChild($('div'));
		container.style.width = '500px';
		store.add(toDisposable(() => container.remove()));
		store.add(DisassemblyViewInput.instance);
		const view = store.add(instantiationService.createInstance(DisassemblyView, new TestEditorGroupView(0)));
		const focused = new DeferredPromise<void>();
		const observer = new mainWindow.MutationObserver(() => {
			observer.disconnect();
			focused.complete();
		});
		store.add(toDisposable(() => observer.disconnect()));
		observer.observe(container, { subtree: true, attributeFilter: ['aria-activedescendant'] });
		view.create(container);
		view.layout(new Dimension(500, 200));
		await focused.p;

		const icon = container.querySelector(ThemeIcon.asCSSSelector(debugStackframe));
		assert.ok(icon, 'The current instruction arrow should be rendered');
		assert.ok(icon.matches(ThemeIcon.asCSSSelector(breakpoint.regular)), 'The arrow should also show the existing breakpoint');

		model.setEnablement(model.getInstructionBreakpoints()[0], false);
		assert.ok(icon.matches(ThemeIcon.asCSSSelector(breakpoint.disabled)), 'Disabling the breakpoint should update the marker');

		model.removeInstructionBreakpoints(currentReference, 0, address);
		assert.ok(!icon.matches(ThemeIcon.asCSSSelector(breakpoint.disabled)), 'Removing the breakpoint should clear the marker');

		model.addInstructionBreakpoint(breakpointOptions);
		assert.ok(icon.matches(ThemeIcon.asCSSSelector(breakpoint.regular)), 'Adding a breakpoint should restore the marker');

		const navigationResults = [
			await view.goToInstructionAndOffset('0x2000', 0, true),
			await view.goToInstructionAndOffset('0xdead', 0, true),
			await view.goToInstructionAndOffset('0x3000', 0, true),
		];
		const cancellationTokenSource = store.add(new CancellationTokenSource());
		const cancelledNavigation = view.goToInstructionAndOffset('0x4000', 0, true, cancellationTokenSource.token);
		cancellationTokenSource.cancel();
		delayedDisassembly.complete([{ address: '0x4000', instruction: 'nop' }]);
		navigationResults.push(await cancelledNavigation);

		assert.deepStrictEqual([navigationResults, view.focusedAddressAndOffset?.address], [[true, false, false, false], 0x2000n]);
	});

	suite('shouldReloadDisassembly', () => {
		function createEntry(instructionReference: string, address: bigint, instructionOffset = 0): IDisassembledInstructionEntry {
			return {
				allowBreakpoint: true,
				isBreakpointSet: false,
				isBreakpointEnabled: false,
				instructionReference,
				instructionReferenceOffset: 0,
				instructionOffset,
				address,
				instruction: {
					address: `0x${address.toString(16)}`,
					instruction: 'nop'
				},
			};
		}

		test('reloads when the instruction reference targets a different memory region (#291640)', () => {
			// e.g. a multi-process session where each process has its own
			// address space: the currently loaded instructions belong to
			// another region, so they must not be spliced next to the new ones.
			const loadedFromOtherRegion = createEntry('process1!0x1000', 0x1000n);
			assert.strictEqual(shouldReloadDisassembly(loadedFromOtherRegion, 'process2!0x1000'), true);
		});

		test('reloads when stepping between frames with different instruction references (#291642)', () => {
			// gdb hands out a different (opaque) instructionReference for every
			// stack frame. Instructions loaded for the previous frame's
			// reference are still cached in the view; navigating to the new
			// frame's reference must trigger a full reload instead of reusing
			// them, even if the underlying bytes overlap.
			const cachedFromPreviousFrame = createEntry('frame-1-ref', 0x4000n);
			assert.strictEqual(shouldReloadDisassembly(cachedFromPreviousFrame, 'frame-2-ref'), true);
		});

		test('does not reload when the instruction reference is unchanged', () => {
			const entry = createEntry('frame-1-ref', 0x4000n);
			assert.strictEqual(shouldReloadDisassembly(entry, 'frame-1-ref'), false);
		});

		test('does not reload when nothing was loaded yet', () => {
			assert.strictEqual(shouldReloadDisassembly(undefined, 'frame-1-ref'), false);
			assert.strictEqual(shouldReloadDisassembly(disassemblyNotAvailable, 'frame-1-ref'), false);
		});
	});
});
