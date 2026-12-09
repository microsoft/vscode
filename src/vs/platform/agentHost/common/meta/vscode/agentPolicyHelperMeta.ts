/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isObject } from '../../../../../base/common/types.js';

const policyHelperMetaKey = 'vscode.policyHelper';

/** The runtime contract allows at most 10 diagnostics. */
const maxDiagnostics = 10;
const maxCodeLength = 64;
const maxLabelLength = 64;
const maxTextLength = 1000;
const maxUrlLength = 2048;

/**
 * Sanitized Policy Helper failure for one local session.
 *
 * Kept off AHP session metadata and protocol logs; clients fetch it over the
 * local management channel when the text-free revision marker changes.
 */
export interface IPolicyHelperFailure {
	/** `warning` when the session continues without helper settings; `error` when customization is locked. */
	readonly level: 'warning' | 'error';
	/** An `https:` help link, when the runtime supplied one. */
	readonly helpUrl?: string;
}

/**
 * A sanitized diagnostic that the Policy Helper reported for a session.
 *
 * All text is helper-authored plain text. It must not be rendered as Markdown,
 * logged, or sent to telemetry.
 */
export interface IPolicyHelperDiagnostic {
	readonly code: string;
	readonly severity: 'warning' | 'info';
	readonly message: string;
	readonly remediation?: string;
	/** An `https:` link, with an optional helper-authored label. */
	readonly helpLink?: { readonly url: string; readonly label?: string };
}

/** Sanitized Policy Helper failure and diagnostics for one local session. */
export interface IPolicyHelperState {
	readonly failure?: IPolicyHelperFailure;
	readonly diagnostics: readonly IPolicyHelperDiagnostic[];
	readonly canRecheck: boolean;
}

/** The Policy Helper fields of a `session.managed_settings_resolved` payload. */
export interface IManagedSettingsPolicyHelperData {
	readonly policyHelperCapabilities?: unknown;
	readonly policyHelperFailure?: unknown;
	readonly policyHelperDiagnostics?: unknown;
}

/**
 * Parses the Policy Helper failure of a `session.managed_settings_resolved`
 * payload. Returns `undefined` when the payload carries no trusted assertion
 * (the runtime lacks structured failures, or the failure is malformed), so the
 * caller keeps the previous state. Otherwise returns the failure to show, where
 * `failure: undefined` clears it.
 */
export function parseManagedSettingsPolicyHelperFailure(data: IManagedSettingsPolicyHelperData): { readonly failure: IPolicyHelperFailure | undefined } | undefined {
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
	const helpUrl = toSafeHttpsUrl(isObject(raw.helpLink) ? (raw.helpLink as Record<string, unknown>).url : undefined);
	return {
		failure: {
			level: raw.failureMode === 'ignore' && raw.severity === 'warning' ? 'warning' : 'error',
			...(helpUrl ? { helpUrl } : {}),
		},
	};
}

/**
 * Parses the Policy Helper diagnostics of a `session.managed_settings_resolved`
 * payload. Returns `undefined` when the payload carries no trusted diagnostics
 * capability assertion, so the caller keeps the previous state. Returns an
 * empty list when diagnostics are explicitly disabled (`diagnostics: false`) or
 * absent in a trusted payload, clearing previously reported diagnostics.
 */
export function parseManagedSettingsPolicyHelperDiagnostics(data: IManagedSettingsPolicyHelperData): { readonly diagnostics: readonly IPolicyHelperDiagnostic[] } | undefined {
	const capabilities = data.policyHelperCapabilities;
	if (!isObject(capabilities)) {
		return undefined;
	}
	const { diagnostics } = capabilities as Record<string, unknown>;
	if (diagnostics === false) {
		return { diagnostics: [] };
	}
	if (diagnostics !== true) {
		return undefined;
	}
	return { diagnostics: sanitizePolicyHelperDiagnostics(data.policyHelperDiagnostics) };
}

/**
 * Returns whether the runtime advertises Policy Helper recheck support in
 * `session.managed_settings_resolved`. Defaults to `false` when capabilities
 * are absent or `recheck` is not explicitly `true`.
 */
export function hasManagedSettingsPolicyHelperRecheckCapability(data: IManagedSettingsPolicyHelperData): boolean {
	const capabilities = data.policyHelperCapabilities;
	return isObject(capabilities) && (capabilities as Record<string, unknown>).recheck === true;
}

/**
 * Validates and sanitizes an untrusted Policy Helper state payload returned
 * from the agent host over the local management channel.
 */
