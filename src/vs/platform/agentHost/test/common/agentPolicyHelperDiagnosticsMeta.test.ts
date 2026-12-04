/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { parseManagedSettingsPolicyHelperDiagnostics, readSessionPolicyHelperDiagnosticsRevision, withSessionPolicyHelperDiagnosticsRevision } from '../../common/meta/agentPolicyHelperDiagnosticsMeta.js';

suite('Agent policy helper diagnostics metadata', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const capabilities = { structuredFailure: true, recheck: true, diagnostics: true };

	test('reads diagnostics only with the diagnostics capability', () => {
		const policyHelperDiagnostics = [{ code: 'a', message: 'Check proxy.' }];
		assert.deepStrictEqual({
			enabled: parseManagedSettingsPolicyHelperDiagnostics({ policyHelperCapabilities: capabilities, policyHelperDiagnostics }),
			disabled: parseManagedSettingsPolicyHelperDiagnostics({ policyHelperCapabilities: { ...capabilities, diagnostics: false }, policyHelperDiagnostics }),
			missing: parseManagedSettingsPolicyHelperDiagnostics({ policyHelperDiagnostics }),
		}, {
			enabled: [{ code: 'a', severity: 'warning', message: 'Check proxy.' }],
			disabled: [],
			missing: [],
		});
	});

	test('sanitizes, bounds, and drops invalid entries', () => {
		const many = Array.from({ length: 12 }, (_, index) => ({ code: `c${index}`, severity: 'info', message: `m${index}` }));
		const parse = (policyHelperDiagnostics: unknown) => parseManagedSettingsPolicyHelperDiagnostics({ policyHelperCapabilities: capabilities, policyHelperDiagnostics });
		assert.deepStrictEqual({
			sanitized: parse([
				{ code: 'x'.repeat(70), message: 'Line\u202eone\n\ttwo\u0007', remediation: '  ', helpLink: { url: 'https://contoso.com/a', label: 'Docs\u2066' } },
				{ code: 'b', severity: 'error', message: 'dropped' },
				{ code: 'c', message: '' },
				{ code: 'd', message: 'http link', helpLink: { url: 'http://contoso.com' } },
				{ code: 'e', message: 'credentials', helpLink: { url: 'https://user:pw@contoso.com' } },
			]),
			count: parse(many).length,
			notArray: parse({ code: 'a', message: 'b' }),
		}, {
			sanitized: [
				{ code: `${'x'.repeat(63)}\u2026`, severity: 'warning', message: 'Line one two', helpLink: { url: 'https://contoso.com/a', label: 'Docs' } },
				{ code: 'd', severity: 'warning', message: 'http link' },
				{ code: 'e', severity: 'warning', message: 'credentials' },
			],
			count: 10,
			notArray: [],
		});
	});

	test('keeps only a text-free revision in session metadata', () => {
		const meta = withSessionPolicyHelperDiagnosticsRevision({ other: 1 }, 'rev-1');
		assert.deepStrictEqual({
			meta,
			read: readSessionPolicyHelperDiagnosticsRevision({ _meta: meta }),
			cleared: withSessionPolicyHelperDiagnosticsRevision(meta, undefined),
			clearedEmpty: withSessionPolicyHelperDiagnosticsRevision(withSessionPolicyHelperDiagnosticsRevision(undefined, 'rev-1'), undefined),
		}, {
			meta: { other: 1, 'vscode.policyHelperDiagnostics': { revision: 'rev-1' } },
			read: 'rev-1',
			cleared: { other: 1 },
			clearedEmpty: undefined,
		});
	});
});
