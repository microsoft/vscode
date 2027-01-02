/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise } from '../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../base/common/lifecycle.js';
import { Schemas } from '../../../base/common/network.js';
import type { BrowserView } from './browserView.js';

/** Loads document favicons and retains the last successful icon while a failed navigation is displayed. */
export class BrowserViewFavicon extends Disposable {

	private _lastSuccessfulUrl: string;
	private _documentFavicon: string | undefined;
	private _value: string | undefined;
	private _failedLoad = false;
	private _pendingFavicons: readonly string[] | undefined;
	private readonly _inFlightImages = new Map<string, Promise<void>>();
	private readonly _loadCancellation = this._register(new MutableDisposable<CancellationTokenSource>());

	private readonly _onDidChange = this._register(new Emitter<string | undefined>());
	readonly onDidChange: Event<string | undefined> = this._onDidChange.event;

	constructor(
		private readonly browser: BrowserView,
	) {
		super();
		this._lastSuccessfulUrl = browser.webContents.getURL();
	}

	get value(): string | undefined {
		return this._value;
	}

	didNavigate(url: string, isSameDocument = false): Promise<boolean> | undefined {
		const previous = URL.parse(this._lastSuccessfulUrl);
		const next = URL.parse(url);
		const sameHost = next?.host === previous?.host;
		const pendingFavicons = this._loadCancellation.value?.token.isCancellationRequested === false ? this._pendingFavicons : undefined;
		if (!isSameDocument) {
			this._loadCancellation.value?.cancel();
		}
		if (!sameHost) {
			this._documentFavicon = undefined;
		}
		this._lastSuccessfulUrl = url;
		this._failedLoad = false;
		this._setValue(this._documentFavicon);
		// Electron doesn't emit another favicon update when the new document advertises the same URLs.
		// Retry only in the same origin, where the new document's requests carry the same cookies as the old one's.
		// Opaque origins all serialize as 'null' and never match, except between file documents.
		const sameOrigin = !!next && !!previous && (next.origin !== 'null'
			? next.origin === previous.origin
			: next.protocol === `${Schemas.file}:` && previous.protocol === next.protocol);
		return !isSameDocument && sameOrigin && pendingFavicons ? this.load(pendingFavicons) : undefined;
	}

	didFailLoad(url: string): void {
		this._loadCancellation.value?.cancel();
		this._failedLoad = true;
		this._setValue(URL.parse(url)?.host === URL.parse(this._lastSuccessfulUrl)?.host ? this._documentFavicon : undefined);
	}

	update(favicon: string | undefined): boolean {
		if (this._failedLoad) {
			return false;
		}
		this._documentFavicon = favicon;
		this._setValue(favicon);
		return true;
	}

	async load(favicons: readonly string[]): Promise<boolean> {
		this._loadCancellation.value?.cancel();
		this._pendingFavicons = favicons;
		const source = this._loadCancellation.value = new CancellationTokenSource();
		const token = source.token;
		try {
			for (const url of favicons) {
				if (token.isCancellationRequested) {
					return false;
				}
				try {
					const favicon = url.startsWith('data:image/') ? url : await this._loadImage(url, token);
					return !token.isCancellationRequested && this.update(favicon);
				} catch {
					// Try the next candidate if this image could not be loaded.
				}
			}
			return !token.isCancellationRequested && this.update(undefined);
		} finally {
			if (this._loadCancellation.value === source) {
				this._pendingFavicons = undefined;
				this._loadCancellation.clear();
			}
		}
	}

	override dispose(): void {
		this._loadCancellation.value?.cancel();
		super.dispose();
	}

	/** Raw, so command interceptors don't see these commands and dispatch stays synchronous. */
	private _sendCommand(method: string, params?: object): Promise<unknown> {
		return this.browser.debugger.sendCommandRaw(method, params);
	}

	private async _getMainFrame() {
		const { frameTree: { frame } } = await this._sendCommand('Page.getFrameTree') as { frameTree: { frame: { id: string; loaderId: string } } };
		return frame;
	}

