/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { CancellationError, isCancellationError } from '../../../base/common/errors.js';
import { Disposable, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { isWindows } from '../../../base/common/platform.js';
import { ILifecycleMainService } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../log/common/log.js';
import { IBrowserWebSso, defaultSsoUrls, describeSignInRequest, formatSsoUrlPatterns, IPlatformWebSsoProvider, ISsoUrlPattern, IWebSsoCredentials, matchesSsoUrlPatterns, parseSsoUrlPatterns } from '../common/browserWebSso.js';
import { BrowserSessionSso } from './browserSessionSso.js';
import { MacEnterpriseSsoProvider, readMacSsoUrls } from './macEnterpriseSsoProvider.js';
import { readWindowsSsoUrls, WindowsWebSsoProvider } from './windowsWebSsoProvider.js';

/**
 * Obtains Microsoft Entra web SSO credentials from the operating system: the Windows web account API on Windows, and
 * the Microsoft Enterprise SSO plug-in on macOS. Only created on those platforms, when the setting enables it; the
 * platform provider is created on the first sign-in request.
 */
export class BrowserWebSso extends Disposable implements IBrowserWebSso {

	private readonly views = new Map<number, () => boolean>();
	private provider: Promise<IPlatformWebSsoProvider> | undefined;
	private ssoUrlPatterns: Promise<readonly ISsoUrlPattern[]> | undefined;
	private nextRequestId = 0;

	constructor(
		@ILogService private readonly logService: ILogService,
		@ILifecycleMainService private readonly lifecycleMainService: ILifecycleMainService,
	) {
		super();
		this._register(toDisposable(() => this.views.clear()));
	}

	/** Starts adding credentials to the sign-in requests of eligible views in an Electron session, while `isEnabled` holds. */
	attachSession(electronSession: Electron.Session, isEnabled: () => boolean): BrowserSessionSso {
		return new BrowserSessionSso(electronSession, this, isEnabled, this.logService);
	}

	registerView(webContentsId: number, isEligible: () => boolean): IDisposable {
		this.views.set(webContentsId, isEligible);
		return toDisposable(() => this.views.delete(webContentsId));
	}

	isEligible(webContentsId: number | undefined): boolean {
		return webContentsId !== undefined && this.views.get(webContentsId)?.() === true;
	}

	async isSsoUrl(url: string): Promise<boolean> {
		return matchesSsoUrlPatterns(url, await this.getSsoUrlPatterns());
	}

	async acquireSsoCredentials(url: string, token: CancellationToken): Promise<IWebSsoCredentials> {
		if (!await this.isSsoUrl(url)) {
			throw new Error('Web SSO is not available for this request.');
		}
		const id = ++this.nextRequestId;
		const started = Date.now();
		this.logService.info(`[BrowserWebSso] #${id} Requesting sign-in credentials for ${describeSignInRequest(url)}.`);
		try {
			const provider = await this.getProvider();
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			const { result, details } = await provider.acquire(url, token);
			const received = [...Object.keys(result.headers).map(name => `header ${name}`), ...Object.keys(result.cookies).map(name => `cookie ${name}`)];
			this.logService.info(`[BrowserWebSso] #${id} ${received.length ? `Received ${received.join(', ')}` : 'Received no credentials'} after ${Date.now() - started}ms; ${details}.`);
			if (result.rejected.length) {
				this.logService.warn(`[BrowserWebSso] #${id} Ignored invalid entries: ${result.rejected.join('; ')}.`);
			}
			return { headers: result.headers, cookies: result.cookies };
		} catch (error) {
			if (isCancellationError(error)) {
				this.logService.info(`[BrowserWebSso] #${id} Cancelled after ${Date.now() - started}ms.`);
			} else {
				this.logService.warn(`[BrowserWebSso] #${id} Failed after ${Date.now() - started}ms: ${toErrorMessage(error)}`);
			}
			throw error;
		}
	}

	/** Reads the sign-in URLs that the operating system handles, once, falling back to well-known ones. */
	private getSsoUrlPatterns(): Promise<readonly ISsoUrlPattern[]> {
		this.ssoUrlPatterns ??= (async () => {
			let source: string;
			let patterns: ISsoUrlPattern[] = [];
			try {
				if (isWindows) {
					patterns = parseSsoUrlPatterns(await readWindowsSsoUrls());
					source = 'Windows registry';
				} else {
					const { urls, details } = await readMacSsoUrls();
					patterns = parseSsoUrlPatterns(urls);
					source = details;
				}
			} catch (error) {
				source = `unreadable: ${toErrorMessage(error)}`;
			}
			if (!patterns.length) {
				patterns = parseSsoUrlPatterns(defaultSsoUrls);
				source = `defaults; none reported by the OS (${source})`;
			}
			this.logService.info(`[BrowserWebSso] Sign-in URLs: ${formatSsoUrlPatterns(patterns)} (${source}).`);
			return patterns;
		})();
		return this.ssoUrlPatterns;
	}

	private getProvider(): Promise<IPlatformWebSsoProvider> {
		this.provider ??= this.createProvider().then(provider => {
			if (this._store.isDisposed) {
				provider.dispose();
				throw new Error('The web SSO service was disposed.');
			}
			return this._register(provider);
		}, error => {
			this.logService.error(`[BrowserWebSso] Unable to initialize operating system sign-in: ${toErrorMessage(error)}`);
			throw error;
		});
		return this.provider;
	}

	private async createProvider(): Promise<IPlatformWebSsoProvider> {
		if (isWindows) {
			return new WindowsWebSsoProvider(this.logService, this.lifecycleMainService);
		}
		return MacEnterpriseSsoProvider.create(this.logService);
	}
}
