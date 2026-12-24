/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * IDs of the tools that list and suggest Copilot connectors. They live in `chat/common` so the
 * tools service can refer to them without depending on the tool implementations.
 */
export const enum CopilotConnectorToolId {
	List = 'vscode_listConnectors',
	Suggest = 'vscode_suggestConnector',
}
