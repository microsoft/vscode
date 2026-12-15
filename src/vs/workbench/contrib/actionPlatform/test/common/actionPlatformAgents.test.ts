/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { aggregateUsage, AgentEvent, DEFAULT_MCP_SERVER, evaluatePolicy, IAgentProvider } from '../../common/actionPlatformAgents.js';
import { agentProvider } from '../../common/agents/agentProviders.js';

const WT = '/repo/api/.worktrees/12-health';

function parse(provider: IAgentProvider, lines: readonly unknown[]): AgentEvent[] {
	const parser = provider.createParser();
	const text = lines.map(line => typeof line === 'string' ? line : JSON.stringify(line)).join('\n');

	return [...parser.push(text.slice(0, 40)), ...parser.push(text.slice(40)), ...parser.flush()];
}

suite('ActionPlatform agents', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('policy evaluation table', () => {
		const call = (name: string, input: Record<string, unknown>) => ({ id: '1', name, input });
		const table = [
			call('Edit', { file_path: `${WT}/src/app.ts` }),
			call('Write', { file_path: '/repo/api/src/app.ts' }),
			call('Edit', { file_path: `${WT}/../../secrets.txt` }),
			call('Bash', { command: 'git push origin HEAD' }),
			call('Bash', { command: 'git add -A && git commit -m "feat: x"' }),
			call('Bash', { command: 'pnpm test -- --run' }),
			call('Bash', { command: 'npm install left-pad' }),
			call('Bash', { command: 'curl https://example.com' }),
			call('Bash', { command: 'cd /tmp && ls' }),
			call('Bash', { command: 'ls src' }),
			call('mcp__action-platform__context_list', {}),
			call('mcp__action-platform__pull_requests_merge', {}),
			call('WebFetch', { url: 'https://x' }),
			call('Read', { file_path: '/etc/hosts' }),
		];

		assert.deepStrictEqual(table.map(entry => {
			const decision = evaluatePolicy(entry, WT, 'recommended');

			return `${decision.allowed ? 'allow' : 'ask'} ${decision.category}${decision.reason ? ` (${decision.reason})` : ''}`;
		}), [
			'allow edit',
			'ask edit (writes /repo/api/src/app.ts outside the worktree)',
			`ask edit (writes ${WT}/../../secrets.txt outside the worktree)`,
			'ask command (git push)',
			'allow command',
			'allow command',
			'ask command (package install)',
			'ask command (network access)',
			'ask command (leaves the worktree)',
			'allow command',
			'allow mcpRead',
			'ask mcpWrite (platform write tool pull_requests_merge)',
			'ask network (network access)',
			'allow read',
		]);
		assert.deepStrictEqual([evaluatePolicy(table[9], WT, 'strict').allowed, evaluatePolicy(table[13], WT, 'strict').allowed], [false, false]);
	});

	test('claude stream-json parser', () => {
		const events = parse(agentProvider('claude'), [
			{ type: 'system', subtype: 'init', session_id: 's-1', model: 'claude-sonnet' },
			{ type: 'assistant', message: { content: [{ type: 'text', text: 'Looking' }, { type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: 'a.ts' } }], usage: { input_tokens: 10, output_tokens: 5 } } },
			{ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
			'not json',
			{ type: 'result', subtype: 'success', is_error: false, result: 'Done', total_cost_usd: 0.5, permission_denials: [{ tool_name: 'Bash', tool_use_id: 't2', tool_input: { command: 'git push' } }] },
		]);

		assert.deepStrictEqual(events.map(event => event.kind), ['session', 'message', 'toolCall', 'fileEdit', 'usage', 'toolResult', 'raw', 'permission', 'usage', 'result']);
		assert.deepStrictEqual(aggregateUsage(events), { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0, requests: 0, costEstimate: 0.5 });
	});

	test('codex, gemini and copilot parsers', () => {
		const codex = parse(agentProvider('codex'), [
			{ type: 'thread.started', thread_id: 'th' },
			{ type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'pnpm test' } },
			{ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'pnpm test', exit_code: 0, aggregated_output: 'ok' } },
			{ type: 'item.completed', item: { id: 'i2', type: 'file_change', changes: [{ path: 'a.ts', kind: 'update' }] } },
			{ type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: 'Done' } },
			{ type: 'turn.completed', usage: { input_tokens: 7, output_tokens: 3 } },
		]);
		const gemini = parse(agentProvider('gemini'), [
			{ type: 'init', session_id: 'g', model: 'gemini-2.5-pro' },
			{ type: 'message', role: 'assistant', content: 'Hi' },
			{ type: 'tool_use', tool_name: 'write_file', tool_id: 'w', parameters: { file_path: 'b.ts' } },
			{ type: 'tool_result', tool_id: 'w', status: 'success', output: '' },
			{ type: 'result', status: 'success', stats: { input_tokens: 2, output_tokens: 1 } },
		]);
		const copilot = parse(agentProvider('copilot'), ['Working on it', '', 'Done']);

		assert.deepStrictEqual({
			codex: codex.map(event => event.kind),
			gemini: gemini.map(event => event.kind),
			copilot: copilot.map(event => event.kind),
			usage: [aggregateUsage(codex), aggregateUsage(gemini)],
		}, {
			codex: ['session', 'toolCall', 'command', 'fileEdit', 'message', 'usage', 'result'],
			gemini: ['session', 'message', 'toolCall', 'fileEdit', 'toolResult', 'usage', 'result'],
			copilot: ['message', 'message'],
			usage: [{ inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, cacheCreationTokens: 0, requests: 1 }, { inputTokens: 2, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0, requests: 1 }],
		});
	});

	test('usage never counts cache as input and never counts a message twice, for any provider', () => {
		const claude = parse(agentProvider('claude'), [
			{ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'a' }], usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 } } },
			{ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't', name: 'Read', input: {} }], usage: { input_tokens: 5, output_tokens: 9, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 } } },
			{ type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'b' }], usage: { input_tokens: 3, output_tokens: 4, cache_read_input_tokens: 1500, cache_creation_input_tokens: 0 } } },
		]);
		const codex = parse(agentProvider('codex'), [{ type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 900, output_tokens: 50 } }]);
		const gemini = parse(agentProvider('gemini'), [{ type: 'result', status: 'success', stats: { input_tokens: 400, cached: 300, output_tokens: 20 } }]);

		assert.deepStrictEqual([aggregateUsage(claude), aggregateUsage(codex), aggregateUsage(gemini)], [
			{ inputTokens: 8, outputTokens: 13, cacheReadTokens: 2500, cacheCreationTokens: 200, requests: 2 },
			{ inputTokens: 100, outputTokens: 50, cacheReadTokens: 900, cacheCreationTokens: 0, requests: 1 },
			{ inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheCreationTokens: 0, requests: 1 },
		]);
	});

	test('launch building and MCP configuration per provider', () => {
		const options = { worktree: WT, prompt: 'Brief', model: 'm', policy: 'recommended' as const, testCommand: ['pnpm', 'test'] };
		const summary = (['claude', 'codex', 'gemini', 'copilot'] as const).map(id => {
			const provider = agentProvider(id);
			const launch = provider.buildLaunch(options);

			return { id, command: launch.command, cwd: launch.cwd, args: launch.args.filter(arg => !arg.includes(',') && arg !== 'Brief'), mcp: provider.configureMcp(DEFAULT_MCP_SERVER).map(file => file.relativePath), stdin: !!launch.stdin };
		});

		assert.deepStrictEqual(summary, [
			{ id: 'claude', command: 'claude', cwd: WT, args: ['-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose', '--permission-mode', 'default', '--mcp-config', '.action-studio/claude-mcp.json', '--allowedTools', '--settings', '--disallowedTools', '--add-dir', '/repo', '--model', 'm'], mcp: ['.action-studio/claude-mcp.json'], stdin: true },
			{ id: 'codex', command: 'codex', cwd: WT, args: ['exec', '--json', '--skip-git-repo-check', '--sandbox', 'workspace-write', '-c', 'mcp_servers.action-platform.command="action-platform"', '-c', '--cd', WT, '--model', 'm', '-'], mcp: [], stdin: true },
			{ id: 'gemini', command: 'gemini', cwd: WT, args: ['--output-format', 'stream-json', '--approval-mode', 'auto_edit', '--model', 'm', '--prompt'], mcp: ['.gemini/settings.json'], stdin: false },
			{ id: 'copilot', command: 'copilot', cwd: WT, args: ['--prompt', '--allow-tool', 'write', '--allow-tool', 'shell(git add)', '--allow-tool', 'shell(git commit)', '--deny-tool', 'shell(git push)', '--additional-mcp-config', '@.action-studio/copilot-mcp.json', '--allow-tool', 'shell(pnpm test)', '--model', 'm'], mcp: ['.action-studio/copilot-mcp.json'], stdin: false },
		]);
		assert.ok(!JSON.stringify(agentProvider('claude').configureMcp(DEFAULT_MCP_SERVER)).match(/token|secret/i));
	});

	test('allow all never asks and lets Claude bypass its own prompts', () => {
		const call = (name: string, input: Record<string, unknown>) => ({ id: '1', name, input });
		const decisions = [call('Bash', { command: 'git push origin HEAD' }), call('WebFetch', { url: 'https://x' }), call('Skill', {}), call('Edit', { file_path: '/etc/hosts' })].map(entry => evaluatePolicy(entry, WT, 'allowAll').allowed);
		const args = agentProvider('claude').buildLaunch({ worktree: WT, prompt: 'Brief', model: 'm', policy: 'allowAll' as const }).args;

		assert.deepStrictEqual([decisions, args[args.indexOf('--permission-mode') + 1], args.includes('--disallowedTools')], [[true, true, true, true], 'bypassPermissions', false]);
	});

	test('launch argv per provider and policy', () => {
		const argv = (id: 'codex' | 'gemini' | 'copilot', policy: 'allowAll' | 'recommended' | 'strict') => agentProvider(id).buildLaunch({ worktree: WT, prompt: 'Brief', policy, testCommand: ['pnpm', 'test'] }).args.filter(arg => !arg.includes(',') && arg !== 'Brief');
		const result = (['codex', 'gemini', 'copilot'] as const).map(id => ({ id, allowAll: argv(id, 'allowAll'), recommended: argv(id, 'recommended'), strict: argv(id, 'strict') }));

		assert.deepStrictEqual(result, [
			{
				id: 'codex',
				allowAll: ['exec', '--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', '-c', 'mcp_servers.action-platform.command="action-platform"', '-c', '--cd', WT, '-'],
				recommended: ['exec', '--json', '--skip-git-repo-check', '--sandbox', 'workspace-write', '-c', 'mcp_servers.action-platform.command="action-platform"', '-c', '--cd', WT, '-'],
				strict: ['exec', '--json', '--skip-git-repo-check', '--sandbox', 'workspace-write', '-c', 'mcp_servers.action-platform.command="action-platform"', '-c', '--cd', WT, '-'],
			},
			{
				id: 'gemini',
				allowAll: ['--output-format', 'stream-json', '--yolo', '--prompt'],
				recommended: ['--output-format', 'stream-json', '--approval-mode', 'auto_edit', '--prompt'],
				strict: ['--output-format', 'stream-json', '--approval-mode', 'auto_edit', '--prompt'],
			},
			{
				id: 'copilot',
				allowAll: ['--prompt', '--allow-all-tools', '--additional-mcp-config', '@.action-studio/copilot-mcp.json'],
				recommended: ['--prompt', '--allow-tool', 'write', '--allow-tool', 'shell(git add)', '--allow-tool', 'shell(git commit)', '--deny-tool', 'shell(git push)', '--additional-mcp-config', '@.action-studio/copilot-mcp.json', '--allow-tool', 'shell(pnpm test)'],
				strict: ['--prompt', '--allow-tool', 'write', '--allow-tool', 'shell(git add)', '--allow-tool', 'shell(git commit)', '--deny-tool', 'shell(git push)', '--additional-mcp-config', '@.action-studio/copilot-mcp.json', '--allow-tool', 'shell(pnpm test)'],
			},
		]);
	});
});
