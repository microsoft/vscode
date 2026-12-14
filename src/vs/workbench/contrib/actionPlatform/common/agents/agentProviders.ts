/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AgentCliId } from '../../../../../platform/actionPlatformRequest/common/actionPlatformAgentProcess.js';
import { IAgentProvider } from '../actionPlatformAgents.js';
import { ClaudeCodeAgent } from './claudeCodeAgent.js';
import { CodexAgent } from './codexAgent.js';
import { CopilotAgent } from './copilotAgent.js';
import { GeminiAgent } from './geminiAgent.js';

const providers: Record<AgentCliId, IAgentProvider> = {
	claude: new ClaudeCodeAgent(),
	codex: new CodexAgent(),
	gemini: new GeminiAgent(),
	copilot: new CopilotAgent(),
};

export function agentProvider(id: AgentCliId): IAgentProvider {
	return providers[id];
}
