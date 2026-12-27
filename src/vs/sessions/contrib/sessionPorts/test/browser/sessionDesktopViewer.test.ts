/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import type { ISessionPortItem, SessionPortWebSocketResult } from '../../../../../workbench/services/sessions/common/sessionPorts.js';
import { getSessionDesktopWebSocketUrl, type ISessionDesktopViewerOptions, SessionDesktopViewer, type SessionDesktopViewerState } from '../../../../../workbench/contrib/sessions/browser/sessionPorts/sessionDesktopViewer.js';

type RfbOptions = { readonly shared: boolean; readonly wsProtocols: readonly string[] };

class TestRfb extends EventTarget {

	viewOnly = false;
	focusOnClick = true;
	scaleViewport = false;
	resizeSession = true;
	disconnectCount = 0;
	deferClose = false;
	focusCount = 0;
	/** The keys sent and the disconnect, in order. */
	readonly sent: string[] = [];

	constructor(
		readonly container: HTMLElement,
		readonly url: string,
		readonly options: RfbOptions,
	) {
		super();
	}

	focus(): void {
		this.focusCount++;
	}

	sendKey(keysym: number, code: string, down: boolean): void {
		this.sent.push(`${code} ${keysym.toString(16)} ${down ? 'down' : 'up'}`);
	}

	/** Like noVNC, a disconnect the viewer asks for is clean. */
	disconnect(): void {
		this.disconnectCount++;
		this.sent.push('disconnect');
		if (!this.deferClose) {
			this.closed(true);
		}
	}

	closed(clean: boolean): void {
		this.dispatchEvent(new CustomEvent('disconnect', { detail: { clean } }));
	}
}

