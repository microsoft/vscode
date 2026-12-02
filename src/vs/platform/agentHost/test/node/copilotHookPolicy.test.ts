/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CopilotHookPolicyRequirement, isCopilotHookPolicyConfirmed } from '../../node/copilot/copilotHookPolicy.js';

suite('Copilot hook policy', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('confirms a VS Code hooks restriction only when the runtime reports one at least as strict', () => {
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
		const confirmed = (requirement: CopilotHookPolicyRequirement) => Object.entries(reported).filter(([, resolved]) => isCopilotHookPolicyConfirmed(requirement, resolved)).map(([name]) => name);

		assert.deepStrictEqual({
			none: confirmed(CopilotHookPolicyRequirement.None),
			pluginHooksOnly: confirmed(CopilotHookPolicyRequirement.PluginHooksOnly),
			organizationHooksOnly: confirmed(CopilotHookPolicyRequirement.OrganizationHooksOnly),
		}, {
			none: Object.keys(reported),
			pluginHooksOnly: ['allowManagedHooksOnly', 'strictAllSurfaces', 'strictHooks'],
			organizationHooksOnly: ['allowManagedHooksOnly'],
		});
	});
});
