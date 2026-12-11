/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** `InitializeResult._meta` key listing the custom channel schemes a host serves to the client. */
export const AgentHostCustomChannelsMetaKey = 'vscode.customChannels';

export function servesAgentHostCustomChannel(result: { readonly _meta?: Readonly<Record<string, unknown>> } | undefined, scheme: string): boolean {
	const schemes = result?._meta?.[AgentHostCustomChannelsMetaKey];
	return Array.isArray(schemes) && schemes.includes(scheme);
}
