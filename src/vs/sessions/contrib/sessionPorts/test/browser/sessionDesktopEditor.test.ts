/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { Action2 } from '../../../../../platform/actions/common/actions.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { EditorInput } from '../../../../../workbench/common/editor/editorInput.js';
import { ISessionPortItem, ISessionPorts, ISessionPortsService, SessionPortOperationResult, SessionPortsState } from '../../../../../workbench/contrib/sessions/common/sessionPorts.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { OpenSessionDesktopAction, ViewSessionDesktopAction } from '../../browser/sessionDesktop.contribution.js';
import { SessionDesktopEditor, SessionDesktopEditorInput } from '../../browser/sessionDesktopEditor.js';
import { SessionDesktopViewer, SessionDesktopViewerState } from '../../browser/sessionDesktopViewer.js';

class TestRfb extends EventTarget {
	viewOnly = false;
	focusOnClick = true;
	scaleViewport = false;
	resizeSession = true;
	disconnectCount = 0;

	constructor(readonly container: HTMLElement, readonly url: string) {
		super();
	}

	disconnect(): void {
		this.disconnectCount++;
		this.dispatchEvent(new CustomEvent('disconnect', { detail: { clean: true } }));
	}
}

class TestSessionPorts implements ISessionPorts {
	readonly state = observableValue<SessionPortsState>(this, { kind: 'loading' });
	readonly busy = constObservable(false);
	readonly forwarded: number[] = [];
	private forwardResult: ((result: SessionPortOperationResult<ISessionPortItem>) => void) | undefined;

	constructor(readonly id: string) { }

	refresh(): void { }

	forwardPort(port: number): Promise<SessionPortOperationResult<ISessionPortItem>> {
		this.forwarded.push(port);
		return new Promise(resolve => this.forwardResult = resolve);
	}

	completeForward(result: SessionPortOperationResult<ISessionPortItem>): void {
		this.forwardResult?.(result);
	}

	stopForwardingPort(): Promise<SessionPortOperationResult<void>> {
		throw new Error('Not implemented');
	}
}

function portsService(ports: ISessionPorts): ISessionPortsService {
	return { _serviceBrand: undefined, current: constObservable(ports), registerProvider: () => Disposable.None };
}

