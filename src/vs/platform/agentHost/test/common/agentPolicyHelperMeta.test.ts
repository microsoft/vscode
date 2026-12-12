/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { hasManagedSettingsPolicyHelperRecheckCapability, parseManagedSettingsPolicyHelperDiagnostics, parseManagedSettingsPolicyHelperFailure, readSessionPolicyHelperRevision, sanitizePolicyHelperState, toSafeHttpsUrl, withSessionPolicyHelperRevision } from '../../common/meta/agentPolicyHelperMeta.js';

suite('Agent policy helper metadata', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const capabilities = { structuredFailure: true, recheck: true, diagnostics: true };
	const failure = (overrides: Record<string, unknown>) => ({
		category: 'helperExit',
		failureMode: 'ignore',
		severity: 'warning',
		reason: 'nonZeroExit',
		message: 'helper failed with secret details',
		remediation: 'contact your admin',
		previousPolicyRetained: true,
		helpLink: { url: ' https://docs.github.com/policy-helper ' },
		...overrides,
	});

	test('parses failure warning, error, clear, asymmetric, and untrusted payloads', () => {
		assert.deepStrictEqual({
			warning: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: capabilities, policyHelperFailure: failure({}) }),
			error: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: capabilities, policyHelperFailure: failure({ failureMode: 'failClosed', severity: 'error', previousPolicyRetained: false, helpLink: { url: 'http://insecure.example' } }) }),
			asymmetricModeError: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: capabilities, policyHelperFailure: failure({ failureMode: 'failClosed', severity: 'warning', helpLink: { url: 'https://user:pass@docs.github.com/policy' } }) }),
			asymmetricSeverityError: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: capabilities, policyHelperFailure: failure({ failureMode: 'ignore', severity: 'error', helpLink: undefined }) }),
			clearMissing: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: capabilities }),
			clearNull: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: capabilities, policyHelperFailure: null }),
			noCapabilities: parseManagedSettingsPolicyHelperFailure({ policyHelperFailure: failure({}) }),
			noStructuredFailure: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: { structuredFailure: false, recheck: true }, policyHelperFailure: failure({}) }),
			nonBooleanRecheck: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: { structuredFailure: true, recheck: 'yes' }, policyHelperFailure: failure({}) }),
			nonObjectFailure: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: capabilities, policyHelperFailure: 'boom' }),
			malformed: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: capabilities, policyHelperFailure: failure({ message: '' }) }),
		}, {
			warning: { failure: { level: 'warning', helpUrl: 'https://docs.github.com/policy-helper' } },
			error: { failure: { level: 'error' } },
			asymmetricModeError: { failure: { level: 'error' } },
			asymmetricSeverityError: { failure: { level: 'error' } },
			clearMissing: { failure: undefined },
			clearNull: { failure: undefined },
			noCapabilities: undefined,
			noStructuredFailure: undefined,
			nonBooleanRecheck: undefined,
			nonObjectFailure: undefined,
			malformed: undefined,
		});
	});

	test('reads diagnostics according to the diagnostics capability', () => {
		const policyHelperDiagnostics = [{ code: 'a', message: 'Check proxy.' }];
		assert.deepStrictEqual({
			enabled: parseManagedSettingsPolicyHelperDiagnostics({ policyHelperCapabilities: capabilities, policyHelperDiagnostics }),
			disabled: parseManagedSettingsPolicyHelperDiagnostics({ policyHelperCapabilities: { ...capabilities, diagnostics: false }, policyHelperDiagnostics }),
			unsupported: parseManagedSettingsPolicyHelperDiagnostics({ policyHelperCapabilities: { structuredFailure: true, recheck: true }, policyHelperDiagnostics }),
			missing: parseManagedSettingsPolicyHelperDiagnostics({ policyHelperDiagnostics }),
		}, {
			enabled: { diagnostics: [{ code: 'a', severity: 'warning', message: 'Check proxy.' }] },
			disabled: { diagnostics: [] },
			unsupported: undefined,
			missing: undefined,
		});
	});

	test('parses recheck capability across failure, diagnostics, and omitted payloads', () => {
		assert.deepStrictEqual({
			combined: hasManagedSettingsPolicyHelperRecheckCapability({ policyHelperCapabilities: capabilities }),
			diagnosticsOnly: hasManagedSettingsPolicyHelperRecheckCapability({ policyHelperCapabilities: { diagnostics: true, recheck: true } }),
			failureOnly: hasManagedSettingsPolicyHelperRecheckCapability({ policyHelperCapabilities: { structuredFailure: true, recheck: true } }),
			disabled: hasManagedSettingsPolicyHelperRecheckCapability({ policyHelperCapabilities: { structuredFailure: true, recheck: false, diagnostics: true } }),
			omitted: hasManagedSettingsPolicyHelperRecheckCapability({ policyHelperCapabilities: { diagnostics: true } }),
			nonBoolean: hasManagedSettingsPolicyHelperRecheckCapability({ policyHelperCapabilities: { recheck: 'true' } }),
			missing: hasManagedSettingsPolicyHelperRecheckCapability({}),
		}, {
			combined: true,
			diagnosticsOnly: true,
			failureOnly: true,
			disabled: false,
			omitted: false,
			nonBoolean: false,
			missing: false,
		});
	});

	test('sanitizes, bounds, and drops invalid diagnostics without splitting surrogate pairs', () => {
		const many = Array.from({ length: 12 }, (_, index) => ({ code: `c${index}`, severity: 'info', message: `m${index}` }));
		const parse = (policyHelperDiagnostics: unknown) => parseManagedSettingsPolicyHelperDiagnostics({ policyHelperCapabilities: capabilities, policyHelperDiagnostics })?.diagnostics;
		const longText = `${'a'.repeat(998)}\ud83d\ude80zz`;
		const longLabel = 'L'.repeat(80);
		assert.deepStrictEqual({
			sanitized: parse([
				{
					code: 'x'.repeat(70),
					message: 'Line\u061c\u202eone\n\ttwo\u0007',
					remediation: '  Run update  ',
					helpLink: { url: 'https://contoso.com/a', label: `Docs\u2066 ${longLabel}` },
				},
				{ code: 'long', severity: 'info', message: longText, helpLink: { url: 'https://contoso.com/b', label: '   ' } },
				{ code: 'b', severity: 'error', message: 'unknown string preserved' },
				{ code: 'b2', severity: 123, message: 'non-string dropped' },
				{ code: 'b3', severity: {}, message: 'object dropped' },
				{ code: 'c', message: '' },
				{ code: 'd', message: 'http link', helpLink: { url: 'http://contoso.com' } },
				{ code: 'e', message: 'credentials', helpLink: { url: 'https://user:pw@contoso.com' } },
			]),
			count: parse(many)?.length,
			notArray: parse({ code: 'a', message: 'b' }),
		}, {
			sanitized: [
				{
					code: `${'x'.repeat(63)}\u2026`,
					severity: 'warning',
					message: 'Line one two',
					remediation: 'Run update',
					helpLink: { url: 'https://contoso.com/a', label: `${`Docs ${longLabel}`.slice(0, 63)}\u2026` },
				},
				{
					code: 'long',
					severity: 'info',
					message: `${'a'.repeat(998)}\ud83d\ude80\u2026`,
					helpLink: { url: 'https://contoso.com/b' },
				},
				{ code: 'b', severity: 'warning', message: 'unknown string preserved' },
				{ code: 'd', severity: 'warning', message: 'http link' },
				{ code: 'e', severity: 'warning', message: 'credentials' },
			],
			count: 10,
			notArray: [],
		});
	});

	test('sanitizes full Policy Helper state payloads and validates HTTPS URLs', () => {
		const maxLengthUrl = `https://contoso.com/${'a'.repeat(2048 - 'https://contoso.com/'.length)}`;
		assert.deepStrictEqual({
			valid: sanitizePolicyHelperState({
				failure: { level: 'warning', helpUrl: ' https://contoso.com/help ' },
				diagnostics: [{ code: 'p', severity: 'info', message: 'Active.' }],
				canRecheck: true,
			}),
			invalid: sanitizePolicyHelperState({
				failure: { level: 'fatal', helpUrl: 'https://user:pw@contoso.com' },
				diagnostics: 'not-an-array',
				canRecheck: 'yes',
			}),
			emptyHost: toSafeHttpsUrl('https://'),
			javascriptUrl: toSafeHttpsUrl('javascript:alert(1)'),
			credentials: toSafeHttpsUrl('https://user@contoso.com/a'),
			maxLengthAccepted: toSafeHttpsUrl(maxLengthUrl) === maxLengthUrl,
			overlongUrlRejected: toSafeHttpsUrl(`${maxLengthUrl}a`),
		}, {
			valid: {
				failure: { level: 'warning', helpUrl: 'https://contoso.com/help' },
				diagnostics: [{ code: 'p', severity: 'info', message: 'Active.' }],
				canRecheck: true,
			},
			invalid: { diagnostics: [], canRecheck: false },
			emptyHost: undefined,
			javascriptUrl: undefined,
			credentials: undefined,
			maxLengthAccepted: true,
			overlongUrlRejected: undefined,
		});
	});

	test('keeps only a text-free revision in session metadata', () => {
		const meta = withSessionPolicyHelperRevision({ other: 1 }, 'rev-1');
		assert.deepStrictEqual({
			meta,
			read: readSessionPolicyHelperRevision({ _meta: meta }),
			emptyRevision: readSessionPolicyHelperRevision({ _meta: { 'vscode.policyHelper': { revision: '' } } }),
			malformedSlot: readSessionPolicyHelperRevision({ _meta: { 'vscode.policyHelper': 'rev-1' } }),
			cleared: withSessionPolicyHelperRevision(meta, undefined),
			clearedEmpty: withSessionPolicyHelperRevision(withSessionPolicyHelperRevision(undefined, 'rev-1'), undefined),
		}, {
			meta: { other: 1, 'vscode.policyHelper': { revision: 'rev-1' } },
			read: 'rev-1',
			emptyRevision: undefined,
			malformedSlot: undefined,
			cleared: { other: 1 },
			clearedEmpty: undefined,
		});
	});
});
