/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import {
	AgentEvent,
	asRecord,
	asString,
	normalizeUsage,
	CLAUDE_DISALLOWED_TOOLS,
	claudeAllowedTools,
	IAgentLaunch,
	IAgentLaunchOptions,
	IAgentOutputParser,
	IAgentProvider,
	IMcpConfigFile,
	IMcpServer,
	JsonLineParser,
	PLATFORM_MCP_SERVER,
} from '../actionPlatformAgents.js';

export const CLAUDE_MCP_CONFIG = '.action-studio/claude-mcp.json';

export const PLATFORM_MCP_READ_TOOLS = ['context_get', 'context_list', 'context_search', 'gitflow_rules', 'branches_rules', 'branches_audit', 'capabilities', 'pipelines_get', 'pipelines_runs', 'pipelines_logs', 'apps_get', 'apps_context', 'scopes_list', 'organizations_whoami', 'whoami', 'current_context', 'list_apps', 'apps_list', 'list_projects', 'projects_list', 'app_info', 'app_branches', 'app_commits', 'app_tags', 'app_releases', 'get_app_ci', 'get_ci_checks', 'get_ci_run', 'get_ci_run_log', 'pipelines_list', 'pipelines_checks', 'pull_requests_status', 'gitflow_audit', 'hub_search'];

function mapClaudeEvent(value: Record<string, unknown>): AgentEvent[] {
	const events: AgentEvent[] = [];
	const message = asRecord(value.message);
	const content = Array.isArray(message.content) ? message.content.map(asRecord) : [];

	switch (value.type) {
		case 'system':
			if (value.subtype === 'init' && typeof value.session_id === 'string') {
				events.push({ kind: 'session', sessionId: value.session_id, model: typeof value.model === 'string' ? value.model : undefined });
			}

			break;
		case 'assistant': {
			for (const part of content) {
				if (part.type === 'text' && asString(part.text).trim()) {
					events.push({ kind: 'message', text: asString(part.text) });
				} else if (part.type === 'tool_use') {
					const call = { id: asString(part.id), name: asString(part.name), input: asRecord(part.input) };

					events.push({ kind: 'toolCall', call });

					if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(call.name) && typeof call.input.file_path === 'string') {
						events.push({ kind: 'fileEdit', path: call.input.file_path });
					}

					if (call.name === 'Bash' && typeof call.input.command === 'string') {
						events.push({ kind: 'command', command: call.input.command });
					}
				}
			}

			const usage = asRecord(message.usage);

			if (typeof usage.input_tokens === 'number' || typeof usage.output_tokens === 'number') {
				events.push({ kind: 'usage', usage: normalizeUsage({ input: Number(usage.input_tokens ?? 0), output: Number(usage.output_tokens ?? 0), cacheRead: Number(usage.cache_read_input_tokens ?? 0), cacheCreation: Number(usage.cache_creation_input_tokens ?? 0), messageId: typeof message.id === 'string' ? message.id : undefined }) });
			}

			break;
		}
		case 'user':
			for (const part of content) {
				if (part.type === 'tool_result') {
					events.push({ kind: 'toolResult', id: asString(part.tool_use_id), output: asString(part.content).slice(0, 4000), isError: part.is_error === true });
				}
			}

			break;
		case 'result': {
			for (const denial of Array.isArray(value.permission_denials) ? value.permission_denials.map(asRecord) : []) {
				events.push({ kind: 'permission', call: { id: asString(denial.tool_use_id), name: asString(denial.tool_name), input: asRecord(denial.tool_input) }, reason: 'denied by the agent permissions' });
			}

			if (typeof value.total_cost_usd === 'number') {
				events.push({ kind: 'usage', usage: { inputTokens: 0, outputTokens: 0, costEstimate: value.total_cost_usd } });
			}

			events.push({ kind: 'result', text: asString(value.result), isError: value.is_error === true || value.subtype !== 'success' });
			break;
		}
		default:
			break;
	}

	return events;
}

export class ClaudeCodeAgent implements IAgentProvider {

	readonly id = 'claude';
	readonly displayName = 'Claude Code';
	readonly supportsPause = true;
	readonly supportsStreamingInput = true;
	readonly supportsResume = true;
	readonly installHint = 'https://docs.anthropic.com/en/docs/claude-code/setup';

	models(): readonly string[] {
		return ['sonnet', 'opus', 'haiku'];
	}

	buildLaunch(options: IAgentLaunchOptions): IAgentLaunch {
		const allowed = [
			...claudeAllowedTools(options.policy, options.testCommand),
			...PLATFORM_MCP_READ_TOOLS.map(tool => `mcp__${PLATFORM_MCP_SERVER}__${tool}`),
			...(options.allowOnce ?? []),
		];
		const args = [
			'-p',
			'--output-format', 'stream-json',
			'--input-format', 'stream-json',
			'--verbose',
			'--permission-mode', options.policy === 'allowAll' ? 'bypassPermissions' : 'default',
			'--mcp-config', options.mcpConfigPath ?? CLAUDE_MCP_CONFIG,
			'--allowedTools', allowed.join(','),
			'--settings', JSON.stringify({ includeCoAuthoredBy: false, attribution: { commit: '', pr: '' } }),
		];

		if (options.policy !== 'allowAll') {
			args.push('--disallowedTools', CLAUDE_DISALLOWED_TOOLS.filter(tool => !options.allowOnce?.includes(tool)).join(','));
		}


		const workspaceRoot = /^(?<root>.+)\/[^/]+\/\.worktrees\/[^/]+$/.exec(options.worktree)?.groups?.root;

		if (workspaceRoot) {
			args.push('--add-dir', workspaceRoot);
		}

		if (options.model) {
			args.push('--model', options.model);
		}

		if (options.resumeSessionId) {
			args.push('--resume', options.resumeSessionId);
		}

		return { command: 'claude', args, cwd: options.worktree, env: {}, stdin: this.formatInput(options.prompt), keepStdinOpen: true };
	}

	configureMcp(server: IMcpServer): readonly IMcpConfigFile[] {
		return [{ relativePath: CLAUDE_MCP_CONFIG, content: JSON.stringify({ mcpServers: { [server.name]: { command: server.command, args: server.args } } }, undefined, 2) }];
	}

	createParser(): IAgentOutputParser {
		return new JsonLineParser(mapClaudeEvent);
	}

	formatInput(text: string): string {
		return `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })}\n`;
	}
}
