/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { IDisposable } from '../../../base/common/lifecycle.js';
import { isObject } from '../../../base/common/types.js';
import { BrowserViewStorageScope, IBrowserViewOwner } from './browserView.js';

/** Validated web SSO request headers, keyed by lowercase header name. */
export type WebSsoHeaders = Readonly<Record<string, string>>;

/** Validated web SSO request cookies, keyed by cookie name. */
export type WebSsoCookies = Readonly<Record<string, string>>;

/** Credentials to attach to one sign-in request: headers, and cookies for its `Cookie` header. */
export interface IWebSsoCredentials {
	readonly headers: WebSsoHeaders;
	readonly cookies: WebSsoCookies;
}

/** Credentials accepted from an operating system response, with credential-free reasons for rejected entries. */
export interface IWebSsoCredentialsResult extends IWebSsoCredentials {
	readonly rejected: readonly string[];
}

/** The outcome of one platform SSO request, with credential-free details for diagnostics. */
export interface IPlatformWebSsoOutcome {
	readonly result: IWebSsoCredentialsResult;
	readonly details: string;
}

/** Obtains SSO credentials from one platform API. */
export interface IPlatformWebSsoProvider extends IDisposable {
	acquire(url: string, token: CancellationToken): Promise<IPlatformWebSsoOutcome>;
}

/** Enables operating system web sign-in in the integrated browser. Registered by the workbench, read by the main process at startup. */
export const BrowserOsSingleSignOnSettingId = 'workbench.browser.osSingleSignOn.enabled';

/**
 * Obtains Microsoft Entra web single sign-on credentials from the operating system for sign-in navigations in the integrated browser.
 */
export interface IBrowserWebSso {
	isEligible(webContentsId: number | undefined): boolean;
	/** Whether `url` is a sign-in URL that the operating system reports as handling single sign-on. */
	isSsoUrl(url: string): Promise<boolean>;
	/** Returns validated credentials for the complete request URL, or none when the OS has no credentials for it. */
	acquireSsoCredentials(url: string, token: CancellationToken): Promise<IWebSsoCredentials>;
}

/** Only persistent, user-owned views may acquire operating system credentials. */
export function isBrowserViewSsoEligible(owner: IBrowserViewOwner, scope: BrowserViewStorageScope): boolean {
	return owner.type === 'user' && (scope === BrowserViewStorageScope.Global || scope === BrowserViewStorageScope.Workspace);
}

const maxHeaderValueLength = 131072;

/** Sign-in URLs used on Windows when the registry reports none, as Chromium does. macOS has no fallback. */
export const defaultSsoUrls: readonly string[] = ['https://login.microsoftonline.com', 'https://login.live.com'];

/** A sign-in origin, and the path prefix within it, whose requests may receive operating system SSO headers. */
export interface ISsoUrlPattern {
	readonly origin: string;
	readonly pathPrefix: string;
}

/** Parses a URL that may receive SSO headers: HTTPS, without credentials or line breaks. */
function parseSsoUrl(value: string): URL | undefined {
	if (value.length > 65536 || /[\r\n\0]/.test(value)) {
		return undefined;
	}
	const url = URL.parse(value);
	return url && url.protocol === 'https:' && !url.username && !url.password ? url : undefined;
}

/** Whether `value` is a well-formed URL for an SSO request, regardless of its origin. */
export function isWellFormedSsoUrl(value: string): boolean {
	return !!parseSsoUrl(value);
}

/**
 * Parses sign-in URLs reported by the operating system into patterns, like Chromium: an origin with an optional
 * path prefix. Entries that are not HTTPS, or that have credentials, a query or a fragment, are ignored.
 */
export function parseSsoUrlPatterns(urls: readonly string[]): ISsoUrlPattern[] {
	const patterns = new Map<string, ISsoUrlPattern>();
	for (const value of urls) {
		const url = parseSsoUrl(value.trim());
		if (url && !url.search && !url.hash) {
			patterns.set(`${url.origin}${url.pathname}`, { origin: url.origin, pathPrefix: url.pathname });
		}
	}
	return [...patterns.values()];
}

export function formatSsoUrlPatterns(patterns: readonly ISsoUrlPattern[]): string {
	return patterns.map(pattern => pattern.pathPrefix === '/' ? pattern.origin : `${pattern.origin}${pattern.pathPrefix}`).join(', ');
}

