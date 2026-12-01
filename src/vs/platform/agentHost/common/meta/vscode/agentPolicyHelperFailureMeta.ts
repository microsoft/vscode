/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isObject } from '../../../../../base/common/types.js';

const policyHelperFailureKey = 'vscode.policyHelperFailure';

/**
 * Host-projected Policy Helper failure for one session.
 *
 * Helper-authored text (`message`, `remediation`, `details`, `diagnostic`) is
 * deliberately excluded so that it does not reach session metadata, protocol
 * logs, or remote observers.
 */
export interface ISessionPolicyHelperFailure {
	/** `warning` when the session continues without helper settings; `error` when customization is locked. */
	readonly level: 'warning' | 'error';
	readonly failureMode: string;
	readonly previousPolicyRetained: boolean;
	/** An `https:` help link, when the runtime supplied one. */
	readonly helpUrl?: string;
}

/** The Policy Helper fields of a `session.managed_settings_resolved` payload. */
export interface IManagedSettingsPolicyHelperData {
	readonly policyHelperFailure?: unknown;
	readonly policyHelperCapabilities?: unknown;
}

/**
 * Parses the Policy Helper failure of a `session.managed_settings_resolved`
 * payload. Returns `undefined` when the payload carries no trusted assertion
 * (the runtime lacks structured failures, or the failure is malformed), so the
 * caller keeps the previous state. Otherwise returns the failure to show, where
 * `failure: undefined` clears it.
 */
export function parseManagedSettingsPolicyHelperFailure(data: IManagedSettingsPolicyHelperData): { readonly failure: ISessionPolicyHelperFailure | undefined } | undefined {
	const capabilities = data.policyHelperCapabilities;
	if (!isObject(capabilities)) {
		return undefined;
	}
	const { structuredFailure, recheck } = capabilities as Record<string, unknown>;
	if (structuredFailure !== true || typeof recheck !== 'boolean') {
		return undefined;
	}
	const failure = data.policyHelperFailure;
	if (failure === undefined || failure === null) {
		return { failure: undefined };
	}
	if (!isObject(failure)) {
		return undefined;
	}
	const raw = failure as Record<string, unknown>;
	if (!isNonEmptyString(raw.category) || !isNonEmptyString(raw.failureMode) || !isNonEmptyString(raw.severity) || !isNonEmptyString(raw.reason) || !isNonEmptyString(raw.message) || typeof raw.previousPolicyRetained !== 'boolean') {
		return undefined;
	}
	const helpUrl = readHttpsUrl(isObject(raw.helpLink) ? (raw.helpLink as Record<string, unknown>).url : undefined);
	return {
		failure: {
			level: raw.failureMode === 'ignore' && raw.severity === 'warning' ? 'warning' : 'error',
			failureMode: raw.failureMode,
			previousPolicyRetained: raw.previousPolicyRetained,
			...(helpUrl ? { helpUrl } : {}),
		},
	};
}

/** Reads trusted host metadata; missing or malformed metadata carries no failure. */
export function readSessionPolicyHelperFailure(source: { readonly _meta?: Record<string, unknown> } | undefined): ISessionPolicyHelperFailure | undefined {
	const value = source?._meta?.[policyHelperFailureKey];
	if (!isObject(value)) {
		return undefined;
	}
	const { level, failureMode, previousPolicyRetained, helpUrl } = value as Record<string, unknown>;
	if ((level !== 'warning' && level !== 'error') || typeof failureMode !== 'string' || typeof previousPolicyRetained !== 'boolean') {
		return undefined;
	}
	const url = readHttpsUrl(helpUrl);
	return { level, failureMode, previousPolicyRetained, ...(url ? { helpUrl: url } : {}) };
}

/** Returns session metadata with the Policy Helper failure slot updated or removed. */
export function withSessionPolicyHelperFailure(meta: Record<string, unknown> | undefined, failure: ISessionPolicyHelperFailure | undefined): Record<string, unknown> | undefined {
	const next: Record<string, unknown> = { ...meta };
	if (failure) {
		next[policyHelperFailureKey] = {
			level: failure.level,
			failureMode: failure.failureMode,
			previousPolicyRetained: failure.previousPolicyRetained,
			...(failure.helpUrl ? { helpUrl: failure.helpUrl } : {}),
		};
	} else {
		delete next[policyHelperFailureKey];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0;
}

function readHttpsUrl(value: unknown): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	try {
		return new URL(value).protocol === 'https:' ? value : undefined;
	} catch {
		return undefined;
	}
}
