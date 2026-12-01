/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { MCP } from '../../mcp/common/modelContextProtocol.js';

export interface IAgentHostMcpPrompt {
	readonly serverName: string;
	readonly serverLabel: string;
	readonly prompt: MCP.Prompt;
}
