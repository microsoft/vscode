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
import { DisassemblyView, DisassemblyViewContribution } from '../../browser/disassemblyView.js';
import { IDebugService, IDebugSession, IStackFrame, IThread, IViewModel, State } from '../../common/debug.js';
import { Source } from '../../common/debugSource.js';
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
		const delayedOldReference = new DeferredPromise<Awaited<ReturnType<IDebugSession['disassemble']>>>();
		let delayFirst4000Request = true;
		let delayOldReference = true;

		const thread: IThread = upcastPartial<IThread>({
			get session(): IDebugSession { return session; },
			getTopStackFrame: (preferDisassembly?: boolean): IStackFrame | undefined => preferDisassembly ? stackFrame : sourceFrame,
			getCallStack: (): ReadonlyArray<IStackFrame> => [sourceFrame, stackFrame],
		});
		const stackFrame: IStackFrame = upcastPartial<IStackFrame>({ thread, instructionPointerReference: currentReference });
		const sourceFrame: IStackFrame = upcastPartial<IStackFrame>({ thread, source: upcastPartial<Source>({ available: true }) });
		const session: IDebugSession = upcastPartial<IDebugSession>({
			state: State.Stopped,
			capabilities: { supportsDisassembleRequest: true },
			getAllThreads: (): IThread[] => [thread],
			disassemble: async (reference, _offset, instructionOffset, instructionCount) => {
				if (reference === '0x5000' && delayOldReference) {
					delayOldReference = false;
					return delayedOldReference.p;
				}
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

		assert.strictEqual(view.focusedCurrentInstructionReference, currentReference);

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

		const focusedAddressAfterInvalidNavigation = view.focusedAddressAndOffset;
		const referenceAddressesAfterInvalidNavigation = [
			view.getReferenceAddress('0x2000'),
			view.getReferenceAddress('0x3000'),
			view.getReferenceAddress('0x4000'),
		];
		const staleNavigation = view.goToInstructionAndOffset('0x5000', 0, true);
		const latestNavigation = await view.goToInstructionAndOffset('0x6000', 0, true);
		delayedOldReference.complete([{ address: '0x5000', instruction: 'nop' }]);
		const staleNavigationResult = await staleNavigation;

		assert.deepStrictEqual([
			navigationResults,
			focusedAddressAfterInvalidNavigation,
			referenceAddressesAfterInvalidNavigation,
			latestNavigation,
			staleNavigationResult,
			view.getReferenceAddress('0x5000'),
			view.getReferenceAddress('0x6000'),
			view.focusedAddressAndOffset,
		], [
			[true, false, false, false],
			{ reference: '0x2000', offset: 0, address: 0x2000n },
			[0x2000n, undefined, undefined],
			true,
			false,
			undefined,
			0x6000n,
			{ reference: '0x6000', offset: 0, address: 0x6000n },
		]);
	});
});
