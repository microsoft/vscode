/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CopilotHookPolicyRequirement, getCopilotConfirmedHookPolicy } from '../../node/copilot/copilotHookPolicy.js';

suite('Copilot hook policy', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the strongest hooks restriction the runtime reports', () => {
		const reported: Record<string, { readonly settings?: unknown }> = {
			nothing: {},
			failClosedOnly: { settings: {} },
			allowManagedHooksOnly: { settings: { allowManagedHooksOnly: true, strictPluginOnlyCustomization: ['hooks'] } },
			allowManagedHooksOnlyFalse: { settings: { allowManagedHooksOnly: false } },
			strictAllSurfaces: { settings: { strictPluginOnlyCustomization: true } },
			strictHooks: { settings: { strictPluginOnlyCustomization: ['hooks', 'skills'] } },
			strictWithoutHooks: { settings: { strictPluginOnlyCustomization: ['skills', 'agents', 'mcp'] } },
			strictFalse: { settings: { strictPluginOnlyCustomization: false } },
		};
		assert.deepStrictEqual(Object.fromEntries(Object.entries(reported).map(([name, resolved]) => [name, getCopilotConfirmedHookPolicy(resolved)])), {
			nothing: CopilotHookPolicyRequirement.None,
			failClosedOnly: CopilotHookPolicyRequirement.None,
			allowManagedHooksOnly: CopilotHookPolicyRequirement.OrganizationHooksOnly,
			allowManagedHooksOnlyFalse: CopilotHookPolicyRequirement.None,
			strictAllSurfaces: CopilotHookPolicyRequirement.PluginHooksOnly,
			strictHooks: CopilotHookPolicyRequirement.PluginHooksOnly,
			strictWithoutHooks: CopilotHookPolicyRequirement.None,
			strictFalse: CopilotHookPolicyRequirement.None,
		});
	});
});
