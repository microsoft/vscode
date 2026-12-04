/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { getCopilotRuntimeOpenSslErrorMessage, isCopilotRuntimeOpenSslError, toCopilotRuntimeOpenSslErrorInfo } from '../../node/copilot/copilotRuntimeOpenSsl.js';

suite('copilotRuntimeOpenSsl', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('detects the runtime failing to use the OS OpenSSL', () => {
		const messages = [
			// Only OpenSSL 4 installed, e.g. Ubuntu 26.10.
			'Request models.list failed with message: GenericFailure, {"kind":"network","message":"invalid proxy TLS configuration: native certificate parsing unavailable: native OpenSSL certificate parsing unavailable: no supported OS OpenSSL runtime: install libssl.so.3 and libcrypto.so.3, or OS-maintained OpenSSL 1.1.1 (libssl.so.1.1 and libcrypto.so.1.1); Debian/Ubuntu packages: libssl3t64, libssl3, or libssl1.1"}',
			// Snap: the OS libcrypto.so.3 needs a newer glibc than the snap's.
			'Request managedSettings.resolve failed with message: network fetch failed: invalid proxy TLS configuration: native certificate parsing unavailable: native OpenSSL certificate parsing unavailable: cannot load libcrypto.so.3: /snap/core20/current/lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.38\' not found (required by /lib/x86_64-linux-gnu/libcrypto.so.3); refusing to select an older OpenSSL',
			'invalid proxy TLS configuration: unsupported OS OpenSSL version 4.0.3',
			// Other failures keep their own handling.
			'network fetch failed: request failed: builder error',
			'429 "too many requests"',
			'Connection is closed.',
		];

		assert.deepStrictEqual(
			messages.map(message => [isCopilotRuntimeOpenSslError(new Error(message)), isCopilotRuntimeOpenSslError(message)]),
			[[true, true], [true, true], [true, true], [false, false], [false, false], [false, false]],
		);
	});

	test('reports what Copilot needs only for an OpenSSL failure', () => {
		assert.deepStrictEqual([
			toCopilotRuntimeOpenSslErrorInfo(new Error('native OpenSSL certificate parsing unavailable: no supported OS OpenSSL runtime')),
			toCopilotRuntimeOpenSslErrorInfo(new Error('429 "too many requests"')),
		], [
			{ errorType: 'openSslUnavailable', message: getCopilotRuntimeOpenSslErrorMessage() },
			undefined,
		]);
	});
});
