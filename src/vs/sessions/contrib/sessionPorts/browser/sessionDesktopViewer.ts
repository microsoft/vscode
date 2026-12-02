/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { resolveAmdNodeModulePath } from '../../../../amdX.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { ISessionPortItem, ISessionPorts, SessionPortWebSocketResult } from '../../../../workbench/contrib/sessions/common/sessionPorts.js';

/** The port a computer-use sandbox serves its desktop on, as a VNC WebSocket endpoint. */
export const SESSION_DESKTOP_PORT = 6080;

interface IRfb {
	viewOnly: boolean;
	focusOnClick: boolean;
	scaleViewport: boolean;
	resizeSession: boolean;
	addEventListener(type: string, listener: (event: Event) => void): void;
	disconnect(): void;
}

interface IRfbConstructor {
	new(container: HTMLElement, url: string, options: { readonly shared: boolean; readonly wsProtocols: readonly string[] }): IRfb;
}

type SessionDesktopRfbLoader = () => Promise<IRfbConstructor>;

export interface ISessionDesktopViewerOptions {
	/** The ports the item belongs to. When they can open WebSockets with credentials, the viewer connects through them. */
	readonly ports?: Pick<ISessionPorts, 'openWebSocket'>;
	readonly loadRfb?: SessionDesktopRfbLoader;
}

const RFB_PROTOCOLS: readonly string[] = ['binary'];

/**
 * Why the desktop can't be shown:
 * - `invalidAddress`: the forwarded address isn't an HTTPS address that can be opened as a WebSocket.
 * - `viewerUnavailable`: the VNC viewer couldn't be loaded.
 * - `connectionFailed`: the connection closed before the desktop was shown, as when the WebSocket is refused.
 * - `signInRequired`, `unauthorized`: there's no credential for the forwarded port, or the port rejected it.
 * - `notForwarded`: the port is no longer forwarded.
 * - `notListening`: the port is forwarded, but nothing accepted the connection, as when the desktop isn't running.
 * - `unsupported`: this window can't open the forwarded port with the credentials it requires.
 * - `credentialsRequired`, `serverVerification`: the VNC server requires a step this preview doesn't support.
 * - `securityFailure`: the VNC server rejected the connection.
 */
export type SessionDesktopErrorReason = 'invalidAddress' | 'viewerUnavailable' | 'connectionFailed' | 'signInRequired' | 'unauthorized' | 'notForwarded' | 'notListening' | 'unsupported' | 'credentialsRequired' | 'serverVerification' | 'securityFailure';

export type SessionDesktopViewerState =
	| { readonly kind: 'connecting' }
	| { readonly kind: 'connected' }
	| { readonly kind: 'disconnected' }
	/** `detail` is for the log. It never contains the forwarded address. */
	| { readonly kind: 'error'; readonly reason: SessionDesktopErrorReason; readonly detail?: string };

async function loadNoVncRfb(): Promise<IRfbConstructor> {
	const url = resolveAmdNodeModulePath('@novnc/novnc', 'core/rfb.js');
	const module = await import(/* webpackIgnore: true */ /* @vite-ignore */ `${url}`) as { default: IRfbConstructor };
	return module.default;
}

function errorState(reason: SessionDesktopErrorReason, detail: string | undefined): SessionDesktopViewerState {
	return detail === undefined ? { kind: 'error', reason } : { kind: 'error', reason, detail };
}

