/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Dimension } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { Action2 } from '../../../../../platform/actions/common/actions.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { EditorInput } from '../../../../../workbench/common/editor/editorInput.js';
import { Menus, SessionActivityBarGroup } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { ISessionPortItem, ISessionPorts, ISessionPortsService, SESSION_DESKTOP_ENABLED_SETTING, SessionDesktopSupport, SessionPortOperationResult, SessionPortsState } from '../../../../../workbench/services/sessions/common/sessionPorts.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { OpenSessionDesktopAction, ViewSessionDesktopAction } from '../../browser/sessionDesktop.contribution.js';
import { SessionDesktopEditor, SessionDesktopEditorInput, SessionDesktopEditorSerializer } from '../../../../../workbench/contrib/sessions/browser/sessionPorts/sessionDesktopEditor.js';
import { SessionDesktopViewer, SessionDesktopViewerState } from '../../../../../workbench/contrib/sessions/browser/sessionPorts/sessionDesktopViewer.js';

class TestRfb extends EventTarget {
	viewOnly = false;
	focusOnClick = true;
	scaleViewport = false;
	resizeSession = true;
	disconnectCount = 0;
	focusCount = 0;

	constructor(readonly container: HTMLElement, readonly url: string) {
		super();
	}

	focus(): void {
		this.focusCount++;
	}

	sendKey(): void { }

	disconnect(): void {
		this.disconnectCount++;
		this.dispatchEvent(new CustomEvent('disconnect', { detail: { clean: true } }));
	}
}

class TestSessionPorts implements ISessionPorts {
	openWebSocket?: ISessionPorts['openWebSocket'];
	readonly desktopSupport = observableValue<SessionDesktopSupport | undefined>(this, 'control');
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
	return { _serviceBrand: undefined, current: constObservable(ports), getPorts: () => ports, registerProvider: () => Disposable.None };
}

function setDesktopEnabled(configuration: TestConfigurationService, enabled: boolean): void {
	configuration.setUserConfiguration(SESSION_DESKTOP_ENABLED_SETTING, enabled);
	configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (key: string) => key === SESSION_DESKTOP_ENABLED_SETTING }));
}

