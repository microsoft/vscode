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

/** OpenSSL 3 is installed, but the runtime couldn't load it, so installing it again doesn't help. */
const COPILOT_RUNTIME_OPENSSL_LOAD_FAILURE = /(?<detail>cannot load lib(?:ssl|crypto)\.so[^;"]*)/i;

/** How deep to follow an error's `cause` chain, which could be cyclic. */
const MAX_CAUSE_DEPTH = 5;

/**
 * What to show when the Copilot runtime failed because it couldn't use the OS
 * OpenSSL: what Copilot needs and how to fix it. `undefined` for any other
 * error. Every Copilot request fails the same way until this is fixed. Follows
 * the error's `cause` chain, so wrapped runtime errors are found too.
 */
export function getCopilotRuntimeOpenSslErrorMessage(error: unknown): string | undefined {
	const runtimeMessage = findCopilotRuntimeOpenSslMessage(error);
	if (runtimeMessage === undefined) {
		return undefined;
	}
	const loadFailure = COPILOT_RUNTIME_OPENSSL_LOAD_FAILURE.exec(runtimeMessage)?.groups?.detail.trim();
	return loadFailure
		? localize('copilot.openSslLoadFailed', "Copilot couldn't load OpenSSL 3 on this Linux machine: {0}. If you use the VS Code snap, update VS Code, then restart the agent host.", loadFailure)
		: localize('copilot.openSslUnavailable', "Copilot needs OpenSSL 3 on this Linux machine. Install it, for example with the libssl3t64 or libssl3 package on Debian and Ubuntu, or openssl3-libs on Fedora, then restart the agent host.");
}

/** The error to report for a {@link getCopilotRuntimeOpenSslErrorMessage} failure, or `undefined` for any other error. */
export function toCopilotRuntimeOpenSslErrorInfo(error: unknown): ErrorInfo | undefined {
	const message = getCopilotRuntimeOpenSslErrorMessage(error);
	return message ? { errorType: 'openSslUnavailable', message } : undefined;
}

function findCopilotRuntimeOpenSslMessage(error: unknown): string | undefined {
	let current = error;
	for (let depth = 0; current && depth < MAX_CAUSE_DEPTH; depth++) {
		const message = typeof current === 'string' ? current : getErrorMessage(current);
		if (COPILOT_RUNTIME_OPENSSL_UNAVAILABLE.test(message)) {
			return message;
		}
		current = current instanceof Error ? current.cause : undefined;
	}
	return undefined;
}
