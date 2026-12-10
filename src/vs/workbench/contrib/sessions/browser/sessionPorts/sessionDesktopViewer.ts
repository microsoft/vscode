/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { resolveAmdNodeModulePath } from '../../../../../amdX.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import type { ISessionPortItem, ISessionPorts, ISessionPortWebSocket, SessionPortWebSocketResult } from '../../../../services/sessions/common/sessionPorts.js';

/** The port a computer-use sandbox serves its desktop on, as a VNC WebSocket endpoint that ignores input. */
export const SESSION_DESKTOP_PORT = 6080;

/** The port a computer-use sandbox serves its desktop on for control, as a VNC WebSocket endpoint that accepts input. */
export const SESSION_DESKTOP_CONTROL_PORT = 6081;

/** The X11 keysyms and key codes of the modifier keys, released when control ends so that none stays held on the desktop. */
const MODIFIER_KEYS: readonly (readonly [keysym: number, code: string])[] = [
	[0xffe1, 'ShiftLeft'],
	[0xffe2, 'ShiftRight'],
	[0xffe3, 'ControlLeft'],
	[0xffe4, 'ControlRight'],
	[0xffe9, 'AltLeft'],
	[0xffea, 'AltRight'],
	// noVNC maps Option and AltGr to Mode_switch and ISO_Level3_Shift on keysym-based servers.
	[0xff7e, 'AltLeft'],
	[0xfe03, 'AltRight'],
	[0xffeb, 'MetaLeft'],
	[0xffec, 'MetaRight'],
];

interface IRfb {
	viewOnly: boolean;
	focusOnClick: boolean;
	scaleViewport: boolean;
	resizeSession: boolean;
	addEventListener(type: string, listener: (event: Event) => void): void;
	focus(): void;
	sendKey(keysym: number, code: string, down: boolean): void;
	disconnect(): void;
}

interface IRfbConstructor {
	new(container: HTMLElement, url: string, options: { readonly shared: boolean; readonly wsProtocols: readonly string[] }): IRfb;
}

type SessionDesktopRfbLoader = () => Promise<IRfbConstructor>;

export interface ISessionDesktopViewerOptions {
	/** The ports the item belongs to. When they can open WebSockets with credentials, the viewer connects through them. */
	readonly ports?: Pick<ISessionPorts, 'openWebSocket'>;
	/** Whether keyboard and mouse input is sent to the desktop once it is shown. Requires {@link SESSION_DESKTOP_CONTROL_PORT}. */
	readonly interactive?: boolean;
	readonly sameMachineAs?: ISessionPortItem;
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

/**
 * The WebSocket address of a forwarded desktop port: {@link SESSION_DESKTOP_CONTROL_PORT} when input is sent to the
 * desktop, otherwise {@link SESSION_DESKTOP_PORT}. Throws, without the address in the message, when it can't be used.
 */
export function getSessionDesktopWebSocketUrl(item: ISessionPortItem, interactive = false): string {
	if (interactive && item.port !== SESSION_DESKTOP_CONTROL_PORT) {
		throw new Error(`Only forwarded port ${SESSION_DESKTOP_CONTROL_PORT} can be used to control a desktop.`);
	}
	if (!interactive && item.port !== SESSION_DESKTOP_PORT) {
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

/**
 * Shows the desktop of a forwarded VNC WebSocket port in a container. Sends keyboard and mouse input to it only when
 * {@link ISessionDesktopViewerOptions.interactive interactive}, and only once it is shown.
 */
export class SessionDesktopViewer extends Disposable {

	private disposed = false;
	private ended = false;
	/** The viewer, once the desktop is shown. */
	private shown: IRfb | undefined;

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
		const interactive = !!this.options.interactive;
		let url: string;
		try {
			url = getSessionDesktopWebSocketUrl(this.item, interactive);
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
		const pendingRelay = this._register(new MutableDisposable<ISessionPortWebSocket>());
		const ports = this.options.ports;
		if (ports?.openWebSocket) {
			const cts = new CancellationTokenSource();
			this._register(toDisposable(() => cts.dispose(true)));
			let result: SessionPortWebSocketResult;
			try {
				result = await ports.openWebSocket(this.item, RFB_PROTOCOLS, cts.token, this.options.sameMachineAs);
			} catch {
				// The error can contain the forwarded address.
				this.end({ kind: 'error', reason: 'connectionFailed' });
				return;
			}
			if (result.kind !== 'done') {
				this.end({ kind: 'error', reason: getWebSocketErrorReason(result) });
				return;
			}
			if (this.disposed || this.ended) {
				result.value.dispose();
				return;
			}
			pendingRelay.value = result.value;
			url = result.value.url;
		}

		let rfb: IRfb;
		try {
			rfb = new Rfb(this.container, url, { shared: true, wsProtocols: RFB_PROTOCOLS });
		} catch {
			// Constructor errors can contain the forwarded address and its credentials.
			pendingRelay.clear();
			this.end({ kind: 'error', reason: 'connectionFailed' });
			return;
		}
		let closed = false;
		let connected = false;
		let connectedRelay: ISessionPortWebSocket | undefined;
		this._register(toDisposable(() => {
			this.shown = undefined;
			if (!closed) {
				closed = true;
				// Keys that are down when control ends, such as Shift of Shift+Escape, are never released otherwise, as the
				// viewer only sends input while connected.
				if (interactive && connected) {
					for (const [keysym, code] of MODIFIER_KEYS) {
						rfb.sendKey(keysym, code, false);
					}
				}
				rfb.disconnect();
			}
		}));
		// Input is sent only once the desktop is shown.
		rfb.viewOnly = true;
		rfb.focusOnClick = false;
		rfb.scaleViewport = true;
		rfb.resizeSession = false;

		const fail = (reason: SessionDesktopErrorReason, detail?: string, disconnect = true) => {
			if (this.end(errorState(reason, detail)) && disconnect && !closed) {
				closed = true;
				rfb.disconnect();
			}
		};
		rfb.addEventListener('connect', () => {
			connected = true;
			// Let RFB flush its key releases before closing the connected relay over a separate IPC channel.
			connectedRelay = pendingRelay.clearAndLeak();
			this.shown = rfb;
			if (interactive) {
				rfb.viewOnly = false;
				rfb.focusOnClick = true;
			}
			this.setState({ kind: 'connected' });
		});
		rfb.addEventListener('disconnect', () => {
			closed = true;
			connectedRelay?.dispose();
			connectedRelay = undefined;
			pendingRelay.clear();
			this.shown = undefined;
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

	/** Moves keyboard focus to the desktop once it is shown, so that an interactive viewer sends keys to it. */
	focus(): void {
		this.shown?.focus();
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

function getWebSocketErrorReason(result: Exclude<SessionPortWebSocketResult, { readonly kind: 'done' }>): SessionDesktopErrorReason {
	switch (result.kind) {
		case 'signInRequired':
		case 'unauthorized':
		case 'notForwarded':
		case 'notListening':
		case 'unsupported':
			return result.kind;
		case 'failed':
		case 'cancelled':
			return 'connectionFailed';
	}
}

function securityFailureDetail(event: Event): string | undefined {
	const status = (event as CustomEvent<{ readonly status?: number } | undefined>).detail?.status;
	// Server-provided reason text may echo the forwarded address.
	return typeof status === 'number' && Number.isInteger(status) ? `status ${status}` : undefined;
}
