/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import type { IAgentServerToolDefinition, IAgentServerToolHost } from '../../common/agentServerTools.js';
import type { IClaudeAgentSdkService } from './claudeAgentSdkService.js';
import { extractToolUseId } from './clientTools/claudeClientToolMcpServer.js';

/**
 * Name of the single in-process MCP server that surfaces the agent host's
 * server tools (feedback "comments" today, more in the future) to the Claude
 * SDK via `Options.mcpServers['host']`.
 *
 * Distinct from the client-tool server ({@link CLAUDE_CLIENT_MCP_SERVER_NAME})
 * because the two have opposite execution models: client tools round-trip to
 * the workbench, whereas server tools execute in-process against the session's
 * own state channels.
 */
export const CLAUDE_SERVER_TOOL_MCP_SERVER_NAME = 'host';

/**
 * Prefix the given server tool names into the SDK names the model sees
 * (`mcp__<server>__<tool>`). The Anthropic SDK prefixes every in-process MCP
 * tool with `mcp__<serverName>__`, so callers feed the result into
 * `Options.allowedTools` to auto-approve the server tools without prompting —
 * they only read or mutate the session's own server-held state and never touch
 * the workspace, shell, or network.
 *
 * Takes the names from the host (rather than a static list) so any contributed
 * server tool is auto-approved automatically.
 */
export function serverToolAllowList(toolNames: readonly string[]): string[] {
	return toolNames.map(name => `mcp__${CLAUDE_SERVER_TOOL_MCP_SERVER_NAME}__${name}`);
}

/** Returns the bare host server-tool name from its Claude SDK-prefixed name. */
export function extractServerToolName(toolName: string): string | undefined {
	const prefix = `mcp__${CLAUDE_SERVER_TOOL_MCP_SERVER_NAME}__`;
	return toolName.startsWith(prefix) ? toolName.slice(prefix.length) : undefined;
}

/**
 * Build the per-session in-process MCP server that surfaces the agent host's
 * server tools to the Claude SDK.
 *
 * Unlike {@link buildClientToolMcpServer}, these tools do not round-trip to
 * the workbench: each handler executes synchronously in-process via
 * {@link IAgentServerToolHost.executeTool} against the session's own state and
 * returns the textual tool result directly. A throwing host (invalid
 * arguments, unknown tool) degrades to an `isError` result rather than
 * rejecting, mirroring the client-tool server.
 *
 * Pure factory — no SDK loading beyond the injected {@link IClaudeAgentSdkService}.
 */
export async function buildServerToolMcpServer(
	host: IAgentServerToolHost,
	chatUri: string,
	sdk: IClaudeAgentSdkService,
	definitions: readonly IAgentServerToolDefinition[] = host.definitions,
	takeSkippedResult?: (toolUseId: string) => string | undefined,
): Promise<McpSdkServerConfigWithInstance> {
	const { jsonSchemaToZodRawShape } = await import('./clientTools/claudeJsonSchemaToZod.js');
	const tools = await Promise.all(definitions.map(def => sdk.tool(
		def.name,
		def.description ?? '',
		jsonSchemaToZodRawShape(def.deferLoading === true ? def.deferredInputSchema ?? def.inputSchema : def.inputSchema),
		async (args, extra) => {
			const toolUseId = extractToolUseId(extra);
			// A call a person skipped completes with the tool's skip result, without executing it
			const skipped = toolUseId !== undefined ? takeSkippedResult?.(toolUseId) : undefined;
			if (skipped !== undefined) {
				return { content: [{ type: 'text' as const, text: skipped }] };
			}
			try {
				const text = await host.executeTool(chatUri, def.name, args, toolUseId);
				return { content: [{ type: 'text' as const, text }] };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: 'text' as const, text: message }], isError: true };
			}
		},
		def.deferLoading === undefined ? undefined : { alwaysLoad: !def.deferLoading },
	)));
	return sdk.createSdkMcpServer({ name: CLAUDE_SERVER_TOOL_MCP_SERVER_NAME, tools });
}