suite('SessionDesktopViewer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const item: ISessionPortItem = { portsId: 'environment-1', port: 6080, url: 'https://desktop.example/vnc?tunnel=1#screen' };

	function createViewer(target = item, ports?: ISessionDesktopViewerOptions['ports'], interactive?: boolean): { viewer: SessionDesktopViewer; states: SessionDesktopViewerState[]; rfb: () => TestRfb | undefined } {
		const states: SessionDesktopViewerState[] = [];
		let rfb: TestRfb | undefined;
		const viewer = store.add(new SessionDesktopViewer(document.createElement('div'), target, state => states.push(state), {
			ports,
			interactive,
			loadRfb: async () => class extends TestRfb {
				constructor(container: HTMLElement, url: string, options: RfbOptions) {
					super(container, url, options);
					rfb = this;
				}
			},
		}));
		return { viewer, states, rfb: () => rfb };
	}

	test('opens a binary WebSocket to the forwarded HTTPS address in read-only mode', async () => {
		const { viewer, states, rfb } = createViewer();

		await viewer.connect();
		rfb()?.dispatchEvent(new CustomEvent('connect'));
		rfb()?.closed(true);
		viewer.dispose();

		assert.deepStrictEqual({
			connectedTo: rfb()?.url,
			options: rfb()?.options,
			readOnly: rfb()?.viewOnly,
			focusOnClick: rfb()?.focusOnClick,
			resizeSession: rfb()?.resizeSession,
			disconnectCount: rfb()?.disconnectCount,
			states,
		}, {
			connectedTo: 'wss://desktop.example/vnc?tunnel=1',
			options: { shared: true, wsProtocols: ['binary'] },
			readOnly: true,
			focusOnClick: false,
			resizeSession: false,
			disconnectCount: 0,
			states: [{ kind: 'connecting' }, { kind: 'connected' }, { kind: 'disconnected' }],
		});
	});

	test('can be constructed with the default RFB loader', () => {
		store.add(new SessionDesktopViewer(document.createElement('div'), item, () => { }));
	});

	test('sends input to the desktop of port 6081 only once it is shown, and releases modifier keys when disposed', async () => {
		const { viewer, states, rfb } = createViewer({ ...item, port: 6081 }, undefined, true);

		await viewer.connect();
		viewer.focus();
		const beforeShown = { readOnly: rfb()?.viewOnly, focusOnClick: rfb()?.focusOnClick, focusCount: rfb()?.focusCount };
		rfb()?.dispatchEvent(new CustomEvent('connect'));
		viewer.focus();
		const shown = { readOnly: rfb()?.viewOnly, focusOnClick: rfb()?.focusOnClick, focusCount: rfb()?.focusCount };
		viewer.dispose();

		assert.deepStrictEqual({ connectedTo: rfb()?.url, beforeShown, shown, sent: rfb()?.sent, states }, {
			connectedTo: 'wss://desktop.example/vnc?tunnel=1',
			beforeShown: { readOnly: true, focusOnClick: false, focusCount: 0 },
			shown: { readOnly: false, focusOnClick: true, focusCount: 1 },
			sent: ['ShiftLeft ffe1 up', 'ShiftRight ffe2 up', 'ControlLeft ffe3 up', 'ControlRight ffe4 up', 'AltLeft ffe9 up', 'AltRight ffea up', 'AltLeft ff7e up', 'AltRight fe03 up', 'MetaLeft ffeb up', 'MetaRight ffec up', 'disconnect'],
			states: [{ kind: 'connecting' }, { kind: 'connected' }],
		});
	});

	test('rejects other ports, non-HTTPS addresses and addresses with credentials', () => {
		assert.throws(() => getSessionDesktopWebSocketUrl({ ...item, port: 6081 }), /Only forwarded port 6080/);
		assert.throws(() => getSessionDesktopWebSocketUrl({ ...item, port: 6080 }, true), /Only forwarded port 6081/);
		assert.throws(() => getSessionDesktopWebSocketUrl({ ...item, url: 'http://desktop.example/vnc' }), /uses http: instead of https:/);
		assert.throws(() => getSessionDesktopWebSocketUrl({ ...item, url: 'https://user:password@desktop.example/vnc' }), /contains credentials/);
	});

	test('reports why the desktop could not be shown', async () => {
		const invalid = createViewer({ ...item, url: 'http://desktop.example/vnc' });
		await invalid.viewer.connect();

		const unavailableStates: SessionDesktopViewerState[] = [];
		const unavailable = store.add(new SessionDesktopViewer(document.createElement('div'), item, state => unavailableStates.push(state), { loadRfb: () => Promise.reject(new TypeError('Failed to fetch dynamically imported module')) }));
		await unavailable.connect();

		const refused = createViewer();
		await refused.viewer.connect();
		refused.rfb()?.closed(false);

		const credentials = createViewer();
		await credentials.viewer.connect();
		credentials.rfb()?.dispatchEvent(new CustomEvent('credentialsrequired'));

		const rejected = createViewer();
		await rejected.viewer.connect();
		rejected.rfb()?.dispatchEvent(new CustomEvent('securityfailure', { detail: { status: 1, reason: 'Authentication failed' } }));
		rejected.rfb()?.closed(false);

		assert.deepStrictEqual({
			invalid: invalid.states,
			unavailable: unavailableStates,
			refused: refused.states,
			credentials: { states: credentials.states, disconnectCount: credentials.rfb()?.disconnectCount },
			rejected: { states: rejected.states, disconnectCount: rejected.rfb()?.disconnectCount },
		}, {
			invalid: [{ kind: 'error', reason: 'invalidAddress', detail: 'Error: The forwarded address uses http: instead of https:.' }],
			unavailable: [{ kind: 'connecting' }, { kind: 'error', reason: 'viewerUnavailable', detail: 'TypeError: Failed to fetch dynamically imported module' }],
			refused: [{ kind: 'connecting' }, { kind: 'error', reason: 'connectionFailed', detail: 'The connection closed before the desktop was shown.' }],
			credentials: { states: [{ kind: 'connecting' }, { kind: 'error', reason: 'credentialsRequired' }], disconnectCount: 1 },
			rejected: { states: [{ kind: 'connecting' }, { kind: 'error', reason: 'securityFailure', detail: 'status 1' }], disconnectCount: 0 },
		});
	});

	test('does not include forwarded addresses from connection errors in diagnostics', async () => {
		const target = { ...item, url: 'https://desktop.example/vnc?token=test-token' };
		const states: SessionDesktopViewerState[] = [];
		const viewer = store.add(new SessionDesktopViewer(document.createElement('div'), target, state => states.push(state), {
			loadRfb: async () => class extends TestRfb {
				constructor(container: HTMLElement, url: string, options: RfbOptions) {
					super(container, url, options);
					throw new Error(`Failed to open ${url}`);
				}
			},
		}));
		await viewer.connect();

		const rejected = createViewer(target);
		await rejected.viewer.connect();
		rejected.rfb()?.dispatchEvent(new CustomEvent('securityfailure', { detail: { status: 1, reason: `Rejected ${target.url}` } }));

		assert.deepStrictEqual({ states, rejected: rejected.states }, {
			states: [{ kind: 'connecting' }, { kind: 'error', reason: 'connectionFailed' }],
			rejected: [{ kind: 'connecting' }, { kind: 'error', reason: 'securityFailure', detail: 'status 1' }],
		});
	});

	test('waits for the interactive viewer to close before disposing the relay through IPC', async () => {
		const calls: { item: ISessionPortItem; protocols: readonly string[] }[] = [];
		const input = { ...item, port: 6081 };
		let closed = 0;
		const { viewer, states, rfb } = createViewer(input, {
			openWebSocket: async (target, protocols) => {
				calls.push({ item: target, protocols });
				return { kind: 'done', value: { url: 'ws://127.0.0.1:1234/secret', dispose: () => closed++ } };
			},
		}, true);

		await viewer.connect();
		const active = rfb()!;
		active.dispatchEvent(new CustomEvent('connect'));
		active.deferClose = true;
		viewer.dispose();
		const beforeSocketClosed = { disconnectRequested: active.disconnectCount, lastMessages: active.sent.slice(-2), relayClosed: closed };
		active.closed(true);

		assert.deepStrictEqual({ calls, connectedTo: active.url, options: active.options, states, beforeSocketClosed, closed }, {
			calls: [{ item: input, protocols: ['binary'] }],
			connectedTo: 'ws://127.0.0.1:1234/secret',
			options: { shared: true, wsProtocols: ['binary'] },
			states: [{ kind: 'connecting' }, { kind: 'connected' }],
			beforeSocketClosed: { disconnectRequested: 1, lastMessages: ['MetaRight ffec up', 'disconnect'], relayClosed: 0 },
			closed: 1,
		});
	});

	test('reports why its ports could not open the WebSocket', async () => {
		const results: Exclude<SessionPortWebSocketResult, { readonly kind: 'done' }>[] = [
			{ kind: 'signInRequired' },
			{ kind: 'unauthorized' },
			{ kind: 'notForwarded' },
			{ kind: 'notListening' },
			{ kind: 'unsupported' },
			{ kind: 'failed' },
			{ kind: 'cancelled' },
		];
		const outcomes = [];
		for (const result of results) {
			const { viewer, states, rfb } = createViewer(item, { openWebSocket: async () => result });
			await viewer.connect();
			outcomes.push({ states, createdViewer: !!rfb() });
		}

		assert.deepStrictEqual(outcomes, ['signInRequired', 'unauthorized', 'notForwarded', 'notListening', 'unsupported', 'connectionFailed', 'connectionFailed'].map(reason => ({
			states: [{ kind: 'connecting' }, { kind: 'error', reason }],
			createdViewer: false,
		})));
	});

	test('cancels opening the WebSocket and closes it when disposed while it opens', async () => {
		let token: CancellationToken | undefined;
		let complete: ((result: SessionPortWebSocketResult) => void) | undefined;
		let closed = 0;
		const { viewer, states, rfb } = createViewer(item, {
			openWebSocket: (_target, _protocols, openToken) => {
				token = openToken;
				return new Promise(resolve => complete = resolve);
			},
		});

		const connecting = viewer.connect();
		await new Promise(resolve => setTimeout(resolve, 0));
		viewer.dispose();
		const cancelled = token?.isCancellationRequested;
		complete?.({ kind: 'done', value: { url: 'ws://127.0.0.1:1234/secret', dispose: () => closed++ } });
		await connecting;

		assert.deepStrictEqual({ cancelled, closed, states, createdViewer: !!rfb() }, {
			cancelled: true,
			closed: 1,
			states: [{ kind: 'connecting' }],
			createdViewer: false,
		});
	});
});
