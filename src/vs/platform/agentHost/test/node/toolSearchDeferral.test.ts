/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { describeToolSearchResult, NON_DEFERRED_CLIENT_TOOL_NAMES } from '../../node/copilot/toolSearchDeferral.js';
import { CLIENT_TOOL_SEARCH_REFERENCE_NAME, RUNTIME_TOOL_SEARCH_TOOL_NAME } from '../../common/toolSearchConstants.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';

suite('toolSearchDeferral', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('describes matches, misses and missing client tools to the model', () => {
		const candidates = [{ name: 'list_sessions', description: '' }, { name: 'readAgentMergeCI', description: '' }];
		assert.deepStrictEqual([
			describeToolSearchResult(['list_sessions'], candidates, false),
			describeToolSearchResult([], candidates, false),
			describeToolSearchResult([], [], false),
			describeToolSearchResult(['list_sessions'], candidates, true),
			describeToolSearchResult([], candidates, true),
			describeToolSearchResult([], [], true),
		], [
			'["list_sessions"]',
			'No tool matched. Search again with the exact name of one of these tools: list_sessions, readAgentMergeCI.',
			'No other deferred tools can be loaded.',
			'No client is connected, so client tools are unavailable. Loaded: list_sessions.',
			'No client is connected, so client tools are unavailable. No tool matched. Search again with the exact name of one of these tools: list_sessions, readAgentMergeCI.',
			'No client is connected, so client tools are unavailable. No other deferred tools can be loaded.',
		]);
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