suite('SessionDesktopEditor', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createEditor(ports: ISessionPorts, enabled = true, service = portsService(ports)) {
		const configuration = new TestConfigurationService({ [SESSION_DESKTOP_ENABLED_SETTING]: enabled });
		const instantiationService = workbenchInstantiationService({ configurationService: () => configuration }, store);
		instantiationService.stub(ISessionPortsService, service);
		instantiationService.stub(IAccessibleViewService, new class extends mock<IAccessibleViewService>() { }());
		const rfbs: TestRfb[] = [];
		class TestSessionDesktopEditor extends SessionDesktopEditor {
			protected override createViewer(container: HTMLElement, item: ISessionPortItem, onDidChangeState: (state: SessionDesktopViewerState) => void, interactive: boolean): SessionDesktopViewer {
				return new SessionDesktopViewer(container, item, onDidChangeState, {
					ports, interactive,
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
		return { editor, parent, rfbs, configuration, instantiationService };
	}

	test('a chat desktop restores its sandbox and never connects to the focused or a replacement machine', async () => {
		const session = URI.parse('cloud-sandbox-task:/a');
		const ports = new TestSessionPorts('sandbox-a');
		const other = new TestSessionPorts('sandbox-b');
		const bound = observableValue<ISessionPorts>('bound', ports);
		const focused = observableValue<ISessionPorts>('focused', other);
		const { editor, rfbs, instantiationService } = createEditor(ports, true, {
			...portsService(other), current: focused, getPorts: (resource, reader) => resource.path === '/a' ? bound.read(reader) : undefined,
		});
		const input = store.add(new SessionDesktopEditorInput({ session, portsId: ports.id }));
		const serializer = instantiationService.createInstance(SessionDesktopEditorSerializer);
		const restored = serializer.deserialize(instantiationService, serializer.serialize(input)!);
		assert.ok(restored instanceof SessionDesktopEditorInput && input.matches(restored));
		store.add(restored);
		const replacement = store.add(new SessionDesktopEditorInput({ session, portsId: other.id }));
		const reopened = SessionDesktopEditorInput.fromResource(input.toUntyped().resource, false);
		assert.ok(reopened && input.matches(store.add(reopened)) && !replacement.matches(reopened.toUntyped()));
		assert.notStrictEqual(input.resource.toString(), replacement.resource.toString());
		await editor.setInput(restored, undefined, {}, CancellationToken.None);
		ports.state.set({ kind: 'loaded', ports: [] }, undefined);
		const afterRestore = [...ports.forwarded];
		ports.desktopSupport.set('loading', undefined);
		editor.connectFromChat();
		ports.desktopSupport.set('preview', undefined);
		const item = { portsId: ports.id, port: 6080, url: 'https://a.example/' };
		ports.state.set({ kind: 'loaded', ports: [item] }, undefined);
		ports.completeForward({ kind: 'done', value: item });
		await timeout(0);
		focused.set(ports, undefined);
		focused.set(other, undefined);
		const afterFocusChange = rfbs.map(rfb => rfb.disconnectCount);
		other.state.set({ kind: 'loaded', ports: [{ ...item, portsId: other.id, url: 'https://b.example/' }] }, undefined);
		bound.set(other, undefined);
		await timeout(0);
		assert.deepStrictEqual({ afterRestore, afterFocusChange, forwarded: [ports.forwarded, other.forwarded], viewers: rfbs.map(rfb => [rfb.url, rfb.disconnectCount]) }, {
			afterRestore: [], afterFocusChange: [0], forwarded: [[6080], []], viewers: [['wss://a.example/', 1]],
		});
	});

	test('connects only while the setting is on, and disconnects when it is turned off', async () => {
		const ports = new TestSessionPorts('environment-1');
		const desktop: ISessionPortItem = { portsId: ports.id, port: 6080, url: 'https://desktop.example/' };
		ports.state.set({ kind: 'loaded', ports: [desktop] }, undefined);
		const { editor, parent, rfbs, configuration } = createEditor(ports, false);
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
			on: { status: 'View only', buttons: ['Reconnect', 'Interact with Desktop'], screenShown: true, viewers: [{ url: 'wss://desktop.example/', disconnectCount: 0 }] },
			turnedOff: { status: offStatus, buttons: [], screenShown: false, viewers: [{ url: 'wss://desktop.example/', disconnectCount: 1 }] },
		});
	});

	test('a restored desktop requires preview, and losing input support cancels a pending interaction', async () => {
		const ports = new TestSessionPorts('environment-1');
		const preview = { portsId: ports.id, port: 6080, url: 'https://desktop.example/' };
		ports.state.set({ kind: 'loaded', ports: [preview] }, undefined);
		ports.desktopSupport.set(undefined, undefined);
		const { editor, parent, rfbs } = createEditor(ports);
		await editor.setInput(store.add(new SessionDesktopEditorInput()), undefined, {}, CancellationToken.None);
		const button = parent.querySelector<HTMLElement>('.session-desktop-editor-control')!;
		await timeout(0);
		const unsupported = { viewers: rfbs.length, controlHidden: button.hidden };
		ports.desktopSupport.set('preview', undefined);
		await timeout(0);
		rfbs[0].dispatchEvent(new CustomEvent('connect'));
		button.click();
		const status = parent.querySelector<HTMLElement>('[role="status"]')!;
		const readOnly = { viewers: rfbs.length, controlHidden: button.hidden, visibleStatus: status.offsetWidth > 1 && status.textContent };
		ports.desktopSupport.set('error', undefined);
		const retry = { action: parent.querySelector('.session-desktop-editor-toolbar .monaco-button')?.textContent, disconnected: rfbs[0].disconnectCount };
		ports.desktopSupport.set('control', undefined);
		button.click();
		await timeout(0);
		ports.desktopSupport.set('preview', undefined);
		ports.completeForward({ kind: 'done', value: { ...preview, port: 6081 } });
		await timeout(0);
		const revoked = { viewers: rfbs.length, controlHidden: button.hidden, forwarded: ports.forwarded };
		ports.desktopSupport.set(undefined, undefined);
		assert.deepStrictEqual({ unsupported, readOnly, retry, revoked, disconnected: rfbs[0].disconnectCount }, {
			unsupported: { viewers: 0, controlHidden: true },
			readOnly: { viewers: 1, controlHidden: true, visibleStatus: 'View only' },
			retry: { action: 'Try Again', disconnected: 0 },
			revoked: { viewers: 1, controlHidden: true, forwarded: [6081] },
			disconnected: 1,
		});
	});

	test('a refresh keeps the current preview but cannot connect to a replacement until support is confirmed', async () => {
		const ports = new TestSessionPorts('environment-1');
		const original = { portsId: ports.id, port: 6080, url: 'https://original.example/' };
		const replacement = { ...original, url: 'https://replacement.example/' };
		ports.state.set({ kind: 'loaded', ports: [original] }, undefined);
		const { editor, rfbs } = createEditor(ports);
		await editor.setInput(store.add(new SessionDesktopEditorInput()), undefined, {}, CancellationToken.None);
		await timeout(0);
		rfbs[0].dispatchEvent(new CustomEvent('connect'));
		const viewers = () => rfbs.map(rfb => [rfb.url, rfb.disconnectCount]);

		ports.desktopSupport.set('loading', undefined);
		ports.desktopSupport.set('error', undefined);
		const throttled = viewers();
		ports.desktopSupport.set('loading', undefined);
		ports.desktopSupport.set('preview', undefined);
		const recovered = editor.status;
		ports.desktopSupport.set('loading', undefined);
		ports.state.set({ kind: 'loaded', ports: [replacement] }, undefined);
		await timeout(0);
		const listFirst = viewers();
		ports.desktopSupport.set(undefined, undefined);
		await timeout(0);
		const revoked = viewers();
		ports.state.set({ kind: 'loaded', ports: [] }, undefined);
		ports.desktopSupport.set('preview', undefined);
		ports.state.set({ kind: 'loaded', ports: [replacement] }, undefined);
		await timeout(0);
		assert.deepStrictEqual({ throttled, recovered, listFirst, revoked, supportFirst: viewers() }, {
			throttled: [['wss://original.example/', 0]], recovered: 'View only',
			listFirst: [['wss://original.example/', 1]], revoked: [['wss://original.example/', 1]],
			supportFirst: [['wss://original.example/', 1], ['wss://replacement.example/', 0]],
		});
		editor.clearInput();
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

		const preparing = 'Getting the desktop ready...';
		assert.deepStrictEqual({ forwardedPorts: ports.forwarded, loading, notForwarded, forwarding, connecting, connected, removed }, {
			forwardedPorts: [6080],
			loading: { status: preparing, button: undefined, screenShown: false, viewers: [] },
			notForwarded: { status: '', button: 'Connect to Desktop', screenShown: false, viewers: [] },
			forwarding: { status: preparing, button: 'Connect to Desktop (disabled)', screenShown: false, viewers: [] },
			connecting: { status: preparing, button: 'Reconnect', screenShown: false, viewers: [{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 0 }] },
			connected: { status: 'View only', button: 'Reconnect', screenShown: true, viewers: [{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 0 }] },
			removed: { status: '', button: 'Connect to Desktop', screenShown: false, viewers: [{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 1 }] },
		});
	});

	test('centers setup and recovery in the pane and gives the space back to the connected desktop', async () => {
		const ports = new TestSessionPorts('environment-1');
		ports.state.set({ kind: 'loaded', ports: [] }, undefined);
		const { editor, parent, rfbs } = createEditor(ports);
		await editor.setInput(store.add(new SessionDesktopEditorInput()), undefined, {}, CancellationToken.None);
		editor.layout(new Dimension(446, 450));
		const pane = parent.querySelector<HTMLElement>('.session-desktop-editor')!;
		const title = pane.querySelector<HTMLElement>('h2')!;
		const status = pane.querySelector<HTMLElement>('[role="status"]')!;
		const button = pane.querySelector<HTMLElement>('.monaco-button')!;
		const screen = pane.querySelector<HTMLElement>('.session-desktop-editor-screen')!;
		const isCentered = () => {
			const bounds = pane.getBoundingClientRect();
			const action = button.getBoundingClientRect();
			return title.offsetHeight > 0 && action.top >= status.getBoundingClientRect().bottom
				&& Math.abs(action.left + action.right - bounds.left - bounds.right) < 2
				&& Math.abs(title.getBoundingClientRect().top + action.bottom - bounds.top - bounds.bottom) < 2;
		};
		const setup = isCentered();
		ports.state.set({ kind: 'loaded', ports: [{ portsId: ports.id, port: 6080, url: 'https://desktop.example/' }] }, undefined);
		await timeout(0);
		rfbs[0].dispatchEvent(new CustomEvent('connect'));
		const watching = title.offsetHeight === 0 && screen.offsetHeight > pane.offsetHeight / 2 && button.classList.contains('secondary');
		rfbs[0].disconnect();
		editor.layout(new Dimension(210, 320));
		assert.deepStrictEqual({ setup, watching, recovery: isCentered(), action: button.textContent, screenHidden: screen.hidden }, {
			setup: true, watching: true, recovery: true, action: 'Reconnect', screenHidden: true,
		});
		editor.clearInput();
	});

	test('enables input through port 6081 and returns to the same preview on Shift+Escape without a chat session', async () => {
		const ports = new TestSessionPorts('environment-1');
		const { editor, parent, rfbs } = createEditor(ports);
		const desktop: ISessionPortItem = { portsId: ports.id, port: 6080, url: 'https://desktop.example/' };
		const control: ISessionPortItem = { portsId: ports.id, port: 6081, url: 'https://control.example/' };
		ports.state.set({ kind: 'loaded', ports: [desktop] }, undefined);
		const input = store.add(new SessionDesktopEditorInput());
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		const button = parent.querySelector<HTMLElement>('.session-desktop-editor-control')!;
		const hint = parent.querySelector<HTMLElement>('.session-desktop-editor-control-hint')!;
		const status = parent.querySelector<HTMLElement>('[role="status"]')!;
		const screen = parent.querySelector<HTMLElement>('.session-desktop-editor-screen:not(.control)')!;
		const controlScreen = parent.querySelector<HTMLElement>('.session-desktop-editor-screen.control')!;
		const snapshot = () => ({
			status: status.checkVisibility({ visibilityProperty: true }) ? status.textContent : undefined,
			statusShown: status.offsetWidth > 1,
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
		parent.style.setProperty('--vscode-focusBorder', 'rgb(1, 2, 3)');
		parent.style.setProperty('--vscode-strokeThickness', '1px');
		const hasFocusRing = () => {
			const { outlineColor, outlineStyle, outlineWidth } = mainWindow.getComputedStyle(controlScreen);
			return outlineColor === 'rgb(1, 2, 3)' && outlineStyle === 'solid' && outlineWidth === '1px';
		};
		const beforeFocus = hasFocusRing();
		const canvas = controlScreen.appendChild(mainWindow.document.createElement('canvas'));
		canvas.tabIndex = 0;
		canvas.focus();
		const withFocus = hasFocusRing();
		canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, shiftKey: true, bubbles: true }));
		const released = snapshot();
		const focusRestored = mainWindow.document.activeElement === button;
		const afterRelease = hasFocusRing();
		await timeout(0);
		editor.clearInput();

		assert.deepStrictEqual({
			forwardedPorts: ports.forwarded,
			desktopFocused: rfbs[1].focusCount,
			focusRestored,
			focusRing: [beforeFocus, withFocus, afterRelease],
			connecting, watching, taking, controlling, released,
		}, {
			forwardedPorts: [6081],
			desktopFocused: 1,
			focusRestored: true,
			focusRing: [false, true, false],
			connecting: { status: 'Getting the desktop ready...', statusShown: true, button: undefined, buttonAriaLabel: 'Interact with Desktop', hintShown: false, shown: undefined, viewers: [{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 0 }] },
			watching: { status: 'View only', statusShown: false, button: 'Interact with Desktop', buttonAriaLabel: 'Interact with Desktop', hintShown: false, shown: 'read-only', viewers: [{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 0 }] },
			taking: { status: 'Connecting desktop input...', statusShown: true, button: 'Return to View Only', buttonAriaLabel: 'Return to View Only', hintShown: false, shown: 'read-only', viewers: [{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 0 }] },
			controlling: {
				status: 'Your input is on. The agent can still use the desktop.', statusShown: false, button: 'Return to View Only', buttonAriaLabel: 'Return to View Only', hintShown: true, shown: 'control', viewers: [
					{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 0 },
					{ url: 'wss://control.example/', readOnly: false, disconnectCount: 0 },
				]
			},
			released: {
				status: 'View only', statusShown: false, button: 'Interact with Desktop', buttonAriaLabel: 'Interact with Desktop', hintShown: false, shown: 'read-only', viewers: [
					{ url: 'wss://desktop.example/', readOnly: true, disconnectCount: 0 },
					{ url: 'wss://control.example/', readOnly: false, disconnectCount: 1 },
				]
			},
		});
	});

	test('removing the input forwarding ends interaction without closing the preview', async () => {
		const ports = new TestSessionPorts('environment-1');
		const preview = { portsId: ports.id, port: 6080, url: 'https://desktop.example/' };
		const input = { portsId: ports.id, port: 6081, url: 'https://control.example/' };
		ports.state.set({ kind: 'loaded', ports: [preview, input] }, undefined);
		const { editor, parent, rfbs } = createEditor(ports);
		await editor.setInput(store.add(new SessionDesktopEditorInput()), undefined, {}, CancellationToken.None);
		await timeout(0);
		rfbs[0].dispatchEvent(new CustomEvent('connect'));
		parent.querySelector<HTMLElement>('.session-desktop-editor-control')!.click();
		await timeout(0);
		rfbs[1].dispatchEvent(new CustomEvent('connect'));
		ports.state.set({ kind: 'loaded', ports: [preview] }, undefined);
		assert.deepStrictEqual({ status: editor.status, closed: rfbs.map(rfb => rfb.disconnectCount) }, { status: 'View only', closed: [0, 1] });
		editor.clearInput();
	});

	test('a forwarding refresh preserves the request, reports failures and never steals focus from another surface', async () => {
		const ports = new TestSessionPorts('environment-1');
		const preview = { portsId: ports.id, port: 6080, url: 'https://desktop.example/' };
		const input = { ...preview, port: 6081, url: 'https://input.example/' };
		ports.state.set({ kind: 'loaded', ports: [preview] }, undefined);
		const { editor, parent, rfbs } = createEditor(ports);
		await editor.setInput(store.add(new SessionDesktopEditorInput()), undefined, {}, CancellationToken.None);
		await timeout(0);
		rfbs[0].dispatchEvent(new CustomEvent('connect'));
		const button = parent.querySelector<HTMLElement>('.session-desktop-editor-control')!;
		button.click();
		ports.desktopSupport.set('loading', undefined);
		ports.completeForward({ kind: 'failed' });
		await timeout(0);
		ports.desktopSupport.set('control', undefined);
		const failure = editor.status;
		button.click();
		parent.appendChild(mainWindow.document.createElement('button')).focus();
		ports.desktopSupport.set('loading', undefined);
		ports.state.set({ kind: 'loaded', ports: [preview, input] }, undefined);
		ports.completeForward({ kind: 'done', value: input });
		await timeout(0);
		const waiting = rfbs.length;
		ports.desktopSupport.set('control', undefined);
		await timeout(0);
		rfbs[1].dispatchEvent(new CustomEvent('connect'));
		const focusBeforeReturning = rfbs[1].focusCount;
		editor.focus();
		assert.deepStrictEqual({ failure, waiting, focusBeforeReturning, focusAfterReturning: rfbs[1].focusCount }, {
			failure: 'Couldn\'t enable desktop input. Try again.', waiting: 1, focusBeforeReturning: 0, focusAfterReturning: 1,
		});
		editor.clearInput();
	});

	test('refreshes the port list after verification rejects a stale preview address', async () => {
		const ports = new TestSessionPorts('environment-1');
		const preview = { portsId: ports.id, port: 6080, url: 'https://old.example/' };
		ports.state.set({ kind: 'loaded', ports: [preview] }, undefined);
		ports.openWebSocket = async () => ({ kind: 'notForwarded' });
		ports.refresh = () => ports.state.set({ kind: 'loaded', ports: [] }, undefined);
		const { editor, parent, rfbs } = createEditor(ports);
		await editor.setInput(store.add(new SessionDesktopEditorInput()), undefined, {}, CancellationToken.None);
		await timeout(0);
		const button = parent.querySelector<HTMLElement>('.session-desktop-editor-toolbar .monaco-button')!;
		const recovery = button.textContent;
		button.click();
		assert.deepStrictEqual({ recovery, next: button.textContent, viewers: rfbs.length }, { recovery: 'Try Again', next: 'Connect to Desktop', viewers: 0 });
		editor.clearInput();
	});

	test('places Desktop in the activity bar between Ports and the panel toggle', () => {
		const { menu } = new OpenSessionDesktopAction().desc;
		const entry = (Array.isArray(menu) ? menu : [menu]).find(item => item?.id === Menus.SessionActivityBar);
		assert.ok(entry?.group === SessionActivityBarGroup.Panel && entry.order !== undefined && entry.order > 0.5 && entry.order < 1);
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
		ports.desktopSupport.set(undefined, undefined);
		await run(new OpenSessionDesktopAction());
		await run(new ViewSessionDesktopAction(), desktop);
		ports.desktopSupport.set('preview', undefined);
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
