/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as browserWebSsoModule from '@vscode/browser-web-sso';
import { DeferredPromise, disposableTimeout } from '../../../base/common/async.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { ILogService } from '../../log/common/log.js';
import { getEntraSsoCookieHeaders, IPlatformWebSsoOutcome, IPlatformWebSsoProvider } from '../common/browserWebSso.js';

/** The macOS functions of the `@vscode/browser-web-sso` native module. */
export type MacEnterpriseSsoNative = Pick<typeof browserWebSsoModule, 'readExtensibleSsoConfiguration' | 'describeProcess' | 'performSingleSignOnRequest'>;
type SingleSignOnError = browserWebSsoModule.ISingleSignOnError;
type SingleSignOnCompletion = browserWebSsoModule.ISingleSignOnCompletion;

const requestTimeoutMs = 10000;

/** Credential-free fields of the Enterprise SSO plug-in response that explain its outcome. */
const brokerStatusHeaders = ['operation', 'success', 'broker_version', 'sso_extension_mode', 'platform_sso_status', 'wpj_status', 'device_mode', 'preferred_auth_config', 'operation_response_type'];

/** Credential-free `NSError.userInfo` keys that the Microsoft Enterprise SSO plug-in uses to explain failures. */
const msalErrorKeys = ['MSALErrorDescriptionKey', 'MSALInternalErrorCodeKey', 'MSALBrokerVersionKey', 'MSALOAuthErrorKey', 'MSALOAuthSubErrorKey'];

/** The Microsoft Enterprise SSO plug-in in Company Portal, as identified by Chromium's `extensible_enterprise_sso_metadata.cc`. */
const microsoftSsoExtension = { extensionIdentifier: 'com.microsoft.CompanyPortalMac.ssoextension', teamIdentifier: 'UBF8T346G9' };

/**
 * Reads the sign-in URLs from the MDM-managed single sign-on extension payload (`com.apple.extensiblesso`), like
 * Chromium's `ExtensibleEnterpriseSSOPrefsHandler`. Only a payload for the Microsoft Enterprise SSO plug-in counts.
 */
export async function readMacSsoUrls(native?: Pick<MacEnterpriseSsoNative, 'readExtensibleSsoConfiguration'>): Promise<{ readonly urls: string[]; readonly details: string }> {
	const { extensionIdentifier, teamIdentifier, urls } = (native ?? await import('@vscode/browser-web-sso')).readExtensibleSsoConfiguration();
	const details = `com.apple.extensiblesso ExtensionIdentifier=${extensionIdentifier ?? 'none'}, TeamIdentifier=${teamIdentifier ?? 'none'}, ${urls.length} URL(s)`;
	const isMicrosoft = extensionIdentifier === microsoftSsoExtension.extensionIdentifier && teamIdentifier === microsoftSsoExtension.teamIdentifier;
	return { urls: isMicrosoft ? [...urls] : [], details };
}

/**
 * Obtains Microsoft Entra web SSO headers on macOS from the Microsoft Enterprise SSO plug-in, through Apple's
 * `ASAuthorizationSingleSignOnProvider`, like Chromium's `ExtensibleEnterpriseSSOProvider`. Requests and their
 * delegate callbacks run on the main thread, so this provider must run in the main process.
 */
export class MacEnterpriseSsoProvider extends Disposable implements IPlatformWebSsoProvider {

	static async create(logService: ILogService): Promise<MacEnterpriseSsoProvider> {
		const provider = new MacEnterpriseSsoProvider(await import('@vscode/browser-web-sso'), logService);
		logService.info(`[BrowserWebSso] macOS Enterprise SSO ready (${provider.describeProcess()}).`);
		return provider;
	}

	private readonly pending = new Set<IPendingRequest>();

	constructor(
		private readonly native: MacEnterpriseSsoNative,
		private readonly logService: ILogService,
	) {
		super();
		this._register(toDisposable(() => {
			for (const request of [...this.pending]) {
				this.abandon(request, new Error('The web SSO provider was disposed.'));
			}
		}));
	}

