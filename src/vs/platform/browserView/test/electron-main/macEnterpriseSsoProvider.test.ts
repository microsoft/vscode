/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { ISingleSignOnCompletion, ISingleSignOnRequestOptions } from '@vscode/browser-web-sso';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { MacEnterpriseSsoNative, MacEnterpriseSsoProvider, readMacSsoUrls } from '../../electron-main/macEnterpriseSsoProvider.js';

class FakeNative implements MacEnterpriseSsoNative {
	readonly requests: { readonly options: ISingleSignOnRequestOptions; readonly complete: (completion: ISingleSignOnCompletion) => void }[] = [];
	cancelled = 0;

	constructor(private readonly canPerformAuthorization: boolean | undefined = true) { }

	readExtensibleSsoConfiguration() {
		return { extensionIdentifier: 'com.microsoft.CompanyPortalMac.ssoextension', teamIdentifier: 'UBF8T346G9', urls: ['https://login.microsoftonline.com'] };
	}

	describeProcess() {
		return { operatingSystemVersion: '15.0', signingStatus: 0 };
	}

	performSingleSignOnRequest(options: ISingleSignOnRequestOptions, complete: (completion: ISingleSignOnCompletion) => void) {
		// `undefined` models a capability check that never returns.
		if (this.canPerformAuthorization === false) {
			// Like the native callback, which is queued to the JS thread.
			queueMicrotask(() => complete({ canPerformAuthorization: false, presentationRequested: false }));
		} else if (this.canPerformAuthorization) {
			this.requests.push({ options, complete });
		}
		return { cancel: () => { this.cancelled++; } };
	}
}

suite('MacEnterpriseSsoProvider', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const url = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';

	test('continues without a request when no extension can authorize', async () => {
		const native = new FakeNative(false);
		const provider = store.add(new MacEnterpriseSsoProvider(native, new NullLogService()));
		assert.deepStrictEqual(await provider.acquire(url, CancellationToken.None), {
			result: { headers: {}, cookies: {}, rejected: [] },
			details: 'No macOS SSO extension can perform authorization for this URL',
		});
	});

	test('fails when the capability check does not answer', () => runWithFakedTimers({}, async () => {
		const native = new FakeNative(undefined);
		const provider = store.add(new MacEnterpriseSsoProvider(native, new NullLogService()));
		const error = await provider.acquire(url, CancellationToken.None).then(() => undefined, (e: unknown) => toErrorMessage(e));
		assert.deepStrictEqual({ error, cancelled: native.cancelled }, { error: 'The macOS SSO extension did not respond within 10000ms.', cancelled: 1 });
	}));

	test('converts the extension response to sign-in headers', async () => {
		const native = new FakeNative();
		const provider = store.add(new MacEnterpriseSsoProvider(native, new NullLogService()));
		const outcome = provider.acquire(url, CancellationToken.None);
		native.requests[0].complete({
			response: { statusCode: 200, headers: { 'Success': '1', 'sso_cookies': JSON.stringify({ prt_headers: [{ header: { 'x-ms-RefreshTokenCredential': 'prt' } }], device_headers: [{ header: { 'x-ms-DeviceCredential': 'device' } }] }) } },
			canPerformAuthorization: true,
			presentationRequested: false,
		});
		const { result, details } = await outcome;
		assert.deepStrictEqual({ options: native.requests[0].options, result, details: details.replace(/\d+ms/, 'Nms') }, {
			options: { url, operation: 'get_sso_cookies', authorizationOptions: [['sso_url', url], ['types_of_header', '0'], ['msg_protocol_ver', '4']] },
			result: { headers: { 'x-ms-refreshtokencredential': 'prt', 'x-ms-devicecredential': 'device' }, cookies: {}, rejected: [] },
			details: 'SSO extension responded in Nms (HTTP 200, success=1)',
		});
	});

	test('describes extension errors without other user info', async () => {
		const native = new FakeNative();
		const provider = store.add(new MacEnterpriseSsoProvider(native, new NullLogService()));
		const outcome = provider.acquire(url, CancellationToken.None);
		native.requests[0].complete({
			error: {
				domain: 'com.apple.AuthenticationServices.AuthorizationError', code: 1000, description: 'failed', userInfo: { MSALErrorDescriptionKey: 'no PRT', secret: 'value' },
				underlying: { domain: 'MSALErrorDomain', code: -50000, description: 'internal', userInfo: {} },
			},
			canPerformAuthorization: true,
			presentationRequested: false,
		});
		const error = await outcome.then(() => undefined, (e: unknown) => toErrorMessage(e).replace(/\d+ms/, 'Nms'));
		assert.strictEqual(error, 'The macOS SSO extension failed after Nms: com.apple.AuthenticationServices.AuthorizationError 1000: failed (MSALErrorDescriptionKey=no PRT); underlying MSALErrorDomain -50000: internal (canPerformAuthorization=true).');
	});

	test('cancels the native request when the sign-in is cancelled', async () => {
		const native = new FakeNative();
		const provider = store.add(new MacEnterpriseSsoProvider(native, new NullLogService()));
		const source = new CancellationTokenSource();
		const outcome = provider.acquire(url, source.token);
		source.cancel();
		source.dispose();
		const error = await outcome.then(() => undefined, (e: unknown) => toErrorMessage(e));
		// A late completion is ignored.
		native.requests[0].complete({ canPerformAuthorization: true, presentationRequested: false });
		assert.deepStrictEqual({ error, cancelled: native.cancelled }, { error: 'Canceled', cancelled: 1 });
	});

	test('reads sign-in URLs only from the Microsoft extension configuration', async () => {
		const other = { readExtensibleSsoConfiguration: () => ({ extensionIdentifier: 'com.example.sso', urls: ['https://login.example.com'] }) };
		assert.deepStrictEqual([await readMacSsoUrls(new FakeNative()), await readMacSsoUrls(other)], [
			{ urls: ['https://login.microsoftonline.com'], details: 'com.apple.extensiblesso ExtensionIdentifier=com.microsoft.CompanyPortalMac.ssoextension, TeamIdentifier=UBF8T346G9, 1 URL(s)' },
			{ urls: [], details: 'com.apple.extensiblesso ExtensionIdentifier=com.example.sso, TeamIdentifier=none, 1 URL(s)' },
		]);
	});
});
