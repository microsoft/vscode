/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getErrorMessage } from '../../../../base/common/errors.js';
import { localize } from '../../../../nls.js';
import type { ErrorInfo } from '../../common/state/sessionState.js';

/**
 * Phrases the Copilot runtime uses when it can't use the OS OpenSSL on Linux,
 * for example when only OpenSSL 4 is installed, when the OS `libcrypto.so.3`
 * needs a newer glibc than the process has (snap), or when the OS OpenSSL
 * version isn't supported.
 */
const COPILOT_RUNTIME_OPENSSL_UNAVAILABLE = /native OpenSSL certificate parsing unavailable|no supported OS OpenSSL runtime|unsupported OS OpenSSL version/i;

/**
 * Whether the Copilot runtime failed because it couldn't use the OS OpenSSL.
 * Every Copilot request fails the same way until a supported OpenSSL is
 * installed.
 */
export function isCopilotRuntimeOpenSslError(error: unknown): boolean {
	return COPILOT_RUNTIME_OPENSSL_UNAVAILABLE.test(typeof error === 'string' ? error : getErrorMessage(error));
}

/** What to show for an {@link isCopilotRuntimeOpenSslError} failure: what Copilot needs and how to install it. */
export function getCopilotRuntimeOpenSslErrorMessage(): string {
	return localize('copilot.openSslUnavailable', "Copilot needs OpenSSL 3 on this Linux machine. Install it, for example with the libssl3t64 or libssl3 package on Debian and Ubuntu, or openssl3-libs on Fedora, then restart the agent host.");
}

/** The error to report for an {@link isCopilotRuntimeOpenSslError} failure, or `undefined` for any other error. */
export function toCopilotRuntimeOpenSslErrorInfo(error: unknown): ErrorInfo | undefined {
	return isCopilotRuntimeOpenSslError(error)
		? { errorType: 'openSslUnavailable', message: getCopilotRuntimeOpenSslErrorMessage() }
		: undefined;
}
