/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { resolveAmdNodeModulePath } from '../../../../../amdX.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import type { ISessionPortItem } from '../../common/sessionPorts.js';

const SESSION_DESKTOP_PORT = 6080;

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

export type SessionDesktopViewerState =
	| { readonly kind: 'connecting' }
	| { readonly kind: 'connected' }
	| { readonly kind: 'disconnected' }
	| { readonly kind: 'error'; readonly reason: 'credentialsRequired' | 'serverVerification' | 'securityFailure' | 'connectionFailed' };

async function loadNoVncRfb(): Promise<IRfbConstructor> {
	const url = resolveAmdNodeModulePath('@novnc/novnc', 'core/rfb.js');
	const module = await import(/* webpackIgnore: true */ /* @vite-ignore */ `${url}`) as { default: IRfbConstructor };
	return module.default;
}

export function getSessionDesktopWebSocketUrl(item: ISessionPortItem): string {
	if (item.port !== SESSION_DESKTOP_PORT) {
		throw new Error('Only forwarded port 6080 can be used as a desktop stream.');
	}

	const url = new URL(item.url);
	if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.search || url.hash) {
		throw new Error('The forwarded address is not a valid private desktop URL.');
	}

	url.protocol = 'wss:';
	return url.toString();
}

export class SessionDesktopViewer extends Disposable {

	private disposed = false;

	constructor(
		private readonly container: HTMLElement,
		private readonly item: ISessionPortItem,
		private readonly onDidChangeState: (state: SessionDesktopViewerState) => void,
		private readonly loadRfb: SessionDesktopRfbLoader = loadNoVncRfb,
	) {
		super();
	}

	async connect(): Promise<void> {
		const url = getSessionDesktopWebSocketUrl(this.item);
		this.onDidChangeState({ kind: 'connecting' });

		const Rfb = await this.loadRfb();
		if (this.disposed) {
			return;
		}

		const rfb = new Rfb(this.container, url, { shared: true, wsProtocols: ['binary'] });
		this._register(toDisposable(() => rfb.disconnect()));
		rfb.viewOnly = true;
		rfb.focusOnClick = false;
		rfb.scaleViewport = true;
		rfb.resizeSession = false;

		let failure: SessionDesktopViewerState | undefined;
		rfb.addEventListener('connect', () => {
			if (!this.disposed && !failure) {
				this.onDidChangeState({ kind: 'connected' });
			}
		});
		rfb.addEventListener('disconnect', () => {
			if (!this.disposed && !failure) {
				this.onDidChangeState({ kind: 'disconnected' });
			}
		});

		const fail = (reason: Extract<SessionDesktopViewerState, { kind: 'error' }>['reason']) => {
			if (this.disposed || failure) {
				return;
			}
			failure = { kind: 'error', reason };
			this.onDidChangeState(failure);
			rfb.disconnect();
		};
		rfb.addEventListener('credentialsrequired', () => fail('credentialsRequired'));
		rfb.addEventListener('serververification', () => fail('serverVerification'));
		rfb.addEventListener('securityfailure', () => fail('securityFailure'));
	}

	override dispose(): void {
		this.disposed = true;
		super.dispose();
	}
}
