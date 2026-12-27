/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { ExtensionIdentifier, IExtensionDescription } from '../../../../../platform/extensions/common/extensions.js';
import { IMcpServer, MCP_PLUGIN_COLLECTION_ID_PREFIX, McpCollectionDefinition, McpCollectionProvenance } from '../../../mcp/common/mcpTypes.js';
import { AICustomizationScope } from '../../common/aiCustomizationWorkspaceService.js';
import { ICustomizationMcpServerSupplier } from '../../common/customizationHarness/customizationMcpServerOperations.js';

const COPILOT_EXTENSION_IDS = ['github.copilot', 'github.copilot-chat'];

/** Whether an extension is Copilot's own, whose MCP servers are built in. */
export function isCopilotExtension(id: ExtensionIdentifier): boolean {
	return COPILOT_EXTENSION_IDS.some(copilotId => ExtensionIdentifier.equals(id, copilotId));
}

/** Where a server of one of VS Code's MCP collections applies, and what supplies it. */
export interface IMcpCollectionProvenance {
	readonly scope: AICustomizationScope;
	/** The plugin whose MCP configuration defines the server: the string form of the plugin's URI. */
	readonly pluginId?: string;
	/** The extension that provides the server. */
	readonly extensionId?: ExtensionIdentifier;
}

/**
 * Returns where a server of the MCP collection `collectionId` applies. Plugins and extensions belong to the user who
 * installed them, except Copilot's own extensions, whose servers are built in, like servers of collections that no
 * configuration defines.
 */
export function getMcpCollectionProvenance(collectionId: string, collection: McpCollectionDefinition | undefined): IMcpCollectionProvenance {
	if (collectionId.startsWith(MCP_PLUGIN_COLLECTION_ID_PREFIX)) {
		return { scope: 'user', pluginId: collectionId.slice(MCP_PLUGIN_COLLECTION_ID_PREFIX.length) };
	}
	const source = collection?.source;
	if (source instanceof ExtensionIdentifier) {
		return { scope: isCopilotExtension(source) ? 'application' : 'user', extensionId: source };
	}
	switch (collection?.provenance) {
		case McpCollectionProvenance.UserProfile:
		case McpCollectionProvenance.RemoteUser:
		case McpCollectionProvenance.Plugin:
			return { scope: 'user' };
		case McpCollectionProvenance.WorkspaceConfiguration:
		case McpCollectionProvenance.WorkspaceFolderConfiguration:
		case McpCollectionProvenance.WorkspaceDotMcp:
			return { scope: 'workspace' };
		case McpCollectionProvenance.ExternalConfiguration:
			return { scope: McpCollectionDefinition.isWorkspaceDiscovered(collection) ? 'workspace' : 'user' };
	}
	return { scope: 'application' };
}

/** Names the extension that supplies an MCP server, by its display name when it is installed. */
export function getMcpExtensionSupplier(extensionId: ExtensionIdentifier, extensions: readonly IExtensionDescription[]): ICustomizationMcpServerSupplier {
	const label = extensions.find(extension => ExtensionIdentifier.equals(extension.identifier, extensionId))?.displayName;
	return { kind: 'extension', id: extensionId.value, ...(label ? { label } : {}) };
}

/** The file that defines a server of one of VS Code's MCP collections, when there is one to open. */
export function getMcpServerDefinitionUri(definitions: ReturnType<ReturnType<IMcpServer['readDefinitions']>['get']>): URI | undefined {
	return definitions.server?.presentation?.origin?.uri ?? definitions.collection?.presentation?.origin;
}
