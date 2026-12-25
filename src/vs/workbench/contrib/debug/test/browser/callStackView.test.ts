/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IViewContainerModel, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { CallStackView } from '../../browser/callStackView.js';
import { CALLSTACK_VIEW_ID, IDebugService, IDebugSession, IStackFrame, IThread, IViewModel, State } from '../../common/debug.js';
import { RawDebugSession } from '../../browser/rawDebugSession.js';
import { MockRawSession } from '../common/mockDebug.js';
import { createTestSession } from './callStack.test.js';
import { createMockDebugModel } from './mockDebugModel.js';

suite('Debug - Call Stack View', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function assertDeemphasizedFrameIsSelectedAndRevealed(nested: boolean): Promise<void> {
		const model = createMockDebugModel(disposables);
		const parentSession = nested ? disposables.add(createTestSession(model, 'parent')) : undefined;
		const session = disposables.add(createTestSession(model, 'focused', parentSession ? { parentSession } : undefined));
		const rawSession = new MockRawSession();
		rawSession.stackTrace = async () => ({
			seq: 1,
			type: 'response',
			request_seq: 1,
			success: true,
			command: 'stackTrace',
			body: {
				stackFrames: [
					{ id: 1, name: 'top frame', line: 1, column: 1, source: { name: 'app.ts', path: '/app.ts' } },
					{ id: 2, name: 'library frame one', line: 2, column: 1, source: { name: 'library.ts', path: '/library.ts', presentationHint: 'deemphasize' } },
					{ id: 3, name: 'library frame two', line: 3, column: 1, source: { name: 'library.ts', path: '/library.ts', presentationHint: 'deemphasize' } },
					{ id: 4, name: 'bottom frame', line: 4, column: 1, source: { name: 'app.ts', path: '/app.ts' } }
				],
				totalFrames: 4
			}
		});
		const raw = upcastPartial<RawDebugSession>(rawSession);
		session.raw = raw;
		model.addSession(session);
		model.rawUpdate({
			sessionId: session.getId(),
			threads: [{ id: 1, name: 'focused thread' }],
			stoppedDetails: { reason: 'breakpoint', threadId: 1, allThreadsStopped: true }
		});

		if (parentSession) {
			parentSession.raw = raw;
			model.addSession(parentSession);
			model.rawUpdate({
				sessionId: parentSession.getId(),
				threads: [{ id: 2, name: 'parent thread' }],
				stoppedDetails: { reason: 'breakpoint', threadId: 2, allThreadsStopped: true }
			});
		}

		const thread = session.getThread(1)!;
		await thread.fetchCallStack();
		const targetFrame = thread.getCallStack()[1];
		const onDidFocusStackFrame = disposables.add(new Emitter<{ stackFrame: IStackFrame | undefined; explicit: boolean; session: IDebugSession | undefined }>());
		const focus: { session?: IDebugSession; thread?: IThread; stackFrame?: IStackFrame } = {};
		const viewModel = upcastPartial<IViewModel>({
			get focusedSession() { return focus.session; },
			get focusedThread() { return focus.thread; },
			get focusedStackFrame() { return focus.stackFrame; },
			isMultiSessionView: () => nested,
			onDidFocusSession: Event.None,
			onDidFocusStackFrame: onDidFocusStackFrame.event
		});
		const debugService = upcastPartial<IDebugService>({
			state: State.Stopped,
			getModel: () => model,
			getViewModel: () => viewModel,
			onDidNewSession: Event.None,
			onDidEndSession: Event.None
		});
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IDebugService, debugService);
		const viewContainer = upcastPartial<ViewContainer>({ id: 'debug' });
		instantiationService.stub(IViewDescriptorService, upcastPartial<IViewDescriptorService>({
			onDidChangeLocation: Event.None,
			getDefaultContainerById: () => viewContainer,
			getViewDescriptorById: () => null,
			getViewContainerByViewId: () => viewContainer,
			getViewContainerModel: () => upcastPartial<IViewContainerModel>({ title: 'Run and Debug', onDidChangeContainerInfo: Event.None }),
			getViewLocationById: () => ViewContainerLocation.Sidebar
		}));

		const container = mainWindow.document.body.appendChild($('div'));
		container.style.width = '500px';
		disposables.add(toDisposable(() => container.remove()));
		const view = disposables.add(instantiationService.createInstance(CallStackView, { id: CALLSTACK_VIEW_ID, title: 'Call Stack' }));
		container.appendChild(view.element);
		const topFrameVisible = new DeferredPromise<void>();
		const targetFrameSelected = new DeferredPromise<void>();
		const hasVisibleStackFrame = (name: string) => Array.from(container.querySelectorAll('.stack-frame')).some(element => element.textContent?.includes(name));
		const observer = new mainWindow.MutationObserver(() => {
			if (hasVisibleStackFrame('top frame')) {
				topFrameVisible.complete();
			}
			if (Array.from(container.querySelectorAll('[aria-selected="true"]')).some(element => element.textContent?.includes('library frame one'))) {
				targetFrameSelected.complete();
			}
		});
		disposables.add(toDisposable(() => observer.disconnect()));
		observer.observe(container, { attributes: true, childList: true, subtree: true });
		view.render();
		view.orthogonalSize = 500;
		view.layout(200);
		view.setVisible(true);

		await topFrameVisible.p;
		assert.strictEqual(hasVisibleStackFrame('library frame one'), false);

		focus.session = session;
		focus.thread = thread;
		focus.stackFrame = targetFrame;
		onDidFocusStackFrame.fire({ stackFrame: targetFrame, explicit: true, session });
		await targetFrameSelected.p;

		assert.deepStrictEqual({
			targetFrameVisible: hasVisibleStackFrame('library frame one'),
			targetFrameSelected: Array.from(container.querySelectorAll('[aria-selected="true"]')).some(element => element.textContent?.includes('library frame one'))
		}, {
			targetFrameVisible: true,
			targetFrameSelected: true
		});
	}

	test('selects and reveals a hidden frame in the flat call stack', async () => {
		await assertDeemphasizedFrameIsSelectedAndRevealed(false);
	});

	test('selects and reveals a hidden frame in a nested session call stack', async () => {
		await assertDeemphasizedFrameIsSelectedAndRevealed(true);
	});
});
