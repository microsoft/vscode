/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { parseManagedSettingsPolicyHelperFailure, readSessionPolicyHelperFailure, withSessionPolicyHelperFailure } from '../../common/meta/agentPolicyHelperFailureMeta.js';

suite('Agent policy helper failure metadata', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const capabilities = { structuredFailure: true, recheck: true };
	const failure = (overrides: Record<string, unknown>) => ({
		category: 'helperExit',
		failureMode: 'ignore',
		severity: 'warning',
		reason: 'nonZeroExit',
		message: 'helper failed with secret details',
		remediation: 'contact your admin',
		previousPolicyRetained: true,
		helpLink: { url: 'https://docs.github.com/policy-helper' },
		...overrides,
	});

	test('parses warning, error, clear, and untrusted payloads', () => {
		assert.deepStrictEqual({
			warning: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: capabilities, policyHelperFailure: failure({}) }),
			error: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: capabilities, policyHelperFailure: failure({ failureMode: 'failClosed', severity: 'error', previousPolicyRetained: false, helpLink: { url: 'http://insecure.example' } }) }),
			clearMissing: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: capabilities }),
			clearNull: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: capabilities, policyHelperFailure: null }),
			noCapabilities: parseManagedSettingsPolicyHelperFailure({ policyHelperFailure: failure({}) }),
			noStructuredFailure: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: { structuredFailure: false, recheck: true }, policyHelperFailure: failure({}) }),
			malformed: parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: capabilities, policyHelperFailure: failure({ message: '' }) }),
		}, {
			warning: { failure: { level: 'warning', failureMode: 'ignore', previousPolicyRetained: true, helpUrl: 'https://docs.github.com/policy-helper' } },
			error: { failure: { level: 'error', failureMode: 'failClosed', previousPolicyRetained: false } },
			clearMissing: { failure: undefined },
			clearNull: { failure: undefined },
			noCapabilities: undefined,
			noStructuredFailure: undefined,
			malformed: undefined,
		});
	});

	test('round-trips through session metadata without helper text', () => {
		const parsed = parseManagedSettingsPolicyHelperFailure({ policyHelperCapabilities: capabilities, policyHelperFailure: failure({}) });
		const meta = withSessionPolicyHelperFailure({ other: 1 }, parsed?.failure);
		assert.deepStrictEqual({
			meta,
			read: readSessionPolicyHelperFailure({ _meta: meta }),
			cleared: withSessionPolicyHelperFailure(meta, undefined),
			clearedEmpty: withSessionPolicyHelperFailure(withSessionPolicyHelperFailure(undefined, parsed?.failure), undefined),
		}, {
			meta: { other: 1, 'vscode.policyHelperFailure': { level: 'warning', failureMode: 'ignore', previousPolicyRetained: true, helpUrl: 'https://docs.github.com/policy-helper' } },
			read: { level: 'warning', failureMode: 'ignore', previousPolicyRetained: true, helpUrl: 'https://docs.github.com/policy-helper' },
			cleared: { other: 1 },
			clearedEmpty: undefined,
		});
	});
});
