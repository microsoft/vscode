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

export interface IHostToolSearchResult {
	readonly toolNames: readonly string[];
	readonly textResultForLlm: string;
}

const HOST_TOOL_SEARCH_PREAMBLE = 'No client is connected, so tool search only matches exact tool names and client tools are unavailable.';

/** `candidates` must already exclude client tools, which cannot run without a client. */
export function searchToolsWithoutClient(query: string, candidates: readonly IToolSearchCandidate[]): IHostToolSearchResult {
	const namesByLowerCase = new Map(candidates.map(candidate => [candidate.name.toLowerCase(), candidate.name]));
	const toolNames = new Set<string>();
	for (const word of query.split(/[^\w.\-/]+/)) {
		const name = namesByLowerCase.get(word.replace(/^[.\-/]+|[.\-/]+$/g, '').toLowerCase());
		if (name) {
			toolNames.add(name);
		}
	}
	if (toolNames.size > 0) {
		return { toolNames: [...toolNames], textResultForLlm: `${HOST_TOOL_SEARCH_PREAMBLE} Loaded: ${[...toolNames].join(', ')}.` };
	}
	if (candidates.length === 0) {
		return { toolNames: [], textResultForLlm: `${HOST_TOOL_SEARCH_PREAMBLE} No other deferred tools can be loaded.` };
	}
	return {
		toolNames: [],
		textResultForLlm: `${HOST_TOOL_SEARCH_PREAMBLE} No tool name matched. Search again with the exact name of one of these tools: ${candidates.map(candidate => candidate.name).join(', ')}.`,
	};
}