suite('SessionDesktopEditor', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('offers to forward port 6080, shows its desktop once forwarded, and disconnects when it is no longer forwarded', async () => {
		const ports = new TestSessionPorts('environment-1');
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(ISessionPortsService, portsService(ports));
		instantiationService.stub(IAccessibleViewService, new class extends mock<IAccessibleViewService>() { }());
		const rfbs: TestRfb[] = [];
		class TestSessionDesktopEditor extends SessionDesktopEditor {
			protected override createViewer(container: HTMLElement, item: ISessionPortItem, onDidChangeState: (state: SessionDesktopViewerState) => void): SessionDesktopViewer {
				return new SessionDesktopViewer(container, item, onDidChangeState, {
					loadRfb: async () => class extends TestRfb {
						constructor(container: HTMLElement, url: string) {
							super(container, url);
							rfbs.push(this);
						}
					},
				});
			}
		}
		const editor = store.add(instantiationService.createInstance(TestSessionDesktopEditor, new class extends mock<IEditorGroup>() {
			override windowId = mainWindow.vscodeWindowId;
		}()));
		const parent = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add({ dispose: () => parent.remove() });
		editor.create(parent);
		const input = store.add(new SessionDesktopEditorInput());
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		const button = parent.querySelector<HTMLElement>('.session-desktop-editor-toolbar .monaco-button')!;
		const screen = parent.querySelector<HTMLElement>('.session-desktop-editor-screen')!;
		const snapshot = () => ({
			status: editor.status,
			button: button.hidden ? undefined : `${button.textContent}${button.classList.contains('disabled') ? ' (disabled)' : ''}`,
			screenShown: !screen.hidden,
			viewers: rfbs.map(rfb => ({ url: rfb.url, readOnly: rfb.viewOnly, disconnectCount: rfb.disconnectCount })),
		});
		const desktop: ISessionPortItem = { portsId: ports.id, port: 6080, url: 'https://desktop.example/' };
		const other: ISessionPortItem = { portsId: ports.id, port: 3000, url: 'https://app.example/' };

		const loading = snapshot();
		ports.state.set({ kind: 'loaded', ports: [other] }, undefined);
		const notForwarded = snapshot();
		button.click();
		const forwarding = snapshot();
		ports.state.set({ kind: 'loaded', ports: [other, desktop] }, undefined);
		ports.completeForward({ kind: 'done', value: desktop });
		await timeout(0);
		const connecting = snapshot();
		rfbs[0].dispatchEvent(new CustomEvent('connect'));
		const connected = snapshot();
		ports.state.set({ kind: 'loaded', ports: [other] }, undefined);
		const removed = snapshot();
		editor.clearInput();

		assert.deepStrictEqual({ forwardedPorts: ports.forwarded, loading, notForwarded, forwarding, connecting, connected, removed }, {
			forwardedPorts: [6080],
			loading: { status: 'Reading the forwarded ports...', button: undefined, screenShown: false, viewers: [] },
			notForwarded: { status: 'Forward port 6080 to show the desktop.', button: 'Forward Port 6080', screenShown: false, viewers: [] },
			forwarding: { status: 'Forwarding port 6080...', button: 'Forward Port 6080 (disabled)', screenShown: false, viewers: [] },
			connecting: { status: 'Connecting to the desktop...', button: 'Reconnect', screenShown: true, viewers: [{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 0 }] },
			connected: { status: 'Showing the desktop. Input is not sent to it.', button: 'Reconnect', screenShown: true, viewers: [{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 0 }] },
			removed: { status: 'Forward port 6080 to show the desktop.', button: 'Forward Port 6080', screenShown: false, viewers: [{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 1 }] },
		});
	});

	test('the Desktop entry and View Desktop open one Desktop tab, View Desktop only for port 6080 of the current session', async () => {
		const ports = new TestSessionPorts('environment-1');
		const desktop: ISessionPortItem = { portsId: ports.id, port: 6080, url: 'https://desktop.example/' };
		const other: ISessionPortItem = { portsId: ports.id, port: 3000, url: 'https://app.example/' };
		ports.state.set({ kind: 'loaded', ports: [other, desktop] }, undefined);
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(ISessionPortsService, portsService(ports));
		const editors: EditorInput[] = [];
		const opened: { readonly input: EditorInput; readonly options: IEditorOptions | undefined }[] = [];
		const group = new class extends mock<IEditorGroup>() {
			override getEditors() {
				return editors;
			}
		}();
		instantiationService.stub(IEditorGroupsService, new class extends mock<IEditorGroupsService>() {
			override readonly mainPart = new class extends mock<IEditorGroupsService['mainPart']>() {
				override readonly activeGroup = group;
			}();
		}());
		instantiationService.stub(IEditorService, new class extends mock<IEditorService>() {
			override async openEditor(...args: unknown[]): Promise<undefined> {
				const input = args[0] as EditorInput;
				const options = args[1] as IEditorOptions | undefined;
				if (!editors.includes(input)) {
					editors.push(store.add(input));
				}
				opened.push({ input, options });
				return undefined;
			}
		}());
		const run = (action: Action2, arg?: unknown) => instantiationService.invokeFunction(accessor => action.run(accessor, arg));

		await run(new OpenSessionDesktopAction());
		await run(new OpenSessionDesktopAction());
		await run(new ViewSessionDesktopAction(), other);
		await run(new ViewSessionDesktopAction(), { ...desktop, portsId: 'environment-2' });
		await run(new ViewSessionDesktopAction(), desktop);

		assert.deepStrictEqual(opened.map(({ input, options }) => ({ desktopTab: input instanceof SessionDesktopEditorInput, sameTab: input === editors[0], pinned: options?.pinned })), [
			{ desktopTab: true, sameTab: true, pinned: true },
			{ desktopTab: true, sameTab: true, pinned: true },
			{ desktopTab: true, sameTab: true, pinned: true },
		]);
	});
});