function errorDetail(error: unknown): string {
	return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** The WebSocket address of a forwarded desktop port. Throws, without the address in the message, when it can't be used. */
export function getSessionDesktopWebSocketUrl(item: ISessionPortItem): string {
	if (item.port !== SESSION_DESKTOP_PORT) {
		throw new Error(`Only forwarded port ${SESSION_DESKTOP_PORT} can be used as a desktop stream.`);
	}

	let url: URL;
	try {
		url = new URL(item.url);
	} catch {
		throw new Error('The forwarded address is not a valid URL.');
	}
	if (url.protocol !== 'https:') {
		throw new Error(`The forwarded address uses ${url.protocol} instead of https:.`);
	}
	if (url.username || url.password) {
		throw new Error('The forwarded address contains credentials.');
	}

	url.protocol = 'wss:';
	// A WebSocket address can't have a fragment.
	url.hash = '';
	return url.toString();
}

/** Shows the desktop of a forwarded VNC WebSocket port in a container, without sending input to it. */
export class SessionDesktopViewer extends Disposable {

	private disposed = false;
	private ended = false;

	constructor(
		private readonly container: HTMLElement,
		private readonly item: ISessionPortItem,
		private readonly onDidChangeState: (state: SessionDesktopViewerState) => void,
		private readonly options: ISessionDesktopViewerOptions = {},
	) {
		super();
	}

	/** Connects once. Failures are reported as an `error` state rather than thrown. */
	async connect(): Promise<void> {
		let url: string;
		try {
			url = getSessionDesktopWebSocketUrl(this.item);
		} catch (error) {
			this.end(errorState('invalidAddress', errorDetail(error)));
			return;
		}

		this.setState({ kind: 'connecting' });

		let Rfb: IRfbConstructor;
		try {
			Rfb = await (this.options.loadRfb ?? loadNoVncRfb)();
		} catch (error) {
			this.end(errorState('viewerUnavailable', errorDetail(error)));
			return;
		}
		if (this.disposed || this.ended) {
			return;
		}

		// Open the forwarded port last, as it waits only briefly for the viewer to connect.
		const ports = this.options.ports;
		if (ports?.openWebSocket) {
			const cts = new CancellationTokenSource();
			this._register(toDisposable(() => cts.dispose(true)));
			let result: SessionPortWebSocketResult;
			try {
				result = await ports.openWebSocket(this.item, RFB_PROTOCOLS, cts.token);
			} catch {
				// The error can contain the forwarded address.
				this.end({ kind: 'error', reason: 'connectionFailed' });
				return;
			}
			if (result.kind !== 'done') {
				const reason = getWebSocketErrorReason(result);
				if (reason) {
					this.end({ kind: 'error', reason });
				}
				return;
			}
			if (this.disposed || this.ended) {
				result.value.dispose();
				return;
			}
			this._register(result.value);
			url = result.value.url;
		}

		let rfb: IRfb;
		try {
			rfb = new Rfb(this.container, url, { shared: true, wsProtocols: RFB_PROTOCOLS });
		} catch {
			// Constructor errors can contain the forwarded address and its credentials.
			this.end({ kind: 'error', reason: 'connectionFailed' });
			return;
		}
		let closed = false;
		this._register(toDisposable(() => {
			if (!closed) {
				closed = true;
				rfb.disconnect();
			}
		}));
		rfb.viewOnly = true;
		rfb.focusOnClick = false;
		rfb.scaleViewport = true;
		rfb.resizeSession = false;

		let connected = false;
		const fail = (reason: SessionDesktopErrorReason, detail?: string, disconnect = true) => {
			if (this.end(errorState(reason, detail)) && disconnect && !closed) {
				closed = true;
				rfb.disconnect();
			}
		};
		rfb.addEventListener('connect', () => {
			connected = true;
			this.setState({ kind: 'connected' });
		});
		rfb.addEventListener('disconnect', () => {
			closed = true;
			if (connected) {
				this.end({ kind: 'disconnected' });
			} else {
				fail('connectionFailed', 'The connection closed before the desktop was shown.', false);
			}
		});
		rfb.addEventListener('credentialsrequired', () => fail('credentialsRequired'));
		rfb.addEventListener('serververification', () => fail('serverVerification'));
		// The viewer closes the connection itself after a security failure.
		rfb.addEventListener('securityfailure', event => fail('securityFailure', securityFailureDetail(event), false));
	}

	private setState(state: SessionDesktopViewerState): void {
		if (!this.disposed && !this.ended) {
			this.onDidChangeState(state);
		}
	}

	/** Reports the final state. Returns whether it was reported, as only the first final state is. */
	private end(state: SessionDesktopViewerState): boolean {
		if (this.disposed || this.ended) {
			return false;
		}
		this.ended = true;
		this.onDidChangeState(state);
		return true;
	}

	override dispose(): void {
		this.disposed = true;
		super.dispose();
	}
}

/** The error to report when the forwarded port couldn't be opened, or `undefined` when opening it was cancelled. */
function getWebSocketErrorReason(result: Exclude<SessionPortWebSocketResult, { readonly kind: 'done' }>): SessionDesktopErrorReason | undefined {
	switch (result.kind) {
		case 'signInRequired':
		case 'unauthorized':
		case 'notForwarded':
		case 'notListening':
		case 'unsupported':
			return result.kind;
		case 'failed':
			return 'connectionFailed';
		case 'cancelled':
			return undefined;
	}
}

function securityFailureDetail(event: Event): string | undefined {
	const status = (event as CustomEvent<{ readonly status?: number } | undefined>).detail?.status;
	// Server-provided reason text may echo the forwarded address.
	return typeof status === 'number' && Number.isInteger(status) ? `status ${status}` : undefined;
}
