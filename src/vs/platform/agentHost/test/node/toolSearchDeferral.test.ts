/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { NON_DEFERRED_CLIENT_TOOL_NAMES, searchToolsWithoutClient } from '../../node/copilot/toolSearchDeferral.js';
import { CLIENT_TOOL_SEARCH_REFERENCE_NAME, RUNTIME_TOOL_SEARCH_TOOL_NAME } from '../../common/toolSearchConstants.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';

suite('toolSearchDeferral', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	suite('searchToolsWithoutClient', () => {
		test('loads exactly named tools, otherwise lists the loadable names', () => {
			const preamble = 'No client is connected, so tool search only matches exact tool names and client tools are unavailable.';
			const candidates = [
				{ name: 'list_sessions', description: 'List the agent sessions on this host.' },
				{ name: 'readAgentMergeCI', description: 'Read CI diagnostics for failed required checks.' },
				{ name: 'rerunAgentMergeWorkflow', description: 'Rerun a GitHub Actions workflow for a failed required check.' },
			];
			assert.deepStrictEqual(
				[
					searchToolsWithoutClient('readAgentMergeCI rerunAgentMergeWorkflow', candidates),
					searchToolsWithoutClient('Use `RERUNAGENTMERGEWORKFLOW`, then list_sessions.', candidates),
					searchToolsWithoutClient('rerun the failed workflow', candidates),
					searchToolsWithoutClient('readAgentMergeCI', []),
				],
				[
					{ toolNames: ['readAgentMergeCI', 'rerunAgentMergeWorkflow'], textResultForLlm: `${preamble} Loaded: readAgentMergeCI, rerunAgentMergeWorkflow.` },
					{ toolNames: ['rerunAgentMergeWorkflow', 'list_sessions'], textResultForLlm: `${preamble} Loaded: rerunAgentMergeWorkflow, list_sessions.` },
					{ toolNames: [], textResultForLlm: `${preamble} No tool name matched. Search again with the exact name of one of these tools: list_sessions, readAgentMergeCI, rerunAgentMergeWorkflow.` },
					{ toolNames: [], textResultForLlm: `${preamble} No other deferred tools can be loaded.` },
				],
			);
		});
	});

	suite('constants', () => {
		test('runtime / client tool-search names are distinct and stable', () => {
			assert.strictEqual(RUNTIME_TOOL_SEARCH_TOOL_NAME, 'tool_search_tool');
			assert.strictEqual(CLIENT_TOOL_SEARCH_REFERENCE_NAME, 'toolSearch');
			assert.notStrictEqual(RUNTIME_TOOL_SEARCH_TOOL_NAME, CLIENT_TOOL_SEARCH_REFERENCE_NAME);
		});

		test('non-deferred client allowlist is the reviewed baseline', () => {
			// Each name here is a client tool definition sent to the model on every
			// request. See AGENTS.md §9 before adding one.
			assert.deepStrictEqual([...NON_DEFERRED_CLIENT_TOOL_NAMES].sort(), []);
			assert.strictEqual(NON_DEFERRED_CLIENT_TOOL_NAMES.has(CLIENT_TOOL_SEARCH_REFERENCE_NAME), false);
		});
	});
});