	async acquire(url: string, token: CancellationToken): Promise<IPlatformWebSsoOutcome> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const started = Date.now();
		const result = new DeferredPromise<IPlatformWebSsoOutcome>();
		const handle = this.native.performSingleSignOnRequest({
			url,
			operation: 'get_sso_cookies',
			authorizationOptions: [['sso_url', url], ['types_of_header', '0'], ['msg_protocol_ver', '4']],
		}, completion => this.onCompletion(request, completion));
		const request: IPendingRequest = { handle, started, result, store: new DisposableStore() };
		this.pending.add(request);
		request.store.add(token.onCancellationRequested(() => this.abandon(request, new CancellationError())));
		// The timeout also covers the native capability check, which can stall.
		request.store.add(disposableTimeout(() => this.abandon(request, new Error(`The macOS SSO extension did not respond within ${requestTimeoutMs}ms.`)), requestTimeoutMs));
		return result.p;
	}

	private onCompletion(request: IPendingRequest, completion: SingleSignOnCompletion): void {
		const durationMs = Date.now() - request.started;
		if (completion.presentationRequested) {
			this.logService.info('[BrowserWebSso] The macOS SSO extension requested a presentation window.');
		}
		if (request.result.isSettled) {
			this.logService.info(`[BrowserWebSso] The macOS SSO extension completed after the request ended (${durationMs}ms).`);
			return;
		}
		this.pending.delete(request);
		request.store.dispose();
		if (!completion.canPerformAuthorization && !completion.response && !completion.error) {
			void request.result.complete({ result: { headers: {}, cookies: {}, rejected: [] }, details: 'No macOS SSO extension can perform authorization for this URL' });
		} else if (completion.response) {
			const headers = new Map(Object.entries(completion.response.headers).map(([name, value]) => [name.toLowerCase(), value]));
			const status = brokerStatusHeaders.filter(name => headers.has(name)).map(name => `${name}=${headers.get(name)}`).join(', ');
			const ssoCookies = headers.get('sso_cookies');
			const details = `SSO extension responded in ${durationMs}ms (HTTP ${completion.response.statusCode}${status ? `, ${status}` : ''}${ssoCookies === undefined ? ', no sso_cookies' : ''})`;
			void request.result.complete({ result: getEntraSsoCookieHeaders(ssoCookies ?? '{}'), details });
		} else {
			const error = completion.error ? describeError(completion.error) : 'unknown error';
			void request.result.error(new Error(`The macOS SSO extension failed after ${durationMs}ms: ${error} (canPerformAuthorization=${completion.canPerformAuthorization}).`));
		}
	}

	private abandon(request: IPendingRequest, error: Error): void {
		if (request.result.isSettled) {
			return;
		}
		this.pending.delete(request);
		request.store.dispose();
		void request.result.error(error);
		// Once the request reached the extension on macOS 13 and later, it still completes, with a cancellation error
		// that is logged and ignored. Otherwise, it is abandoned without a completion.
		request.handle.cancel();
	}

	/** Describes the process identity that the SSO extension checks, for diagnostics. */
	private describeProcess(): string {
		const identity = this.native.describeProcess();
		const parts = [`bundleId=${identity.bundleIdentifier ?? 'none'}`, `macOS=${identity.operatingSystemVersion}`];
		if (identity.signingStatus === 0) {
			parts.push(`teamId=${identity.teamIdentifier ?? 'none'}`, `signingId=${identity.signingIdentifier ?? 'none'}`);
		} else {
			parts.push(`signingInformation=OSStatus ${identity.signingStatus}`);
		}
		return parts.join(', ');
	}
}

interface IPendingRequest {
	readonly handle: browserWebSsoModule.ISingleSignOnRequest;
	readonly started: number;
	readonly result: DeferredPromise<IPlatformWebSsoOutcome>;
	readonly store: DisposableStore;
}

function describeError(error: SingleSignOnError, depth = 0): string {
	const details = msalErrorKeys.filter(key => error.userInfo[key] !== undefined).map(key => `${key}=${error.userInfo[key]}`);
	let text = `${error.domain} ${error.code}: ${error.description}`;
	if (details.length) {
		text += ` (${details.join(', ')})`;
	}
	if (error.underlying && depth < 3) {
		text += `; underlying ${describeError(error.underlying, depth + 1)}`;
	}
	return text;
}
