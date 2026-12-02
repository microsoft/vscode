/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { ISessionPortItem } from '../../../../../workbench/contrib/sessions/common/sessionPorts.js';
import { getSessionDesktopWebSocketUrl, SessionDesktopViewer, type SessionDesktopViewerState } from '../../browser/sessionDesktopViewer.js';

type RfbOptions = { readonly shared: boolean; readonly wsProtocols: readonly string[] };

class TestRfb extends EventTarget {

	viewOnly = false;
	focusOnClick = true;
	scaleViewport = false;
	resizeSession = true;
	disconnectCount = 0;

	constructor(
		readonly container: HTMLElement,
		readonly url: string,
		readonly options: RfbOptions,
	) {
		super();
	}

	/** Like noVNC, a disconnect the viewer asks for is clean. */
	disconnect(): void {
		this.disconnectCount++;
		this.closed(true);
	}

	closed(clean: boolean): void {
		this.dispatchEvent(new CustomEvent('disconnect', { detail: { clean } }));
	}
}

suite('SessionDesktopViewer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const item: ISessionPortItem = { portsId: 'environment-1', port: 6080, url: 'https://desktop.example/vnc?tunnel=1#screen' };

	function createViewer(target = item): { viewer: SessionDesktopViewer; states: SessionDesktopViewerState[]; rfb: () => TestRfb | undefined } {
		const states: SessionDesktopViewerState[] = [];
		let rfb: TestRfb | undefined;
		const viewer = store.add(new SessionDesktopViewer(document.createElement('div'), target, state => states.push(state), async () => {
			return class extends TestRfb {
				constructor(container: HTMLElement, url: string, options: RfbOptions) {
					super(container, url, options);
					rfb = this;
				}
			};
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

	test('rejects other ports, non-HTTPS addresses and addresses with credentials', () => {
		assert.throws(() => getSessionDesktopWebSocketUrl({ ...item, port: 6081 }), /Only forwarded port 6080/);
		assert.throws(() => getSessionDesktopWebSocketUrl({ ...item, url: 'http://desktop.example/vnc' }), /uses http: instead of https:/);
		assert.throws(() => getSessionDesktopWebSocketUrl({ ...item, url: 'https://user:password@desktop.example/vnc' }), /contains credentials/);
	});

	test('reports why the desktop could not be shown', async () => {
		const invalid = createViewer({ ...item, url: 'http://desktop.example/vnc' });
		await invalid.viewer.connect();

		const unavailableStates: SessionDesktopViewerState[] = [];
		const unavailable = store.add(new SessionDesktopViewer(document.createElement('div'), item, state => unavailableStates.push(state), () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'))));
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
		const viewer = store.add(new SessionDesktopViewer(document.createElement('div'), target, state => states.push(state), async () => class extends TestRfb {
			constructor(container: HTMLElement, url: string, options: RfbOptions) {
				super(container, url, options);
				throw new Error(`Failed to open ${url}`);
			}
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
});
