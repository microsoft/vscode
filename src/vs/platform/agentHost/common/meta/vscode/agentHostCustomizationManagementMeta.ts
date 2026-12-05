/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export const AgentHostPluginManagementCapability = 'vscode.pluginManagement';
export const AgentHostCatalogManagementCapability = 'vscode.customizationCatalogManagement';

export function supportsAgentHostPluginManagement(result: { readonly _meta?: Readonly<Record<string, unknown>> } | undefined): boolean {
	return result?._meta?.[AgentHostPluginManagementCapability] === true;
}

export function supportsAgentHostCatalogManagement(result: { readonly _meta?: Readonly<Record<string, unknown>> } | undefined): boolean {
	return result?._meta?.[AgentHostCatalogManagementCapability] === true;
}
