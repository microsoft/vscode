/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { isHostSandboxEnabled, withNewChatSandboxPreferences } from '../../common/sandboxConfigSchema.js';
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
});
