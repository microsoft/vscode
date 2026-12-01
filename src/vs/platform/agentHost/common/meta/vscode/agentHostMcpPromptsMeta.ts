/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export const AgentHostMcpPromptsCapabilityMetaKey = 'vscode.mcpPrompts';

export function supportsAgentHostMcpPrompts(source: { readonly _meta?: Record<string, unknown> } | undefined): boolean {
	return source?._meta?.[AgentHostMcpPromptsCapabilityMetaKey] === true;
}
