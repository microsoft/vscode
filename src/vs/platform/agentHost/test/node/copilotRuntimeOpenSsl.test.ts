/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { getCopilotRuntimeOpenSslErrorMessage, toCopilotRuntimeOpenSslErrorInfo } from '../../node/copilot/copilotRuntimeOpenSsl.js';

const INSTALL_OPENSSL_3 = 'Copilot needs OpenSSL 3 on this Linux machine. Install it, for example with the libssl3t64 or libssl3 package on Debian and Ubuntu, or openssl3-libs on Fedora, then restart the agent host.';

/** A `models.list` failure as the agent host receives it, with the runtime's OpenSSL error as JSON text. */
function modelsListFailure(openSslError: string): string {
	return `Request models.list failed with message: GenericFailure, ${JSON.stringify({ kind: 'network', message: `invalid proxy TLS configuration: native certificate parsing unavailable: native OpenSSL certificate parsing unavailable: ${openSslError}` })}`;
}

suite('copilotRuntimeOpenSsl', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('explains each way the runtime fails to use the OS OpenSSL', () => {
		// Only OpenSSL 4 is installed, as on Ubuntu 26.10.
		const missingRuntime = modelsListFailure('no supported OS OpenSSL runtime: install libssl.so.3 and libcrypto.so.3, or OS-maintained OpenSSL 1.1.1 (libssl.so.1.1 and libcrypto.so.1.1); Debian/Ubuntu packages: libssl3t64, libssl3, or libssl1.1');
		const errors: unknown[] = [
			new Error(missingRuntime),
			missingRuntime,
			new Error(modelsListFailure('incomplete OS OpenSSL runtime: install both libcrypto.so.3 and libssl.so.3; refusing to select another ABI')),
			new Error(modelsListFailure('unsupported OS OpenSSL version 0x40000030 for selected ABI 3; only OpenSSL 3.x and released 1.1.1 are supported')),
			// The snap's glibc is older than the one the OS OpenSSL needs.
			new Error('Request managedSettings.resolve failed with message: network fetch failed: invalid proxy TLS configuration: native certificate parsing unavailable: native OpenSSL certificate parsing unavailable: cannot load libcrypto.so.3: /snap/core20/current/lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.38\' not found (required by /lib/x86_64-linux-gnu/libcrypto.so.3); refusing to select an older OpenSSL'),
			new Error(modelsListFailure('libssl and libcrypto resolve to different OpenSSL runtimes')),
			new Error('Request models.list failed with message: network fetch failed: native TLS client unavailable: check the selected OpenSSL provider and default properties: error:0A0000A1:SSL routines::library has no ciphers'),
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
			INSTALL_OPENSSL_3,
			INSTALL_OPENSSL_3,
			'Copilot couldn\'t load OpenSSL on this Linux machine: cannot load libcrypto.so.3: /snap/core20/current/lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.38\' not found (required by /lib/x86_64-linux-gnu/libcrypto.so.3). If you use the VS Code snap, update VS Code; otherwise, reinstall OpenSSL 3. Then restart the agent host.',
			'Copilot couldn\'t use OpenSSL on this Linux machine: libssl and libcrypto resolve to different OpenSSL runtimes. Check how OpenSSL is installed and configured, then restart the agent host.',
			'Copilot couldn\'t use OpenSSL on this Linux machine: check the selected OpenSSL provider and default properties: error:0A0000A1:SSL routines::library has no ciphers. Check how OpenSSL is installed and configured, then restart the agent host.',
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
