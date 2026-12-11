/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { isCodeOwnedAgentProvider, toAgentHostTelemetryProvider } from '../../common/agentHostTelemetryProvider.js';

suite('agentHostTelemetryProvider', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('collapses user-configured ACP agents to their family and keeps built-in providers', () => {
		const providers = ['copilotcli', 'claude', 'codex', 'acp-CANARY', 'acp-', undefined];
		assert.deepStrictEqual({
			codeOwned: providers.filter((p): p is string => p !== undefined).map(isCodeOwnedAgentProvider),
			reported: providers.map(toAgentHostTelemetryProvider),
		}, {
			codeOwned: [true, true, true, false, false],
			reported: ['copilotcli', 'claude', 'codex', 'acp', 'acp', undefined],
		});
	});
});
