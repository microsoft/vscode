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

function mapGeminiEvent(value: Record<string, unknown>): AgentEvent[] {
	switch (value.type) {
		case 'init':
			return typeof value.session_id === 'string' ? [{ kind: 'session', sessionId: value.session_id, model: typeof value.model === 'string' ? value.model : undefined }] : [];
		case 'message':
			return value.role === 'assistant' && asString(value.content).trim() ? [{ kind: 'message', text: asString(value.content) }] : [];
		case 'tool_use': {
			const call = { id: asString(value.tool_id), name: asString(value.tool_name), input: asRecord(value.parameters) };
			const events: AgentEvent[] = [{ kind: 'toolCall', call }];

			if ((call.name === 'write_file' || call.name === 'replace') && typeof call.input.file_path === 'string') {
				events.push({ kind: 'fileEdit', path: call.input.file_path });
			}

			return events;
		}
		case 'tool_result':
			return [{ kind: 'toolResult', id: asString(value.tool_id), output: asString(value.output).slice(0, 4000), isError: value.status === 'error' }];
		case 'error':
			return [{ kind: 'error', message: asString(value.message) }];
		case 'result': {
			const stats = asRecord(value.stats);

			return [
				{ kind: 'usage', usage: { ...normalizeUsage({ input: Number(stats.input_tokens ?? 0), output: Number(stats.output_tokens ?? 0), cacheRead: Number(stats.cached ?? 0), inputIncludesCache: true }), requests: 1 } },
				{ kind: 'result', text: '', isError: value.status !== 'success' },
			];
		}
		default:
			return [];
	}
}

export class GeminiAgent implements IAgentProvider {

	readonly id = 'gemini';
	readonly displayName = 'Gemini CLI';
	readonly supportsPause = true;
	readonly supportsStreamingInput = false;
	readonly supportsResume = false;
	readonly installHint = 'https://github.com/google-gemini/gemini-cli';

	models(): readonly string[] {
		return [];
	}

	buildLaunch(options: IAgentLaunchOptions): IAgentLaunch {
		const args = ['--output-format', 'stream-json', ...(options.policy === 'allowAll' ? ['--yolo'] : ['--approval-mode', 'auto_edit'])];

		if (options.model) {
			args.push('--model', options.model);
		}

		args.push('--prompt', options.prompt);

		return { command: 'gemini', args, cwd: options.worktree, env: {}, keepStdinOpen: false };
	}

	configureMcp(server: IMcpServer): readonly IMcpConfigFile[] {
		return [{ relativePath: '.gemini/settings.json', content: JSON.stringify({ mcpServers: { [server.name]: { command: server.command, args: server.args } } }, undefined, 2) }];
	}

	createParser(): IAgentOutputParser {
		return new JsonLineParser(mapGeminiEvent);
	}

	formatInput(): undefined {
		return undefined;
	}
}
