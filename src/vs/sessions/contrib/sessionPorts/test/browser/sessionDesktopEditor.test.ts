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
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { Action2 } from '../../../../../platform/actions/common/actions.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { EditorInput } from '../../../../../workbench/common/editor/editorInput.js';
import { ISessionPortItem, ISessionPorts, ISessionPortsService, SessionPortOperationResult, SessionPortsState } from '../../../../../workbench/contrib/sessions/common/sessionPorts.js';
import { ISendRequestOptions, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { ISessionHost, ISessionHostService } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { IChat, ISession, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { OpenSessionDesktopAction, ViewSessionDesktopAction } from '../../browser/sessionDesktop.contribution.js';
import { SESSION_DESKTOP_ENABLED_SETTING, SessionDesktopEditor, SessionDesktopEditorInput } from '../../browser/sessionDesktopEditor.js';
import { SessionDesktopViewer, SessionDesktopViewerState } from '../../browser/sessionDesktopViewer.js';

class TestRfb extends EventTarget {
	viewOnly = false;
	focusOnClick = true;
	scaleViewport = false;
	resizeSession = true;
	disconnectCount = 0;
	focusCount = 0;
	/** The keys sent, in order. */
	readonly sent: string[] = [];

	constructor(readonly container: HTMLElement, readonly url: string) {
		super();
	}

	focus(): void {
		this.focusCount++;
	}

	sendKey(_keysym: number, code: string, down: boolean): void {
		this.sent.push(`${code} ${down ? 'down' : 'up'}`);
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

function setDesktopEnabled(configuration: TestConfigurationService, enabled: boolean): void {
	configuration.setUserConfiguration(SESSION_DESKTOP_ENABLED_SETTING, enabled);
	configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (key: string) => key === SESSION_DESKTOP_ENABLED_SETTING }));
}

suite('SessionDesktopEditor', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** Creates a Desktop editor for the ports, whose session has the given status, in a container added to the window. */
	function createEditor(ports: ISessionPorts, sessionStatus = SessionStatus.Completed, enabled = true) {
		const configuration = new TestConfigurationService({ [SESSION_DESKTOP_ENABLED_SETTING]: enabled });
		const instantiationService = workbenchInstantiationService({ configurationService: () => configuration }, store);
		instantiationService.stub(ISessionPortsService, portsService(ports));
		instantiationService.stub(IAccessibleViewService, new class extends mock<IAccessibleViewService>() { }());
		const chatStatus = observableValue('chatStatus', sessionStatus);
		const chat = new class extends mock<IChat>() {
			override readonly status = chatStatus;
		}();
		const session = new class extends mock<ISession>() {
			override readonly sessionId = 'session-1';
			override readonly status = chatStatus;
			override readonly mainChat = constObservable(chat);
		}();
		instantiationService.stub(ISessionHostService, new class extends mock<ISessionHostService>() {
			override getHostOfWindow(): ISessionHost {
				return new class extends mock<ISessionHost>() {
					override readonly session = constObservable<ISession | undefined>(session);
				}();
			}
		}());
		const stoppedSessions: ISession[] = [];
		const sentRequests: { readonly toSessionChat: boolean; readonly query: string }[] = [];
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override async cancelCurrentRequest(target: ISession): Promise<void> {
				stoppedSessions.push(target);
				chatStatus.set(SessionStatus.Completed, undefined);
			}
			override async sendRequestInBackground(target: ISession, targetChat: IChat, options: ISendRequestOptions): Promise<void> {
				sentRequests.push({ toSessionChat: target === session && targetChat === chat, query: options.query });
			}
		}());
		const rfbs: TestRfb[] = [];
		class TestSessionDesktopEditor extends SessionDesktopEditor {
			protected override createViewer(container: HTMLElement, item: ISessionPortItem, onDidChangeState: (state: SessionDesktopViewerState) => void, interactive: boolean): SessionDesktopViewer {
				return new SessionDesktopViewer(container, item, onDidChangeState, {
					interactive,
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
		return { editor, parent, rfbs, session, chatStatus, stoppedSessions, sentRequests, configuration };
	}

	test('connects only while the setting is on, and disconnects when it is turned off', async () => {
		const ports = new TestSessionPorts('environment-1');
		const desktop: ISessionPortItem = { portsId: ports.id, port: 6080, url: 'https://desktop.example/' };
		ports.state.set({ kind: 'loaded', ports: [desktop] }, undefined);
		const { editor, parent, rfbs, configuration } = createEditor(ports, SessionStatus.Completed, false);
		const input = store.add(new SessionDesktopEditorInput());
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		const button = parent.querySelector<HTMLElement>('.session-desktop-editor-toolbar .monaco-button')!;
		const control = parent.querySelector<HTMLElement>('.session-desktop-editor-control')!;
		const screen = parent.querySelector<HTMLElement>('.session-desktop-editor-screen')!;
		const snapshot = () => ({
			status: editor.status,
			buttons: [button, control].filter(element => !element.hidden).map(element => element.textContent),
			screenShown: !screen.hidden,
			viewers: rfbs.map(rfb => ({ url: rfb.url, disconnectCount: rfb.disconnectCount })),
		});

		const off = snapshot();
		setDesktopEnabled(configuration, true);
		await timeout(0);
		rfbs[0].dispatchEvent(new CustomEvent('connect'));
		const on = snapshot();
		setDesktopEnabled(configuration, false);
		const turnedOff = snapshot();
		editor.clearInput();

		const offStatus = 'The Desktop tab is turned off. Turn on the sessions.sessionDesktop.enabled setting to show the desktop of the current session.';
		assert.deepStrictEqual({ off, on, turnedOff }, {
			off: { status: offStatus, buttons: [], screenShown: false, viewers: [] },
			on: { status: 'Showing the desktop. Input is not sent to it.', buttons: ['Reconnect', 'Take Control'], screenShown: true, viewers: [{ url: 'wss://desktop.example/', disconnectCount: 0 }] },
			turnedOff: { status: offStatus, buttons: [], screenShown: false, viewers: [{ url: 'wss://desktop.example/', disconnectCount: 1 }] },
		});
	});

	test('offers to forward port 6080, shows its desktop once forwarded, and disconnects when it is no longer forwarded', async () => {
		const ports = new TestSessionPorts('environment-1');
		const { editor, parent, rfbs } = createEditor(ports);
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

	test('takes control through port 6081 after stopping the agent, and returns to the read-only desktop and resumes the agent on Shift+Escape', async () => {
		const ports = new TestSessionPorts('environment-1');
		const { editor, parent, rfbs, session, stoppedSessions, sentRequests } = createEditor(ports, SessionStatus.InProgress);
		const desktop: ISessionPortItem = { portsId: ports.id, port: 6080, url: 'https://desktop.example/' };
		const control: ISessionPortItem = { portsId: ports.id, port: 6081, url: 'https://control.example/' };
		ports.state.set({ kind: 'loaded', ports: [desktop] }, undefined);
		const input = store.add(new SessionDesktopEditorInput());
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		const button = parent.querySelector<HTMLElement>('.session-desktop-editor-control')!;
		const hint = parent.querySelector<HTMLElement>('.session-desktop-editor-control-hint')!;
		const screen = parent.querySelector<HTMLElement>('.session-desktop-editor-screen:not(.control)')!;
		const controlScreen = parent.querySelector<HTMLElement>('.session-desktop-editor-screen.control')!;
		const snapshot = () => ({
			status: editor.status,
			button: button.hidden ? undefined : `${button.textContent}${button.classList.contains('disabled') ? ' (disabled)' : ''}`,
			buttonAriaLabel: button.getAttribute('aria-label'),
			hintShown: !hint.hidden,
			shown: !controlScreen.hidden ? 'control' : !screen.hidden ? 'read-only' : undefined,
			viewers: rfbs.map(rfb => ({ url: rfb.url, readOnly: rfb.viewOnly, disconnectCount: rfb.disconnectCount })),
		});

		await timeout(0);
		const connecting = snapshot();
		rfbs[0].dispatchEvent(new CustomEvent('connect'));
		const watching = snapshot();
		button.focus();
		button.click();
		const taking = snapshot();
		await timeout(0);
		ports.state.set({ kind: 'loaded', ports: [desktop, control] }, undefined);
		ports.completeForward({ kind: 'done', value: control });
		await timeout(0);
		rfbs[1].dispatchEvent(new CustomEvent('connect'));
		const controlling = snapshot();
		controlScreen.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, shiftKey: true, bubbles: true }));
		const released = snapshot();
		await timeout(0);
		editor.clearInput();

		assert.deepStrictEqual({
			stoppedAgent: stoppedSessions.map(stopped => stopped === session),
			resumedAgent: sentRequests,
			forwardedPorts: ports.forwarded,
			desktopFocused: rfbs[1].focusCount,
			releasedKeys: rfbs[1].sent,
			connecting, watching, taking, controlling, released,
		}, {
			stoppedAgent: [true],
			resumedAgent: [{ toSessionChat: true, query: 'Continue' }],
			forwardedPorts: [6081],
			desktopFocused: 1,
			releasedKeys: ['ShiftLeft up', 'ShiftRight up', 'ControlLeft up', 'ControlRight up', 'AltLeft up', 'AltRight up', 'MetaLeft up', 'MetaRight up'],
			connecting: { status: 'Connecting to the desktop...', button: 'Take Control (disabled)', buttonAriaLabel: 'Take Control', hintShown: false, shown: 'read-only', viewers: [{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 0 }] },
			watching: { status: 'Showing the desktop. Input is not sent to it.', button: 'Take Control', buttonAriaLabel: 'Take Control', hintShown: false, shown: 'read-only', viewers: [{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 0 }] },
			taking: { status: 'Taking control of the desktop...', button: 'Release Control', buttonAriaLabel: 'Release Control', hintShown: false, shown: 'read-only', viewers: [{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 0 }] },
			controlling: {
				status: 'You\'re controlling the desktop. Keyboard and mouse input goes to it.', button: 'Release Control', buttonAriaLabel: 'Release Control and Let the Agent Continue', hintShown: true, shown: 'control', viewers: [
					{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 0 },
					{ url: 'wss://control.example/', readOnly: false, disconnectCount: 0 },
				]
			},
			released: {
				status: 'Showing the desktop. Input is not sent to it.', button: 'Take Control', buttonAriaLabel: 'Take Control', hintShown: false, shown: 'read-only', viewers: [
					{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 0 },
					{ url: 'wss://control.example/', readOnly: false, disconnectCount: 1 },
				]
			},
		});
	});

	test('releasing control resumes the agent only when the user releases it, and only if no newer turn started', async () => {
		/** Takes control while the agent runs, does what the scenario says while in control, and returns what was sent to the agent. */
		async function takeControlAndRelease(whileInControl: (controlRfb: TestRfb, chatStatus: ReturnType<typeof createEditor>['chatStatus']) => void) {
			const ports = new TestSessionPorts('environment-1');
			const desktop: ISessionPortItem = { portsId: ports.id, port: 6080, url: 'https://desktop.example/' };
			const control: ISessionPortItem = { portsId: ports.id, port: 6081, url: 'https://control.example/' };
			ports.state.set({ kind: 'loaded', ports: [desktop, control] }, undefined);
			const { editor, parent, rfbs, chatStatus, sentRequests } = createEditor(ports, SessionStatus.InProgress);
			const input = store.add(new SessionDesktopEditorInput());
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			rfbs[0].dispatchEvent(new CustomEvent('connect'));
			parent.querySelector<HTMLElement>('.session-desktop-editor-control')!.click();
			await timeout(0);
			rfbs[1].dispatchEvent(new CustomEvent('connect'));
			whileInControl(rfbs[1], chatStatus);
			const button = parent.querySelector<HTMLElement>('.session-desktop-editor-control')!;
			if (button.textContent === 'Release Control') {
				button.click();
			}
			await timeout(0);
			editor.clearInput();
			return sentRequests.map(request => request.query);
		}

		assert.deepStrictEqual({
			releasedWithButton: await takeControlAndRelease(() => { }),
			releasedAfterUserMessage: await takeControlAndRelease((_rfb, chatStatus) => {
				chatStatus.set(SessionStatus.InProgress, undefined);
				chatStatus.set(SessionStatus.Completed, undefined);
			}),
			releasedWhileUserMessageRuns: await takeControlAndRelease((_rfb, chatStatus) => chatStatus.set(SessionStatus.InProgress, undefined)),
			connectionClosed: await takeControlAndRelease(rfb => rfb.disconnect()),
		}, {
			releasedWithButton: ['Continue'],
			releasedAfterUserMessage: [],
			releasedWhileUserMessageRuns: [],
			connectionClosed: [],
		});
	});

	test('the Desktop entry and View Desktop open one Desktop tab while the setting is on, View Desktop only for port 6080 of the current session', async () => {
		const ports = new TestSessionPorts('environment-1');
		const desktop: ISessionPortItem = { portsId: ports.id, port: 6080, url: 'https://desktop.example/' };
		const other: ISessionPortItem = { portsId: ports.id, port: 3000, url: 'https://app.example/' };
		ports.state.set({ kind: 'loaded', ports: [other, desktop] }, undefined);
		const configuration = new TestConfigurationService({ [SESSION_DESKTOP_ENABLED_SETTING]: false });
		const instantiationService = workbenchInstantiationService({ configurationService: () => configuration }, store);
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
		await run(new ViewSessionDesktopAction(), desktop);
		const openedWhileOff = opened.length;
		setDesktopEnabled(configuration, true);
		await run(new OpenSessionDesktopAction());
		await run(new OpenSessionDesktopAction());
		await run(new ViewSessionDesktopAction(), other);
		await run(new ViewSessionDesktopAction(), { ...desktop, portsId: 'environment-2' });
		await run(new ViewSessionDesktopAction(), desktop);

		assert.deepStrictEqual({ openedWhileOff, opened: opened.map(({ input, options }) => ({ desktopTab: input instanceof SessionDesktopEditorInput, sameTab: input === editors[0], pinned: options?.pinned })) }, {
			openedWhileOff: 0,
			opened: [
				{ desktopTab: true, sameTab: true, pinned: true },
				{ desktopTab: true, sameTab: true, pinned: true },
				{ desktopTab: true, sameTab: true, pinned: true },
			],
		});
	});
});
