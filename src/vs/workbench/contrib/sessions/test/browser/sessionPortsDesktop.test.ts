/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { ISessionPortItem } from '../../common/sessionPorts.js';
import { getSessionDesktopWebSocketUrl, SessionDesktopViewer, type SessionDesktopViewerState } from '../../browser/sessionPorts/sessionPortsDesktop.js';

class TestRfb extends EventTarget {

	viewOnly = false;
	focusOnClick = true;
	scaleViewport = false;
	resizeSession = true;
	disconnectCount = 0;

	constructor(
		readonly container: HTMLElement,
		readonly url: string,
		readonly options: { readonly shared: boolean; readonly wsProtocols: readonly string[] },
	) {
		super();
	}

	disconnect(): void {
		this.disconnectCount++;
		this.dispatchEvent(new Event('disconnect'));
	}
}

suite('SessionPortsDesktop', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const item: ISessionPortItem = { portsId: 'environment-1', port: 6080, url: 'https://desktop.example/vnc' };

	test('opens a binary WebSocket to the forwarded HTTPS address in read-only mode', async () => {
		const container = document.createElement('div');
		const states: SessionDesktopViewerState[] = [];
		let rfb: TestRfb | undefined;
		const viewer = store.add(new SessionDesktopViewer(container, item, state => states.push(state), async () => {
			return class extends TestRfb {
				constructor(target: HTMLElement, url: string, options: { readonly shared: boolean; readonly wsProtocols: readonly string[] }) {
					super(target, url, options);
					rfb = this;
				}
			};
		}));

		await viewer.connect();
		rfb?.dispatchEvent(new Event('connect'));
		rfb?.dispatchEvent(new Event('disconnect'));
		viewer.dispose();

		assert.deepStrictEqual({
			url: getSessionDesktopWebSocketUrl(item),
			connectedTo: rfb?.url,
			options: rfb?.options,
			readOnly: rfb?.viewOnly,
			focusOnClick: rfb?.focusOnClick,
			resizeSession: rfb?.resizeSession,
			disconnectCount: rfb?.disconnectCount,
			states,
		}, {
			url: 'wss://desktop.example/vnc',
			connectedTo: 'wss://desktop.example/vnc',
			options: { shared: true, wsProtocols: ['binary'] },
			readOnly: true,
			focusOnClick: false,
			resizeSession: false,
			disconnectCount: 1,
			states: [{ kind: 'connecting' }, { kind: 'connected' }, { kind: 'disconnected' }],
		});
	});

	test('can be constructed with the default RFB loader', () => {
		store.add(new SessionDesktopViewer(document.createElement('div'), item, () => { }));
	});

	test('rejects non-6080 ports and URLs with credentials or query data', () => {
		assert.throws(() => getSessionDesktopWebSocketUrl({ ...item, port: 6081 }), /Only forwarded port 6080/);
		assert.throws(() => getSessionDesktopWebSocketUrl({ ...item, url: 'https://user:password@desktop.example/vnc' }), /not a valid private desktop URL/);
		assert.throws(() => getSessionDesktopWebSocketUrl({ ...item, url: 'https://desktop.example/vnc?token=redacted' }), /not a valid private desktop URL/);
	});

	test('rejects a VNC endpoint that requests credentials', async () => {
		const states: SessionDesktopViewerState[] = [];
		let rfb: TestRfb | undefined;
		const viewer = store.add(new SessionDesktopViewer(document.createElement('div'), item, state => states.push(state), async () => {
			return class extends TestRfb {
				constructor(target: HTMLElement, url: string, options: { readonly shared: boolean; readonly wsProtocols: readonly string[] }) {
					super(target, url, options);
					rfb = this;
				}
			};
		}));

		await viewer.connect();
		rfb?.dispatchEvent(new Event('credentialsrequired'));

		assert.deepStrictEqual({ states, disconnectCount: rfb?.disconnectCount }, {
			states: [{ kind: 'connecting' }, { kind: 'error', reason: 'credentialsRequired' }],
			disconnectCount: 1,
		});
	});
});
