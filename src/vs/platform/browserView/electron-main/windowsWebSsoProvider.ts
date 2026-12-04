/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, disposableTimeout } from '../../../base/common/async.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { isObject } from '../../../base/common/types.js';
import { ILifecycleMainService } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../log/common/log.js';
import { NullTelemetryService } from '../../telemetry/common/telemetryUtils.js';
import { UtilityProcess } from '../../utilityProcess/electron-main/utilityProcess.js';
import { formatHResult, getProofOfPossessionCredentials, IPlatformWebSsoOutcome, IPlatformWebSsoProvider, isProofOfPossessionCookieList, IWindowsWebSsoRequest, WindowsWebSsoResponse } from '../common/browserWebSso.js';

const requestTimeoutMs = 5000;
const startTimeoutMs = 10000;

/** Registry values where Windows publishes the Microsoft sign-in URLs it handles, as read by Chromium's `CloudApProviderWin`. */
const signInUrlRegistryValues: readonly (readonly ['HKEY_LOCAL_MACHINE' | 'HKEY_CURRENT_USER', string, string])[] = [
	['HKEY_LOCAL_MACHINE', 'SOFTWARE\\Microsoft\\IdentityStore\\LoadParameters\\{B16898C6-A148-4967-9171-64D755DA8520}', 'LoginUri'],
	['HKEY_LOCAL_MACHINE', 'SOFTWARE\\Microsoft\\IdentityStore\\Providers\\{B16898C6-A148-4967-9171-64D755DA8520}\\LoadParameters', 'LoginUri'],
	['HKEY_CURRENT_USER', 'Software\\Microsoft\\Windows\\CurrentVersion\\AAD\\Package', 'LoginUri'],
	['HKEY_LOCAL_MACHINE', 'SOFTWARE\\Microsoft\\IdentityCRL', 'LoginUrl'],
];

/** Reads the Microsoft sign-in URLs that Windows reports handling single sign-on for. */
export async function readWindowsSsoUrls(): Promise<string[]> {
	const registry = await import('@vscode/windows-registry');
	const urls: string[] = [];
	for (const [hive, path, name] of signInUrlRegistryValues) {
		try {
			const value = registry.GetStringRegKey(hive, path, name);
			if (value) {
				urls.push(value);
			}
		} catch {
			// The key does not exist on this machine.
		}
	}
	return urls;
}

interface IPendingRequest {
	readonly url: string;
	readonly result: DeferredPromise<IPlatformWebSsoOutcome>;
	readonly store: DisposableStore;
}

/**
 * Obtains web SSO headers from the Windows web account API. The native calls block, so they run in a dedicated
 * utility process that is started on first use and restarted after it exits or hangs.
 */
export class WindowsWebSsoProvider extends Disposable implements IPlatformWebSsoProvider {

	private readonly processStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly pending = new Map<number, IPendingRequest>();
	private utility: UtilityProcess | undefined;
	private ready: Promise<void> | undefined;
	private nextId = 0;

	constructor(
		private readonly logService: ILogService,
		private readonly lifecycleMainService: ILifecycleMainService,
	) {
		super();
		this._register(toDisposable(() => this.rejectPending(new Error('The web SSO provider was disposed.'))));
	}

	async acquire(url: string, token: CancellationToken): Promise<IPlatformWebSsoOutcome> {
		this.ready ??= this.start();
		await this.ready;
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const id = ++this.nextId;
		const request: IPendingRequest = { url, result: new DeferredPromise(), store: new DisposableStore() };
		this.pending.set(id, request);
		request.store.add(token.onCancellationRequested(() => this.settle(id, new CancellationError())));
		request.store.add(disposableTimeout(() => {
			this.logService.warn(`[BrowserWebSso] Windows web account API did not respond within ${requestTimeoutMs}ms; restarting its process.`);
			this.settle(id, new Error(`Windows web account API timed out after ${requestTimeoutMs}ms.`));
			this.stop(new Error('The Windows web SSO process was restarted after a timeout.'));
		}, requestTimeoutMs));
		const message: IWindowsWebSsoRequest = { type: 'acquire', id, url };
		if (!this.utility?.postMessage(message)) {
			this.settle(id, new Error('The Windows web SSO process is not running.'));
		}
		return request.result.p;
	}

