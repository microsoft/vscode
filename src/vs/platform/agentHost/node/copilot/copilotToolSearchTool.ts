/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Tool } from '@microsoft/copilot-sdk';
import { RUNTIME_TOOL_SEARCH_TOOL_NAME } from '../../common/toolSearchConstants.js';

const toolSearchDescription = 'Search for relevant tools by describing what you need. Returns tool references for tools matching your query. Use this when you need to find a tool but aren\'t sure of its exact name. Check the deferred tools list in your instructions for the full set of deferred tools, and include relevant tool names from that list in your query for more accurate results. Use broad queries to find all related tools in a single call rather than making multiple narrow searches.';

export type CopilotToolSearchArgs = { readonly query?: unknown };

/** Overrides the runtime's built-in tool search, so the host ranks the deferred tools. */
export function createCopilotToolSearchTool(handler: NonNullable<Tool<CopilotToolSearchArgs>['handler']>): Tool<CopilotToolSearchArgs> {
	return {
		name: RUNTIME_TOOL_SEARCH_TOOL_NAME,
		description: toolSearchDescription,
		parameters: {
			type: 'object',
			properties: {
				query: {
					type: 'string',
					description: 'Natural language description of what tool capability you are looking for. Use broad queries to cover related tools in one search (e.g., "github" instead of separate searches for issues and PRs).',
				},
			},
			required: ['query'],
		},
		overridesBuiltInTool: true,
		defer: 'never',
		skipPermission: true,
		handler,
	};
}
