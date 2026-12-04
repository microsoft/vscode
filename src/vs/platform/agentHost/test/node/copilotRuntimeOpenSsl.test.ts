/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { getCopilotRuntimeOpenSslErrorMessage, toCopilotRuntimeOpenSslErrorInfo } from '../../node/copilot/copilotRuntimeOpenSsl.js';

const INSTALL_OPENSSL_3 = 'Copilot needs OpenSSL 3 on this Linux machine. Install it, for example with the libssl3t64 or libssl3 package on Debian and Ubuntu, or openssl3-libs on Fedora, then restart the agent host.';

suite('copilotRuntimeOpenSsl', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('explains each way the runtime fails to use the OS OpenSSL', () => {
		const missingRuntime = 'Request models.list failed with message: GenericFailure, {"kind":"network","message":"invalid proxy TLS configuration: native certificate parsing unavailable: native OpenSSL certificate parsing unavailable: no supported OS OpenSSL runtime: install libssl.so.3 and libcrypto.so.3, or OS-maintained OpenSSL 1.1.1 (libssl.so.1.1 and libcrypto.so.1.1); Debian/Ubuntu packages: libssl3t64, libssl3, or libssl1.1"}';
		const snapGlibc = 'Request managedSettings.resolve failed with message: network fetch failed: invalid proxy TLS configuration: native certificate parsing unavailable: native OpenSSL certificate parsing unavailable: cannot load libcrypto.so.3: /snap/core20/current/lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.38\' not found (required by /lib/x86_64-linux-gnu/libcrypto.so.3); refusing to select an older OpenSSL';
		const errors: unknown[] = [
			new Error(missingRuntime),
			missingRuntime,
			new Error(snapGlibc),
			new Error('invalid proxy TLS configuration: unsupported OS OpenSSL version 4.0.3'),
			// A wrapper that keeps the runtime error as its cause.
			new Error('Unable to load your organization\'s managed settings.', { cause: new Error(missingRuntime) }),
			// Other failures keep their own handling.
			new Error('network fetch failed: request failed: builder error'),
			new Error('429 "too many requests"'),
			new Error('Connection is closed.'),
		];

		assert.deepStrictEqual(errors.map(getCopilotRuntimeOpenSslErrorMessage), [
			INSTALL_OPENSSL_3,
			INSTALL_OPENSSL_3,
			'Copilot couldn\'t load OpenSSL 3 on this Linux machine: cannot load libcrypto.so.3: /snap/core20/current/lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.38\' not found (required by /lib/x86_64-linux-gnu/libcrypto.so.3). If you use the VS Code snap, update VS Code, then restart the agent host.',
			INSTALL_OPENSSL_3,
			INSTALL_OPENSSL_3,
			undefined,
			undefined,
			undefined,
		]);
	});

	test('reports the guidance as protocol error info only for an OpenSSL failure', () => {
		assert.deepStrictEqual([
			toCopilotRuntimeOpenSslErrorInfo(new Error('native OpenSSL certificate parsing unavailable: no supported OS OpenSSL runtime')),
			toCopilotRuntimeOpenSslErrorInfo(new Error('429 "too many requests"')),
		], [
			{ errorType: 'openSslUnavailable', message: INSTALL_OPENSSL_3 },
			undefined,
		]);
	});
});