	/** Loads an image in its document's network context, discarding results from an old document. */
	private async _loadImage(url: string, token: CancellationToken): Promise<string> {
		if (URL.parse(url)?.protocol === `${Schemas.file}:`) {
			// A web document must never use the host's file loader.
			if (this._failedLoad || URL.parse(this._lastSuccessfulUrl)?.protocol !== `${Schemas.file}:`) {
				throw new Error('File favicons require a file document');
			}
			return this._loadFileImage(url, token);
		}

		// CDP can't abort a load, and Chromium's cache lock queues same-URL loads behind it. Wait for a canceled
		// document's load instead of queueing another one behind it on every navigation.
		await this._inFlightImages.get(url);
		const frame = await this._getMainFrame();
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		// frameId targets the current document. Navigation cancels at commit, so don't yield between the check and dispatch.
		const request = this._sendCommand('Network.loadNetworkResource', {
			frameId: frame.id,
			url,
			options: { disableCache: false, includeCredentials: true }
		}) as Promise<{ resource: { success: boolean; httpStatusCode?: number; headers?: Record<string, string>; stream?: string; netErrorName?: string } }>;
		const settled = new DeferredPromise<void>();
		this._inFlightImages.set(url, settled.p);

		let favicon: string;
		let resource: Awaited<typeof request>['resource'] | undefined;
		try {
			resource = (await request).resource;
			if (!resource.success || (resource.httpStatusCode !== undefined && (resource.httpStatusCode < 200 || resource.httpStatusCode >= 300))) {
				throw new Error(`Failed to load favicon: ${resource.netErrorName ?? resource.httpStatusCode}`);
			}
			const type = Object.entries(resource.headers ?? {}).find(([name]) => name.toLowerCase() === 'content-type')?.[1].trim();
			if (!type?.toLowerCase().startsWith('image/')) {
				throw new Error(`Favicon is not an image: ${type}`);
			}
			if (!resource.stream) {
				throw new Error('Favicon response has no stream');
			}

			const chunks: Buffer[] = [];
			let eof = false;
			while (!eof) {
				if (token.isCancellationRequested) {
					throw new CancellationError();
				}
				const chunk = await this._sendCommand('IO.read', { handle: resource.stream }) as { data: string; base64Encoded?: boolean; eof: boolean };
				chunks.push(Buffer.from(chunk.data, chunk.base64Encoded ? 'base64' : 'utf8'));
				eof = chunk.eof;
			}
			favicon = `data:${type};base64,${Buffer.concat(chunks).toString('base64')}`;
		} finally {
			try {
				if (resource?.stream) {
					await this._sendCommand('IO.close', { handle: resource.stream });
				}
			} finally {
				if (this._inFlightImages.get(url) === settled.p) {
					this._inFlightImages.delete(url);
				}
				settled.complete();
			}
		}

		const currentFrame = await this._getMainFrame();
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (currentFrame.id !== frame.id || currentFrame.loaderId !== frame.loaderId) {
			throw new Error('Favicon document changed during loading');
		}
		return favicon;
	}

	/** CDP cannot load file URLs; use the session's trust-checked file handler. */
	private async _loadFileImage(url: string, token: CancellationToken): Promise<string> {
		const lifetime = new DisposableStore();
		try {
			const response = await this.browser.webContents.session.fetch(url, {
				redirect: 'error',
				signal: CancellationToken.toAbortSignal(token, lifetime)
			});
			if (!response.ok) {
				throw new Error(`Failed to load favicon: ${response.status}`);
			}
			const type = response.headers.get('content-type');
			if (!type?.toLowerCase().startsWith('image/')) {
				throw new Error(`Favicon is not an image: ${type}`);
			}
			const buffer = await response.arrayBuffer();
			return `data:${type};base64,${Buffer.from(buffer).toString('base64')}`;
		} finally {
			lifetime.dispose();
		}
	}

	private _setValue(favicon: string | undefined): void {
		if (this._value !== favicon) {
			this._value = favicon;
			this._onDidChange.fire(favicon);
		}
	}
}
