/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { describeSignInRequest, formatHResult, formatSsoUrlPatterns, getEntraSsoCookieHeaders, getProofOfPossessionCredentials, isBrowserViewSsoEligible, isProofOfPossessionCookieList, isWindowsWebSsoRequest, matchesSsoUrlPatterns, mergeRequestCookies, parseSsoUrlPatterns, removeRequestCookies } from '../../common/browserWebSso.js';
import { BrowserViewStorageScope } from '../../common/browserView.js';

suite('Browser Web SSO', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const url = 'https://login.microsoftonline.com/common/oauth2/authorize?sso_nonce=a%2Bb%3D';

	test('limits OS credentials to user-owned views with persistent storage', () => {
		assert.deepStrictEqual(Object.values(BrowserViewStorageScope).map(scope => ({
			scope,
			user: isBrowserViewSsoEligible({ type: 'user' }, scope),
			agent: isBrowserViewSsoEligible({ type: 'agent', sessionId: 'session' }, scope),
		})), [
			{ scope: BrowserViewStorageScope.Global, user: true, agent: false },
			{ scope: BrowserViewStorageScope.Workspace, user: true, agent: false },
			{ scope: BrowserViewStorageScope.Ephemeral, user: false, agent: false },
			{ scope: BrowserViewStorageScope.Agent, user: false, agent: false },
		]);
	});

	test('matches only HTTPS sign-in URLs within the reported origins and paths', () => {
		const patterns = parseSsoUrlPatterns([
			'https://login.microsoftonline.com',
			'https://login.live.com/',
			'https://sts.contoso.example/adfs/',
			'http://insecure.example',
			'https://user@credentials.example',
			'https://query.example/?a=b',
			'not a url',
		]);
		assert.deepStrictEqual({
			patterns: formatSsoUrlPatterns(patterns),
			matches: [
				url,
				'https://login.microsoftonline.com:443/common/',
				'https://login.live.com/oauth20_authorize.srf',
				'https://sts.contoso.example/adfs/ls/',
				'https://sts.contoso.example/other/',
				'https://login.windows.net/common/',
				'https://login.microsoftonline.com.attacker.example/',
				'https://login.microsoftonline.com@attacker.example/',
				'https://user@login.microsoftonline.com/',
				'https://login.microsoftonline.com:8443/',
				'http://login.microsoftonline.com/',
				'https://login.microsoftonline.com/\r\n',
			].map(value => matchesSsoUrlPatterns(value, patterns)),
		}, {
			patterns: 'https://login.microsoftonline.com, https://login.live.com, https://sts.contoso.example/adfs',
			matches: [true, true, true, true, false, false, false, false, false, false, false, false],
		});
	});

	test('converts Windows proof-of-possession cookies to headers and cookies for the request domain', () => {
		assert.deepStrictEqual(getProofOfPossessionCredentials(url, [
			{ name: 'x-ms-RefreshTokenCredential', data: 'prt; path=/; domain=login.microsoftonline.com; secure; httponly' },
			{ name: 'x-ms-DeviceCredential', data: 'device' },
			{ name: 'DIDC', data: 'didc; domain=.microsoftonline.com' },
			{ name: 'x-ms-Other', data: 'value; domain=.login.windows.net' },
			{ name: 'Wide', data: 'value; domain=com' },
			{ name: 'Authorization', data: 'two words' },
			{ name: 'x-ms-Injected', data: 'a\r\nInjected: b' },
			{ name: 'x-ms-devicecredential', data: 'duplicate' },
		]), {
			headers: { 'x-ms-refreshtokencredential': 'prt', 'x-ms-devicecredential': 'device' },
			cookies: { DIDC: 'didc' },
			rejected: [
				'x-ms-Other: domain does not match the request',
				'Wide: domain does not match the request',
				'Authorization: invalid cookie value',
				'x-ms-Injected: invalid value',
				'x-ms-devicecredential: duplicate header',
			],
		});
	});

	test('merges and removes request cookies by name, and describes sign-in requests without their values', () => {
		assert.deepStrictEqual({
			merged: mergeRequestCookies('A=1; DIDC=old', { DIDC: 'new', DIDCL: 'x' }),
			created: mergeRequestCookies(undefined, { DIDC: 'new' }),
			removed: removeRequestCookies('A=1; DIDC=new; DIDCL=other', { DIDC: 'new', DIDCL: 'x' }),
			emptied: removeRequestCookies('DIDC=new', { DIDC: 'new' }),
			described: describeSignInRequest(`${url}&prompt=select_account&login_hint=secret%40contoso.example&client_id=id`),
			unknownPrompt: describeSignInRequest('https://login.live.com/oauth20_authorize.srf?prompt=Secret-Value'),
			lowercaseUnknownPrompt: describeSignInRequest('https://login.live.com/oauth20_authorize.srf?prompt=private account name'),
			combinedPrompt: describeSignInRequest('https://login.live.com/oauth20_authorize.srf?prompt=login consent'),
		}, {
			merged: 'A=1; DIDC=new; DIDCL=x',
			created: 'DIDC=new',
			removed: 'A=1; DIDCL=other',
			emptied: undefined,
			described: 'login.microsoftonline.com/common/oauth2/authorize, prompt=select_account, has login_hint, sso_nonce, client_id',
			unknownPrompt: 'login.live.com/oauth20_authorize.srf, prompt=<other>',
			lowercaseUnknownPrompt: 'login.live.com/oauth20_authorize.srf, prompt=<other>',
			combinedPrompt: 'login.live.com/oauth20_authorize.srf, prompt=login consent',
		});
	});

	test('converts Enterprise SSO plug-in cookies for every account and the device', () => {
		assert.deepStrictEqual(getEntraSsoCookieHeaders(JSON.stringify({
			prt_headers: [
				{ header: { 'x-ms-RefreshTokenCredential': 'prt' }, home_account_id: 'a' },
				{ header: { 'x-ms-RefreshTokenCredential1': 'prt1' }, home_account_id: 'b' },
			],
			device_headers: [{ header: { 'x-ms-DeviceCredential': 'device' }, tenant_id: 't' }],
		})), {
			headers: { 'x-ms-refreshtokencredential': 'prt', 'x-ms-refreshtokencredential1': 'prt1', 'x-ms-devicecredential': 'device' },
			cookies: {},
			rejected: [],
		});
	});

	test('reports malformed Enterprise SSO plug-in responses without their values', () => {
		assert.deepStrictEqual([
			'secret',
			'[]',
			JSON.stringify({ prt_headers: {} }),
			JSON.stringify({ prt_headers: [{}] }),
			JSON.stringify({ device_headers: [{ header: { 'x-ms-DeviceCredential': 1 } }] }),
		].map(getEntraSsoCookieHeaders), [
			{ headers: {}, cookies: {}, rejected: ['sso_cookies: invalid JSON'] },
			{ headers: {}, cookies: {}, rejected: ['sso_cookies: not an object'] },
			{ headers: {}, cookies: {}, rejected: ['prt_headers: not an array'] },
			{ headers: {}, cookies: {}, rejected: ['prt_headers: missing header'] },
			{ headers: {}, cookies: {}, rejected: ['x-ms-DeviceCredential: invalid value'] },
		]);
	});

	test('validates the Windows utility process contract', () => {
		assert.deepStrictEqual({
			requests: [
				{ type: 'acquire', id: 1, url },
				{ type: 'acquire', id: 1, url: 'http://login.microsoftonline.com/' },
				{ type: 'acquire', id: '1', url },
				null,
			].map(isWindowsWebSsoRequest),
			cookies: [
				[{ name: 'x-ms-DeviceCredential', data: 'device' }],
				[{ name: 'x-ms-DeviceCredential', data: 1 }],
				'cookies',
			].map(isProofOfPossessionCookieList),
			hresults: [0, -2147024891].map(formatHResult),
		}, {
			requests: [true, false, false, false],
			cookies: [true, false, false],
			hresults: ['0x00000000', '0x80070005'],
		});
	});
});
