/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ToolDefinition } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { browserChatToolReferenceNames } from '../../../../../../platform/browserView/common/browserChatToolReferenceNames.js';
import type { ILanguageModelToolsService, IToolData } from '../../../common/tools/languageModelToolsService.js';
import { withAgentToolPreferences } from '../../../../../../platform/agentHost/common/meta/agentToolCallMeta.js';
import { withAgentToolFullReferenceName } from '../../../../../../platform/agentHost/common/meta/agentToolDefinitionMeta.js';
import { isCopilotAgentHostSessionType } from '../../../../../../platform/agentHost/common/agentHostSessionType.js';

const notebookToolReferenceNames = new Set([
	'createJupyterNotebook',
	'editNotebook',
	'runNotebookCell',
	'getNotebookSummary',
	'readNotebookCellOutput',
]);
const browserToolReferenceNames = new Set<string>(browserChatToolReferenceNames);

/**
 * Tags a client tool that only Copilot agent-host sessions receive, because it serves a capability other
 * harnesses do not have, such as Copilot connectors.
 */
export const COPILOT_AGENT_HOST_ONLY_TOOL_TAG = 'agentHost.copilotOnly';

/** Whether sessions of `sessionType` can receive `tool` as a client tool. */
export function isClientToolForSessionType(tool: { readonly tags?: readonly string[] }, sessionType: string): boolean {
	return !tool.tags?.includes(COPILOT_AGENT_HOST_ONLY_TOOL_TAG) || isCopilotAgentHostSessionType(sessionType);
}

/**
 * Converts an internal {@link IToolData} to a protocol {@link ToolDefinition}.
 */
export function toolDataToDefinition(tool: IToolData, referenceName?: string): ToolDefinition {
	const definition: ToolDefinition = {
		name: tool.toolReferenceName ?? tool.id,
		title: tool.displayName,
		description: tool.modelDescription,
	};
	if (tool.inputSchema?.type === 'object') {
		definition.inputSchema = tool.inputSchema as ToolDefinition['inputSchema'];
	}
	return withAgentToolFullReferenceName(withAgentToolPreferences(definition, tool.agentHostPreferences), referenceName);
}

/**
 * Creates a function that returns the names agent files use to reference tools. The names of non-internal tools come
 * from one snapshot of the tools service's full reference names, taken when the first of them is needed.
 */
export function createAgentFileToolReferenceNameResolver(toolsService: ILanguageModelToolsService): (tool: IToolData) => string {
	let getFullReferenceName: ((tool: IToolData) => string) | undefined;
	return tool => {
		const referenceName = tool.toolReferenceName ?? tool.displayName;
		if (tool.source.type !== 'internal') {
			getFullReferenceName ??= toolsService.createFullReferenceNameResolver();
			return getFullReferenceName(tool);
		}
		if (browserToolReferenceNames.has(referenceName)) {
			return `browser/${referenceName}`;
		}
		if (notebookToolReferenceNames.has(referenceName)) {
			return `notebook/${referenceName}`;
		}
		return `vscode/${referenceName}`;
	};
}
