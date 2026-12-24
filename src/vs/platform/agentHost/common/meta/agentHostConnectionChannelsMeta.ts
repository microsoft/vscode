/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export { AgentHostWindowedChatHistoryCapability, supportsWindowedChatHistory } from './vscode/agentHostWindowedChatHistoryMeta.js';

/**
 * `InitializeResult._meta` key listing the implementation-defined (`x-`) connection channel schemes a host serves to
 * the client. Protocol-defined connection channels, such as `ahp-search:`, are advertised by their own capability
 * instead. The value keeps its original name for compatibility.
 */
export const AgentHostConnectionChannelsMetaKey = 'vscode.customChannels';

/** Whether the host serves the implementation-defined connection channel `scheme`. */
export function servesAgentHostConnectionChannel(result: { readonly _meta?: Readonly<Record<string, unknown>> } | undefined, scheme: string): boolean {
	const schemes = result?._meta?.[AgentHostConnectionChannelsMetaKey];
	return Array.isArray(schemes) && schemes.includes(scheme);
}