	private start(): Promise<void> {
		const store = new DisposableStore();
		this.processStore.value = store;
		const utility = store.add(new UtilityProcess(this.logService, NullTelemetryService, this.lifecycleMainService));
		store.add(toDisposable(() => utility.kill()));
		this.utility = utility;
		const ready = new DeferredPromise<void>();
		store.add(disposableTimeout(() => {
			if (!ready.isSettled) {
				this.stop(new Error(`The Windows web SSO process did not start within ${startTimeoutMs}ms.`), ready);
			}
		}, startTimeoutMs));
		store.add(utility.onMessage(value => this.onMessage(value, ready)));
		const exited = (reason: string) => {
			this.logService.warn(`[BrowserWebSso] Windows web SSO process ${reason}; it will restart on the next sign-in request.`);
			this.stop(new Error(`The Windows web SSO process ${reason}.`), ready);
		};
		store.add(utility.onExit(event => exited(`exited with code ${event.code}`)));
		store.add(utility.onCrash(event => exited(`crashed (${event.reason}, code ${event.code})`)));
		if (!utility.start({
			type: 'browserWebSso',
			name: 'Browser Web SSO',
			entryPoint: 'vs/platform/browserView/node/browserWebSsoWindowsMain',
			parentLifecycleBound: process.pid,
		})) {
			this.stop(new Error('Unable to start the Windows web SSO process.'), ready);
		}
		return ready.p;
	}

	private onMessage(value: unknown, ready: DeferredPromise<void>): void {
		if (!isObject(value)) {
			this.logService.error('[BrowserWebSso] Invalid message from the Windows web SSO process.');
			return;
		}
		const message = value as WindowsWebSsoResponse;
		switch (message.type) {
			case 'ready':
				this.logService.info(`[BrowserWebSso] Windows web account API ready (CoInitializeEx ${formatHResult(message.coInitializeResult)}).`);
				void ready.complete();
				return;
			case 'result': {
				const request = this.pending.get(message.id);
				if (!request) {
					return;
				}
				if (!isProofOfPossessionCookieList(message.cookies)) {
					this.settle(message.id, new Error('Invalid cookie list from the Windows web SSO process.'));
				} else if (message.hresult < 0) {
					this.settle(message.id, new Error(`${message.stage} failed with HRESULT ${formatHResult(message.hresult)} after ${message.durationMs}ms.`));
				} else {
					this.settle(message.id, {
						result: getProofOfPossessionCredentials(request.url, message.cookies),
						details: `GetCookieInfoForUri ${formatHResult(message.hresult)} returned ${message.cookies.length} cookie(s) in ${message.durationMs}ms`,
					});
				}
				return;
			}
			case 'error':
				if (typeof message.id === 'number') {
					this.settle(message.id, new Error(message.message));
				} else {
					this.logService.error(`[BrowserWebSso] ${message.message}`);
					this.stop(new Error(message.message), ready);
				}
				return;
		}
	}

	private stop(error: Error, ready?: DeferredPromise<void>): void {
		if (ready && !ready.isSettled) {
			void ready.error(error);
		}
		this.utility = undefined;
		this.ready = undefined;
		this.rejectPending(error);
		this.processStore.clear();
	}

	private settle(id: number, value: IPlatformWebSsoOutcome | Error): void {
		const request = this.pending.get(id);
		if (!request) {
			return;
		}
		this.pending.delete(id);
		request.store.dispose();
		if (value instanceof Error) {
			void request.result.error(value);
		} else {
			void request.result.complete(value);
		}
	}

	private rejectPending(error: Error): void {
		for (const id of [...this.pending.keys()]) {
			this.settle(id, error);
		}
	}
}
