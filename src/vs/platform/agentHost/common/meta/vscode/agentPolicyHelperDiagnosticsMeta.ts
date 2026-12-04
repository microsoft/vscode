/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isObject } from '../../../../../base/common/types.js';

const policyHelperDiagnosticsKey = 'vscode.policyHelperDiagnostics';

/** The runtime contract allows at most 10 diagnostics. */
const maxDiagnostics = 10;
const maxCodeLength = 64;
const maxTextLength = 1000;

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

/** The Policy Helper diagnostics fields of a `session.managed_settings_resolved` payload. */
export interface IManagedSettingsPolicyHelperDiagnosticsData {
	readonly policyHelperDiagnostics?: unknown;
	readonly policyHelperCapabilities?: unknown;
}

/**
 * Parses the diagnostics of a `session.managed_settings_resolved` payload.
 * Diagnostics are read only when the runtime declares the `diagnostics`
 * capability; otherwise, and for malformed entries, they are omitted. An empty
 * result clears previously reported diagnostics.
 */
export function parseManagedSettingsPolicyHelperDiagnostics(data: IManagedSettingsPolicyHelperDiagnosticsData): readonly IPolicyHelperDiagnostic[] {
	const capabilities = data.policyHelperCapabilities;
	if (!isObject(capabilities) || (capabilities as Record<string, unknown>).diagnostics !== true) {
		return [];
	}
	return sanitizePolicyHelperDiagnostics(data.policyHelperDiagnostics);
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
	// The runtime drops `error` and unknown severities; clients treat anything but `info` as a warning.
	if (raw.severity !== undefined && raw.severity !== 'warning' && raw.severity !== 'info') {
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
	const label = toPlainText(raw.label, maxTextLength);
	return label ? { url, label } : { url };
}

// Control characters and bidirectional overrides that can visually reorder surrounding text.
const unsafeCharacters = /[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

function toPlainText(value: unknown, maxLength: number): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	const plain = value.replace(unsafeCharacters, ' ').replace(/\s+/g, ' ').trim();
	if (!plain) {
		return undefined;
	}
	return plain.length > maxLength ? `${plain.slice(0, maxLength - 1)}\u2026` : plain;
}

/** Accepts only `https:` URLs without credentials. */
export function toSafeHttpsUrl(value: unknown): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	try {
		const url = new URL(value);
		return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? url.href : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Reads the diagnostics revision from trusted host metadata. The revision is
 * an opaque marker without helper text; clients fetch the diagnostics over the
 * local management connection when it changes.
 */
export function readSessionPolicyHelperDiagnosticsRevision(source: { readonly _meta?: Record<string, unknown> } | undefined): string | undefined {
	const value = source?._meta?.[policyHelperDiagnosticsKey];
	if (!isObject(value)) {
		return undefined;
	}
	const { revision } = value as Record<string, unknown>;
	return typeof revision === 'string' && revision.length > 0 ? revision : undefined;
}

/** Returns session metadata with the diagnostics revision updated or removed. */
export function withSessionPolicyHelperDiagnosticsRevision(meta: Record<string, unknown> | undefined, revision: string | undefined): Record<string, unknown> | undefined {
	const next: Record<string, unknown> = { ...meta };
	if (revision) {
		next[policyHelperDiagnosticsKey] = { revision };
	} else {
		delete next[policyHelperDiagnosticsKey];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}
