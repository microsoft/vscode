/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CollabAgentTool } from './protocol/generated/v2/CollabAgentTool.js';

/** Tool names the host gives Codex's built-in thread items. */
export const CodexItemToolName = {
	Shell: 'shell',
	WebSearch: 'web_search',
	ImageGeneration: 'image_gen.imagegen',
	FileEdit: 'file_edit',
	Compact: 'compact',
} as const;

/** Every Codex collaboration tool, so regenerating the protocol with a new one fails to compile until it is listed. */
const collabAgentTools = {
	spawnAgent: true,
	sendInput: true,
	resumeAgent: true,
	wait: true,
	closeAgent: true,
	sendMessage: true,
	followupTask: true,
	interruptAgent: true,
	listAgents: true,
} satisfies Record<CollabAgentTool, true>;

/** The tool name the host gives a Codex collaboration tool call. */
export function codexCollabAgentToolName(tool: CollabAgentTool): string {
	return `codex.${tool}`;
}

/** Every tool name the host gives Codex's built-in items and collaboration tools. */
export const CODEX_TOOL_NAMES: readonly string[] = [
	...Object.values(CodexItemToolName),
	...(Object.keys(collabAgentTools) as CollabAgentTool[]).map(codexCollabAgentToolName),
];
