/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IToolSearchCandidate } from '../../common/meta/agentToolCallMeta.js';

export { CLIENT_TOOL_SEARCH_REFERENCE_NAME, RUNTIME_TOOL_SEARCH_TOOL_NAME } from '../../common/toolSearchConstants.js';

/**
 * Non-deferred client tools. Every entry is sent to the model on every request;
 * see the eager-slot criteria in `src/vs/platform/agentHost/AGENTS.md` section 9.
 */
export const NON_DEFERRED_CLIENT_TOOL_NAMES: ReadonlySet<string> = new Set<string>([]);

/** Tool count above which MCP and external tools are deferred behind tool search, so any extra tool defers. */
export const TOOL_SEARCH_DEFER_THRESHOLD = 1;

/** Most tools one request to an OpenAI-compatible API may carry; the API rejects larger requests. */
export const OPENAI_COMPATIBLE_MAX_TOOLS = 128;

const CLIENT_TOOLS_UNAVAILABLE = 'No client is connected, so client tools are unavailable.';

/** Describes a search to the model. `candidates` must exclude the client tools that `clientToolsUnavailable` reports. */
export function describeToolSearchResult(toolNames: readonly string[], candidates: readonly IToolSearchCandidate[], clientToolsUnavailable: boolean): string {
	if (toolNames.length > 0) {
		return clientToolsUnavailable ? `${CLIENT_TOOLS_UNAVAILABLE} Loaded: ${toolNames.join(', ')}.` : JSON.stringify(toolNames);
	}
	const outcome = candidates.length === 0
		? 'No other deferred tools can be loaded.'
		: `No tool matched. Search again with the exact name of one of these tools: ${candidates.map(candidate => candidate.name).join(', ')}.`;
	return clientToolsUnavailable ? `${CLIENT_TOOLS_UNAVAILABLE} ${outcome}` : outcome;
}
