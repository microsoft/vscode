/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../base/common/cancellation.js';
import { isCancellationError } from '../../../base/common/errors.js';
import { ILogService } from '../../log/common/log.js';
import { IBrowserWebSso, mergeRequestCookies, removeRequestCookies, WebSsoCookies } from '../common/browserWebSso.js';

/** Only navigations can carry sign-in credentials. */
const navigationFilter: Electron.WebRequestFilter = { urls: ['http://*/*', 'https://*/*'], types: ['mainFrame', 'subFrame'] };

/**
 * Adds operating system sign-in credentials to sign-in navigations of an Electron session: headers, and cookies in the
 * `Cookie` header. Added headers are removed from other navigations, and added cookies from the redirects of the
 * request that received them.
 */
export class BrowserSessionSso {
	private readonly pending = new Map<number, CancellationTokenSource>();
	private readonly headerNames = new Set(['x-ms-refreshtokencredential', 'x-ms-devicecredential']);
	private readonly addedCookies = new Map<number, WebSsoCookies>();

	constructor(
		electronSession: Electron.Session,
		private readonly ssoService: IBrowserWebSso,
		private readonly isEnabled: () => boolean,
		private readonly logService: ILogService,
	) {
		electronSession.webRequest.onBeforeSendHeaders(navigationFilter, (details, callback) => {
			void this.handle(details, callback);
		});
		electronSession.webRequest.onCompleted(navigationFilter, details => this.finish(details.id));
		electronSession.webRequest.onErrorOccurred(navigationFilter, details => this.finish(details.id));
		electronSession.webRequest.onBeforeRedirect(navigationFilter, details => this.cancel(details.id));
	}

	private cancel(id: number): void {
		const pending = this.pending.get(id);
		this.pending.delete(id);
		pending?.dispose(true);
	}

	private finish(id: number): void {
		this.cancel(id);
		this.addedCookies.delete(id);
	}

	private async handle(details: Electron.OnBeforeSendHeadersListenerDetails, callback: (response: Electron.BeforeSendResponse) => void): Promise<void> {
		const headers = { ...details.requestHeaders };
		for (const name of Object.keys(headers)) {
			if (this.headerNames.has(name.toLowerCase())) {
				delete headers[name];
			}
		}
		const previousCookies = this.addedCookies.get(details.id);
		if (previousCookies) {
			this.addedCookies.delete(details.id);
			const name = findHeader(headers, 'cookie');
			if (name) {
				const remaining = removeRequestCookies(headers[name], previousCookies);
				if (remaining === undefined) {
					delete headers[name];
				} else {
					headers[name] = remaining;
				}
			}
		}
		if (!this.isEnabled() || !this.ssoService.isEligible(details.webContentsId)) {
			callback({ requestHeaders: headers });
			return;
		}
		this.cancel(details.id);
		const source = new CancellationTokenSource();
		this.pending.set(details.id, source);
		try {
			if (!await this.ssoService.isSsoUrl(details.url)) {
				callback({ requestHeaders: headers });
				return;
			}
			const { headers: additions, cookies } = await this.ssoService.acquireSsoCredentials(details.url, source.token);
			if (source.token.isCancellationRequested || !this.isEnabled() || !this.ssoService.isEligible(details.webContentsId)) {
				callback({ cancel: true });
				return;
			}
			const names = Object.keys(additions);
			for (const name of names) {
				this.headerNames.add(name);
			}
			Object.assign(headers, additions);
			const cookieNames = Object.keys(cookies);
			if (cookieNames.length) {
				const name = findHeader(headers, 'cookie') ?? 'Cookie';
				headers[name] = mergeRequestCookies(headers[name], cookies);
				this.addedCookies.set(details.id, cookies);
			}
			const added = [...names.map(name => `header ${name}`), ...cookieNames.map(name => `cookie ${name}`)];
			if (added.length) {
				this.logService.info(`[BrowserWebSso] Attached ${added.join(', ')} to a ${details.resourceType} sign-in request.`);
			} else {
				this.logService.info('[BrowserWebSso] No operating system sign-in credentials are available; continuing normal sign-in.');
			}
			callback({ requestHeaders: headers });
		} catch (error) {
			if (source.token.isCancellationRequested || isCancellationError(error)) {
				callback({ cancel: true });
			} else {
				this.logService.warn('[BrowserWebSso] Continuing normal sign-in without operating system sign-in credentials.');
				callback({ requestHeaders: headers });
			}
		} finally {
			if (this.pending.get(details.id) === source) {
				this.pending.delete(details.id);
			}
			source.dispose();
		}
	}
}

function findHeader(headers: Record<string, string>, lowercaseName: string): string | undefined {
	return Object.keys(headers).find(name => name.toLowerCase() === lowercaseName);
}