export function matchesSsoUrlPatterns(value: string, patterns: readonly ISsoUrlPattern[]): boolean {
	const url = parseSsoUrl(value);
	return !!url && patterns.some(pattern => url.origin === pattern.origin && url.pathname.startsWith(pattern.pathPrefix));
}

/** Formats a Windows HRESULT for logs. */
export function formatHResult(hresult: number): string {
	return `0x${(hresult >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

/** A cookie returned by the Windows `IProofOfPossessionCookieInfoManager::GetCookieInfoForUri` API. */
export interface IProofOfPossessionCookie {
	readonly name: string;
	/** The cookie value, optionally followed by `;`-separated attributes such as `domain=`. */
	readonly data: string;
}

/**
 * Converts Windows proof-of-possession cookies for `url` to request credentials, like Chromium's `CloudApProviderWin`:
 * cookies named `x-ms-*` become headers, and the others are sent as cookies. A cookie restricted to a domain that
 * does not include the request host is rejected.
 */
export function getProofOfPossessionCredentials(url: string, cookies: readonly IProofOfPossessionCookie[]): IWebSsoCredentialsResult {
	const host = new URL(url).hostname;
	const builder = new WebSsoCredentialsBuilder();
	for (const cookie of cookies) {
		const [value, ...attributes] = cookie.data.split(';').map(part => part.trim());
		const domains = attributes.filter(attribute => /^domain=/i.test(attribute)).map(attribute => attribute.slice('domain='.length).toLowerCase().replace(/^\./, ''));
		if (domains.some(domain => domain !== host && !(domain.includes('.') && host.endsWith(`.${domain}`)))) {
			builder.reject(cookie.name, 'domain does not match the request');
			continue;
		}
		if (/^x-ms-/i.test(cookie.name)) {
			builder.add(cookie.name, value);
		} else {
			builder.addCookie(cookie.name, value);
		}
	}
	return builder.result;
}

/**
 * Converts the `sso_cookies` JSON returned by the Microsoft Enterprise SSO plug-in for macOS to request headers,
 * like Chromium's `SSOServiceEntraAuthControllerDelegate`.
 */
export function getEntraSsoCookieHeaders(ssoCookiesJson: string): IWebSsoCredentialsResult {
	const builder = new WebSsoCredentialsBuilder();
	let parsed: unknown;
	try {
		parsed = JSON.parse(ssoCookiesJson);
	} catch {
		builder.reject('sso_cookies', 'invalid JSON');
		return builder.result;
	}
	if (!isObject(parsed)) {
		builder.reject('sso_cookies', 'not an object');
		return builder.result;
	}
	for (const group of ['prt_headers', 'device_headers']) {
		const entries = (parsed as Record<string, unknown>)[group];
		if (entries === undefined) {
			continue;
		}
		if (!Array.isArray(entries)) {
			builder.reject(group, 'not an array');
			continue;
		}
		for (const entry of entries) {
			const header = isObject(entry) ? (entry as { header?: unknown }).header : undefined;
			if (!isObject(header)) {
				builder.reject(group, 'missing header');
				continue;
			}
			for (const [name, value] of Object.entries(header)) {
				builder.add(name, typeof value === 'string' ? value : undefined);
			}
		}
	}
	return builder.result;
}

class WebSsoCredentialsBuilder {
	private readonly headers: Record<string, string> = {};
	private readonly cookies: Record<string, string> = {};
	private readonly rejected: string[] = [];

	add(name: string, value: string | undefined): void {
		if (!/^x-ms-[a-z0-9-]+$/i.test(name)) {
			this.reject(name, 'unsupported header name');
			return;
		}
		if (!value || value.length > maxHeaderValueLength || !/^[\x21-\x7e][\x20-\x7e]*$/.test(value)) {
			this.reject(name, 'invalid value');
			return;
		}
		const key = name.toLowerCase();
		if (Object.hasOwn(this.headers, key)) {
			this.reject(name, 'duplicate header');
			return;
		}
		this.headers[key] = value;
	}

	/** Adds a cookie whose name is an RFC 6265 token and whose value contains only cookie octets. */
	addCookie(name: string, value: string): void {
		if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,256}$/.test(name)) {
			this.reject(name, 'invalid cookie name');
			return;
		}
		if (value.length > maxHeaderValueLength || !/^(?:"[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*"|[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*)$/.test(value)) {
			this.reject(name, 'invalid cookie value');
			return;
		}
		if (Object.hasOwn(this.cookies, name)) {
			this.reject(name, 'duplicate cookie');
			return;
		}
		this.cookies[name] = value;
	}

	reject(name: string, reason: string): void {
		this.rejected.push(`${/^[\w-]{1,64}$/.test(name) ? name : '<invalid name>'}: ${reason}`);
	}

	get result(): IWebSsoCredentialsResult {
		return { headers: this.headers, cookies: this.cookies, rejected: this.rejected };
	}
}

/**
 * Merges SSO cookies into a `Cookie` request header value, replacing cookies of the same name and leaving the
 * others in place.
 */
export function mergeRequestCookies(existing: string | undefined, cookies: WebSsoCookies): string {
	const names = new Set(Object.keys(cookies));
	const kept = (existing ?? '').split(';').map(pair => pair.trim()).filter(pair => pair && !names.has(pair.split('=')[0].trim()));
	return [...kept, ...Object.entries(cookies).map(([name, value]) => `${name}=${value}`)].join('; ');
}

/** Removes cookies, by exact name and value, from a `Cookie` request header value. Returns `undefined` when none remain. */
export function removeRequestCookies(existing: string, cookies: WebSsoCookies): string | undefined {
	const remaining = existing.split(';').map(pair => pair.trim()).filter(pair => {
		const separator = pair.indexOf('=');
		const name = separator < 0 ? pair : pair.slice(0, separator).trim();
		return pair && !(Object.hasOwn(cookies, name) && pair.slice(separator + 1).trim() === cookies[name]);
	});
	return remaining.length ? remaining.join('; ') : undefined;
}

/** The OpenID Connect and Microsoft Entra `prompt` values that are safe to log. */
const knownPromptValues = new Set(['none', 'login', 'consent', 'select_account', 'create']);

/**
 * Describes the sign-in host, without its path, which can contain the tenant, and the request parameters that explain how the identity provider prompts, without their values,
 * except for `prompt`, which takes a few well-known values.
 */
export function describeSignInRequest(value: string): string {
	const url = URL.parse(value);
	if (!url) {
		return 'unparsable URL';
	}
	const prompt = url.searchParams.get('prompt');
	const present = ['login_hint', 'domain_hint', 'sso_nonce', 'client_id'].filter(name => url.searchParams.has(name));
	const safePrompt = prompt ? (prompt.split(' ').every(value => knownPromptValues.has(value)) ? prompt : '<other>') : 'none';
	return `${url.hostname}, prompt=${safePrompt}${present.length ? `, has ${present.join(', ')}` : ''}`;
}

/** A request from the main process to the Windows web SSO utility process. */
export interface IWindowsWebSsoRequest {
	readonly type: 'acquire';
	readonly id: number;
	readonly url: string;
}

/** A message from the Windows web SSO utility process. */
export type WindowsWebSsoResponse =
	| { readonly type: 'ready' }
	| { readonly type: 'result'; readonly id: number; readonly stage: 'CoInitializeEx' | 'CoCreateInstance' | 'GetCookieInfoForUri'; readonly hresult: number; readonly cookies: readonly IProofOfPossessionCookie[]; readonly durationMs: number }
	| { readonly type: 'error'; readonly id?: number; readonly message: string };

export function isWindowsWebSsoRequest(value: unknown): value is IWindowsWebSsoRequest {
	if (!isObject(value)) {
		return false;
	}
	const candidate = value as Partial<IWindowsWebSsoRequest>;
	return candidate.type === 'acquire' && Number.isInteger(candidate.id) && typeof candidate.url === 'string' && isWellFormedSsoUrl(candidate.url);
}

export function isProofOfPossessionCookieList(value: unknown): value is readonly IProofOfPossessionCookie[] {
	return Array.isArray(value) && value.length <= 32 && value.every(cookie => isObject(cookie)
		&& typeof (cookie as Partial<IProofOfPossessionCookie>).name === 'string'
		&& typeof (cookie as Partial<IProofOfPossessionCookie>).data === 'string');
}
