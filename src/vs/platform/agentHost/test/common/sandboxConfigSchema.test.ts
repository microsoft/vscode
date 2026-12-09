/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { isChatDefaultSandboxEnabled, isHostSandboxEnabled, withNewChatSandboxPreferences } from '../../common/sandboxConfigSchema.js';
import type { SessionConfigSchema } from '../../common/state/protocol/commands.js';

suite('Sandbox config schema', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const current: SessionConfigSchema = { type: 'object', properties: { sandbox: { type: 'object', title: 'Sandbox' }, sandboxDefaults: { type: 'object', title: 'Sandbox Defaults' } } };
	const older: SessionConfigSchema = { type: 'object', properties: { sandbox: { type: 'object', title: 'Sandbox' } } };

	test('a new Copilot chat records its own sandbox preferences only on a host that keeps its own defaults', () => {
		assert.deepStrictEqual([
			withNewChatSandboxPreferences('copilotcli', undefined, { schema: current }),
			withNewChatSandboxPreferences('copilotcli', { sandboxPreferences: { allowNetwork: false } }, { schema: current }),
			withNewChatSandboxPreferences('copilotcli', { mode: 'plan' }, { schema: older }),
			withNewChatSandboxPreferences('claude', undefined, { schema: current }),
		], [
			{ sandboxPreferences: {} },
			{ sandboxPreferences: { allowNetwork: false } },
			{ mode: 'plan' },
			undefined,
		]);
	});

	test('a new chat\'s default enablement is the host defaults, or the shared values on an older host', () => {
		const values = { sandbox: { enabled: 'on' }, sandboxDefaults: { enabled: 'off' } };
		assert.deepStrictEqual([isHostSandboxEnabled({ schema: current, values }), isHostSandboxEnabled({ schema: older, values })], [false, true]);
	});

	test('the Default label follows the host order: layers over the host default unless a profile is assigned, then policy', () => {
		const root = { schema: current, values: { sandboxDefaults: { enabled: 'off' } } };
		const withProfile = { schema: current, values: { ...root.values, sandboxProfile: { id: 'p', name: 'P', sandbox: { enabled: 'off' } } } };
		const layers = { sandboxPreferences: { userSettings: [{ source: 'a', rules: { enabled: 'off' } }, { source: 'b', rules: { enabled: 'on' } }] } };
		const policyOff = { sandboxPreferences: { ...layers.sandboxPreferences, policy: { enabled: 'off' } } };
		assert.deepStrictEqual([
			isChatDefaultSandboxEnabled(root, { sandboxPreferences: {} }),
			isChatDefaultSandboxEnabled(root, layers),
			isChatDefaultSandboxEnabled(withProfile, layers),
			isChatDefaultSandboxEnabled(root, policyOff),
		], [false, true, false, false]);
	});
});
