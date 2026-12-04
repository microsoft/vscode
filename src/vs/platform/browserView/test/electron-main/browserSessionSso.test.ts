/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IBrowserWebSso, IWebSsoCredentials, matchesSsoUrlPatterns, parseSsoUrlPatterns } from '../../common/browserWebSso.js';
import { BrowserSessionSso } from '../../electron-main/browserSessionSso.js';

type BeforeHandler = (details: Electron.OnBeforeSendHeadersListenerDetails, callback: (response: Electron.BeforeSendResponse) => void) => void;
type RedirectHandler = (details: Electron.OnBeforeRedirectListenerDetails) => void;

suite('BrowserSessionSso', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const url = 'https://login.microsoftonline.com/common/oauth2/authorize?sso_nonce=a%2Bb%3D';
	const available: IWebSsoCredentials = { headers: { 'x-ms-refreshtokencredential': 'opaque' }, cookies: {} };

	function create(result: Promise<IWebSsoCredentials> = Promise.resolve(available)) {
		let before: BeforeHandler | undefined;
		let redirected: RedirectHandler | undefined;
		const calls: string[] = [];
		const logs: string[] = [];
		let enabled = true;
		let eligible = true;
		const webRequest = upcastPartial<Electron.WebRequest>({
			onBeforeSendHeaders: (...args: [BeforeHandler | null] | [Electron.WebRequestFilter, BeforeHandler | null]) => {
				if (args.length === 2) {
					const [filter, listener] = args;
					before = listener ? (details, callback) => {
						if (!filter.types || filter.types.some(type => type === details.resourceType)) {
							listener(details, callback);
						} else {
							callback({ requestHeaders: details.requestHeaders });
						}
					} : undefined;
				} else {
					before = args[0] ?? undefined;
				}
			},
			onBeforeRedirect: (...args: [RedirectHandler | null] | [Electron.WebRequestFilter, RedirectHandler | null]) => { redirected = (args.length === 2 ? args[1] : args[0]) ?? undefined; },
			onCompleted: () => { },
			onErrorOccurred: () => { },
		});
		const patterns = parseSsoUrlPatterns(['https://login.microsoftonline.com']);
		const ssoService = upcastPartial<IBrowserWebSso>({
			isEligible: id => eligible && id === 7,
			isSsoUrl: async value => matchesSsoUrlPatterns(value, patterns),
			acquireSsoCredentials: async requested => { calls.push(requested); return result; },
		});
		new BrowserSessionSso(upcastPartial<Electron.Session>({ webRequest }), ssoService, () => enabled, new class extends NullLogService {
			override info(message: string): void { logs.push(message); }
			override warn(message: string): void { logs.push(message); }
		});
		return {
			calls,
			logs,
			disable: () => { enabled = false; },
			revoke: () => { eligible = false; },
			redirect: () => redirected!(upcastPartial<Electron.OnBeforeRedirectListenerDetails>({ id: 1 })),
			send: (overrides: Partial<Electron.OnBeforeSendHeadersListenerDetails> = {}) => new Promise<Electron.BeforeSendResponse>(resolve => before!({
				id: 1, url, method: 'GET', resourceType: 'mainFrame', referrer: '', timestamp: 0,
				webContentsId: 7, requestHeaders: { Accept: 'text/html' }, ...overrides,
			}, resolve)),
		};
	}

	test('waits asynchronously and passes the complete original URL without rewriting the nonce', async () => {
		const result = new DeferredPromise<IWebSsoCredentials>();
		const fixture = create(result.p);
		let completed = false;
		const response = fixture.send().then(value => { completed = true; return value; });
		await Promise.resolve();
		assert.strictEqual(completed, false);
		await result.complete(available);
		assert.deepStrictEqual({ calls: fixture.calls, response: await response }, {
			calls: [url],
			response: { requestHeaders: { Accept: 'text/html', 'x-ms-refreshtokencredential': 'opaque' } },
		});
	});

	test('does not request headers for disabled, unregistered, or ineligible views', async () => {
		const disabled = create();
		disabled.disable();
		const revoked = create();
		revoked.revoke();
		const unknown = create();
		await Promise.all([disabled.send(), revoked.send(), unknown.send({ webContentsId: undefined })]);
		assert.deepStrictEqual([disabled.calls, revoked.calls, unknown.calls], [[], [], []]);
	});

	test('restricts requests to sign-in navigations, including frames', async () => {
		const fixture = create();
		await fixture.send({ url: 'https://outlook.office.com/' });
		await fixture.send({ resourceType: 'xhr' });
		await fixture.send({ url: 'https://login.microsoftonline.com.attacker.example/' });
		assert.deepStrictEqual({ calls: fixture.calls, frame: await fixture.send({ resourceType: 'subFrame' }) }, {
			calls: [url],
			frame: { requestHeaders: { Accept: 'text/html', 'x-ms-refreshtokencredential': 'opaque' } },
		});
	});

	test('strips previously added headers when a request leaves the sign-in origins', async () => {
		const fixture = create();
		await fixture.send();
		assert.deepStrictEqual(await fixture.send({
			url: 'https://attacker.example/',
			requestHeaders: { 'X-MS-RefreshTokenCredential': 'old', Accept: 'text/html' },
		}), { requestHeaders: { Accept: 'text/html' } });
	});

	test('merges cookies into the Cookie header and removes them from the redirect that follows', async () => {
		const fixture = create(Promise.resolve({ headers: {}, cookies: { DIDC: 'device', DIDCL: 'list' } }));
		const first = await fixture.send({ requestHeaders: { Cookie: 'MSPOK=a; DIDC=stale', Accept: 'text/html' } });
		fixture.redirect();
		const redirected = await fixture.send({ url: 'https://attacker.example/', requestHeaders: { Cookie: 'MSPOK=a; DIDC=device; DIDCL=list' } });
		assert.deepStrictEqual({ first, redirected, logs: fixture.logs.filter(log => log.startsWith('[BrowserWebSso] Attached')) }, {
			first: { requestHeaders: { Cookie: 'MSPOK=a; DIDC=device; DIDCL=list', Accept: 'text/html' } },
			redirected: { requestHeaders: { Cookie: 'MSPOK=a' } },
			logs: ['[BrowserWebSso] Attached cookie DIDC, cookie DIDCL to a mainFrame sign-in request.'],
		});
	});

	test('requests fresh headers for each request instead of caching them', async () => {
		const fixture = create();
		await fixture.send();
		await fixture.send({ id: 2, url: `${url}&attempt=2` });
		assert.deepStrictEqual(fixture.calls, [url, `${url}&attempt=2`]);
	});

	test('does not attach a late result after a redirect or revoked access', async () => {
		for (const revoke of ['redirect', 'revoke'] as const) {
			const deferred = new DeferredPromise<IWebSsoCredentials>();
			const fixture = create(deferred.p);
			const response = fixture.send();
			fixture[revoke]();
			await deferred.complete(available);
			assert.deepStrictEqual(await response, { cancel: true });
		}
	});

	test('continues normal sign-in without headers, and never logs the request URL', async () => {
		for (const result of [Promise.resolve<IWebSsoCredentials>({ headers: {}, cookies: {} }), Promise.reject<IWebSsoCredentials>(new Error('failed'))]) {
			const fixture = create(result);
			assert.deepStrictEqual({ response: await fixture.send(), logged: fixture.logs.length, leaked: fixture.logs.some(log => log.includes('sso_nonce')) }, {
				response: { requestHeaders: { Accept: 'text/html' } }, logged: 1, leaked: false,
			});
		}
	});
});
