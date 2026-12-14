/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import {
	AgentEvent,
	asRecord,
	asString,
	normalizeUsage,
	IAgentLaunch,
	IAgentLaunchOptions,
	IAgentOutputParser,
	IAgentProvider,
	IMcpConfigFile,
	IMcpServer,
	JsonLineParser,
} from '../actionPlatformAgents.js';

function mapCodexEvent(value: Record<string, unknown>): AgentEvent[] {
	const item = asRecord(value.item);

	switch (value.type) {
		case 'thread.started':
			return typeof value.thread_id === 'string' ? [{ kind: 'session', sessionId: value.thread_id }] : [];
		case 'item.started':
			if (item.type === 'mcp_tool_call') {
				return [{ kind: 'toolCall', call: { id: asString(item.id), name: `mcp__${asString(item.server)}__${asString(item.tool)}`, input: asRecord(item.arguments) } }];
			}

			if (item.type === 'command_execution') {
				return [{ kind: 'toolCall', call: { id: asString(item.id), name: 'shell', input: { command: asString(item.command) } } }];
			}

			return [];
		case 'item.completed':
			switch (item.type) {
				case 'agent_message':
					return [{ kind: 'message', text: asString(item.text) }];
				case 'command_execution':
					return [{ kind: 'command', command: asString(item.command), exitCode: typeof item.exit_code === 'number' ? item.exit_code : undefined, output: asString(item.aggregated_output).slice(0, 4000) }];
				case 'file_change':
					return (Array.isArray(item.changes) ? item.changes.map(asRecord) : []).map(change => ({ kind: 'fileEdit', path: asString(change.path) }));
				case 'mcp_tool_call':
					return [{ kind: 'toolResult', id: asString(item.id), output: asString(item.result).slice(0, 4000), isError: item.status === 'failed' }];
				case 'error':
					return [{ kind: 'error', message: asString(item.message) }];
				default:
					return [];
			}
		case 'turn.completed': {
			const usage = asRecord(value.usage);

			return [{ kind: 'usage', usage: { ...normalizeUsage({ input: Number(usage.input_tokens ?? 0), output: Number(usage.output_tokens ?? 0), cacheRead: Number(usage.cached_input_tokens ?? 0), inputIncludesCache: true }), requests: 1 } }, { kind: 'result', text: '', isError: false }];
		}
		case 'turn.failed':
			return [{ kind: 'result', text: asString(asRecord(value.error).message), isError: true }];
		case 'error':
			return [{ kind: 'error', message: asString(value.message) }];
		default:
			return [];
	}
}

export class CodexAgent implements IAgentProvider {

	readonly id = 'codex';
	readonly displayName = 'Codex';
	readonly supportsPause = true;
	readonly supportsStreamingInput = false;
	readonly supportsResume = true;
	readonly installHint = 'https://github.com/openai/codex';

	models(): readonly string[] {
		return [];
	}

	buildLaunch(options: IAgentLaunchOptions): IAgentLaunch {
		const args = ['exec'];

		if (options.resumeSessionId) {
			args.push('resume', options.resumeSessionId);
		}

		args.push(
			'--json',
			'--skip-git-repo-check',
			...(options.policy === 'allowAll' ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--sandbox', 'workspace-write']),
			'-c', 'mcp_servers.action-platform.command="action-platform"',
			'-c', 'mcp_servers.action-platform.args=["mcp","--remote"]',
		);

		if (!options.resumeSessionId) {
			args.push('--cd', options.worktree);
		}

		if (options.model) {
			args.push('--model', options.model);
		}

		args.push('-');

		return { command: 'codex', args, cwd: options.worktree, env: {}, stdin: options.prompt, keepStdinOpen: false };
	}

	configureMcp(_server: IMcpServer): readonly IMcpConfigFile[] {
		return [];
	}

	createParser(): IAgentOutputParser {
		return new JsonLineParser(mapCodexEvent);
	}

	formatInput(): undefined {
		return undefined;
	}
}