export function sanitizePolicyHelperState(value: unknown): IPolicyHelperState {
	if (!isObject(value)) {
		return { diagnostics: [], canRecheck: false };
	}
	const raw = value as Record<string, unknown>;
	const failure = sanitizePolicyHelperFailure(raw.failure);
	const diagnostics = sanitizePolicyHelperDiagnostics(raw.diagnostics);
	const canRecheck = raw.canRecheck === true;
	return failure ? { failure, diagnostics, canRecheck } : { diagnostics, canRecheck };
}

function sanitizePolicyHelperFailure(value: unknown): IPolicyHelperFailure | undefined {
	if (!isObject(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	if (raw.level !== 'warning' && raw.level !== 'error') {
		return undefined;
	}
	const helpUrl = toSafeHttpsUrl(raw.helpUrl);
	return helpUrl ? { level: raw.level, helpUrl } : { level: raw.level };
}

/**
 * Validates, bounds, and sanitizes untrusted diagnostics. Clients apply this
 * again to values received from the agent host.
 */
export function sanitizePolicyHelperDiagnostics(value: unknown): readonly IPolicyHelperDiagnostic[] {
	if (!Array.isArray(value)) {
		return [];
	}
	const diagnostics: IPolicyHelperDiagnostic[] = [];
	for (const entry of value) {
		if (diagnostics.length >= maxDiagnostics) {
			break;
		}
		const diagnostic = sanitizeDiagnostic(entry);
		if (diagnostic) {
			diagnostics.push(diagnostic);
		}
	}
	return diagnostics;
}

function sanitizeDiagnostic(value: unknown): IPolicyHelperDiagnostic | undefined {
	if (!isObject(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	// Preserve unfamiliar string severities as warnings; reject non-string values.
	if (raw.severity !== undefined && typeof raw.severity !== 'string') {
		return undefined;
	}
	const code = toPlainText(raw.code, maxCodeLength);
	const message = toPlainText(raw.message, maxTextLength);
	if (!code || !message) {
		return undefined;
	}
	const remediation = toPlainText(raw.remediation, maxTextLength);
	const helpLink = sanitizeHelpLink(raw.helpLink);
	return {
		code,
		severity: raw.severity === 'info' ? 'info' : 'warning',
		message,
		...(remediation ? { remediation } : {}),
		...(helpLink ? { helpLink } : {}),
	};
}

function sanitizeHelpLink(value: unknown): IPolicyHelperDiagnostic['helpLink'] {
	if (!isObject(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	const url = toSafeHttpsUrl(raw.url);
	if (!url) {
		return undefined;
	}
	const label = toPlainText(raw.label, maxLabelLength);
	return label ? { url, label } : { url };
}

// Control characters and Unicode Bidi_Control characters that can visually reorder surrounding text.
const unsafeCharacters = /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

function toPlainText(value: unknown, maxLength: number): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	const plain = value.replace(unsafeCharacters, ' ').replace(/\s+/g, ' ').trim();
	if (!plain) {
		return undefined;
	}
	const codePoints = Array.from(plain);
	return codePoints.length > maxLength ? `${codePoints.slice(0, maxLength - 1).join('')}\u2026` : plain;
}

/** Accepts only `https:` URLs without credentials and within the length bound, returning the normalized href. */
export function toSafeHttpsUrl(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length > maxUrlLength) {
		return undefined;
	}
	try {
		const url = new URL(value);
		return url.protocol === 'https:' && url.hostname && !url.username && !url.password && url.href.length <= maxUrlLength ? url.href : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Reads the Policy Helper revision from trusted host metadata. The revision is
 * an opaque marker without helper text or URLs; local clients fetch the state
 * over the management connection when it changes.
 */
export function readSessionPolicyHelperRevision(source: { readonly _meta?: Record<string, unknown> } | undefined): string | undefined {
	const value = source?._meta?.[policyHelperMetaKey];
	if (!isObject(value)) {
		return undefined;
	}
	const { revision } = value as Record<string, unknown>;
	return typeof revision === 'string' && revision.length > 0 ? revision : undefined;
}

/** Returns session metadata with the Policy Helper revision updated or removed. */
export function withSessionPolicyHelperRevision(meta: Record<string, unknown> | undefined, revision: string | undefined): Record<string, unknown> | undefined {
	const next: Record<string, unknown> = { ...meta };
	if (revision) {
		next[policyHelperMetaKey] = { revision };
	} else {
		delete next[policyHelperMetaKey];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0;
}
