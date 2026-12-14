/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import {
	IAgentLaunch,
	IAgentLaunchOptions,
	IAgentOutputParser,
	IAgentProvider,
	IMcpConfigFile,
	IMcpServer,
	TextLineParser,
} from '../actionPlatformAgents.js';

export const COPILOT_MCP_CONFIG = '.action-studio/copilot-mcp.json';

export class CopilotAgent implements IAgentProvider {

	readonly id = 'copilot';
	readonly displayName = 'GitHub Copilot CLI';
	readonly supportsPause = true;
	readonly supportsStreamingInput = false;
	readonly supportsResume = false;
	readonly installHint = 'https://docs.github.com/copilot/how-tos/set-up/install-copilot-cli';

	models(): readonly string[] {
		return [];
	}

	buildLaunch(options: IAgentLaunchOptions): IAgentLaunch {
		const allowAll = options.policy === 'allowAll';
		const args = [
			'--prompt', options.prompt,
			...(allowAll ? ['--allow-all-tools'] : [
				'--allow-tool', 'write',
				'--allow-tool', 'shell(git add)',
				'--allow-tool', 'shell(git commit)',
				'--deny-tool', 'shell(git push)',
			]),
			'--additional-mcp-config', `@${options.mcpConfigPath ?? COPILOT_MCP_CONFIG}`,
		];

		if (!allowAll && options.testCommand?.length) {
			args.push('--allow-tool', `shell(${options.testCommand.slice(0, 2).join(' ')})`);
		}

		if (options.model) {
			args.push('--model', options.model);
		}

		return { command: 'copilot', args, cwd: options.worktree, env: {}, keepStdinOpen: false };
	}

	configureMcp(server: IMcpServer): readonly IMcpConfigFile[] {
		return [{ relativePath: COPILOT_MCP_CONFIG, content: JSON.stringify({ mcpServers: { [server.name]: { type: 'local', command: server.command, args: server.args, tools: ['*'] } } }, undefined, 2) }];
	}

	createParser(): IAgentOutputParser {
		return new TextLineParser();
	}

	formatInput(): undefined {
		return undefined;
	}
}
