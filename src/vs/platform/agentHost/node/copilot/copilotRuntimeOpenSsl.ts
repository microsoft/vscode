/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getErrorMessage } from '../../../../base/common/errors.js';
import { localize } from '../../../../nls.js';
import type { ErrorInfo } from '../../common/state/sessionState.js';

/*
 * The Copilot runtime's messages when it can't use the OS OpenSSL on Linux. A
 * runtime error can arrive as JSON text inside a JSON-RPC error message, so a
 * captured detail ends at the first unescaped double quote.
 */

/**
 * No usable OpenSSL 3 (or 1.1.1) is installed: only OpenSSL 4, half of an
 * installation, or an unsupported version. Installing OpenSSL 3 fixes these.
 */
const OPENSSL_3_MISSING = /no supported OS OpenSSL runtime|incomplete OS OpenSSL runtime|only OpenSSL 3\.x and released 1\.1\.1 are supported/;

/**
 * OpenSSL is installed, but the dynamic loader couldn't load it, for example
 * because it needs a newer glibc than the process has (the snap).
 */
const OPENSSL_LOAD_FAILURE = /(?<detail>cannot load lib(?:ssl|crypto)\.so\.[\d.]+: (?:\\.|[^"\\])*?); refusing to select an older OpenSSL/;

/**
 * Any other reason the runtime couldn't use OpenSSL, for example another
 * OpenSSL in the process, or the OpenSSL provider configuration.
 */
const OPENSSL_OTHER_FAILURE = /native OpenSSL [^:"]+ unavailable: (?<detail>(?:\\.|[^"\\])+)|native [^:"]+ unavailable: (?<providerDetail>check the selected OpenSSL provider and default properties(?:\\.|[^"\\])*)/;

/** How deep to follow an error's `cause` chain, which could be cyclic. */
const MAX_CAUSE_DEPTH = 5;

/**
 * What to show when the Copilot runtime failed because it couldn't use the OS
 * OpenSSL: what went wrong and how to fix it. `undefined` for any other error.
 * Every Copilot request fails the same way until this is fixed. Follows the
 * error's `cause` chain, so wrapped runtime errors are found too.
 */
export function getCopilotRuntimeOpenSslErrorMessage(error: unknown): string | undefined {
	let current = error;
	for (let depth = 0; current && depth < MAX_CAUSE_DEPTH; depth++) {
		const message = getOpenSslGuidance(typeof current === 'string' ? current : getErrorMessage(current));
		if (message) {
			return message;
		}
		current = current instanceof Error ? current.cause : undefined;
	}
	return undefined;
}

/** The error to report for a {@link getCopilotRuntimeOpenSslErrorMessage} failure, or `undefined` for any other error. */
export function toCopilotRuntimeOpenSslErrorInfo(error: unknown): ErrorInfo | undefined {
	const message = getCopilotRuntimeOpenSslErrorMessage(error);
	return message ? { errorType: 'openSslUnavailable', message } : undefined;
}

function getOpenSslGuidance(runtimeMessage: string): string | undefined {
	const loadFailure = OPENSSL_LOAD_FAILURE.exec(runtimeMessage)?.groups?.detail;
	if (loadFailure) {
		return localize('copilot.openSslLoadFailed', "Copilot couldn't load OpenSSL on this Linux machine: {0}. If you use the Velocity snap, update Velocity; otherwise, reinstall OpenSSL 3. Then restart the agent host.", toDetail(loadFailure));
	}
	if (OPENSSL_3_MISSING.test(runtimeMessage)) {
		return localize('copilot.openSslUnavailable', "Copilot needs OpenSSL 3 on this Linux machine. Install it, for example with the libssl3t64 or libssl3 package on Debian and Ubuntu, or openssl3-libs on Fedora, then restart the agent host.");
	}
	const otherFailure = OPENSSL_OTHER_FAILURE.exec(runtimeMessage)?.groups;
	const detail = otherFailure?.detail ?? otherFailure?.providerDetail;
	if (detail) {
		return localize('copilot.openSslFailed', "Copilot couldn't use OpenSSL on this Linux machine: {0}. Check how OpenSSL is installed and configured, then restart the agent host.", toDetail(detail));
	}
	return undefined;
}

/** Undoes JSON escaping of quotes and backslashes, and drops a trailing period that the message adds. */
function toDetail(detail: string): string {
	return detail.replace(/\\(["\\])/g, '$1').trim().replace(/\.$/, '');
}
