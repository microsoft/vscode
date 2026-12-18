/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Reference names of the client tools that list and suggest Copilot connectors. The workbench
 * implements and forwards the tools under these names, and the agent host gates prompt guidance on
 * them, so both sides refer to the same literals.
 */
export const enum CopilotConnectorToolName {
	List = 'listConnectors',
	Suggest = 'suggestConnector',
}
