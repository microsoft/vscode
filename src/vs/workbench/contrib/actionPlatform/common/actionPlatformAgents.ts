/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AgentCliId } from '../../../../platform/actionPlatformRequest/common/actionPlatformAgentProcess.js';
import { PermissionPolicy } from './actionPlatformDefaults.js';

export const PLATFORM_MCP_SERVER = 'action-platform';

export interface IMcpServer {
	readonly name: string;
	readonly command: string;
	readonly args: readonly string[];
}

export const DEFAULT_MCP_SERVER: IMcpServer = { name: PLATFORM_MCP_SERVER, command: 'action-platform', args: ['mcp', '--remote'] };

export interface IToolCall {
	readonly id: string;
	readonly name: string;
	readonly input: Readonly<Record<string, unknown>>;
}

export interface IAgentUsage {
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cacheReadTokens?: number;
	readonly cacheCreationTokens?: number;
	readonly requests?: number;
	readonly messageId?: string;
	readonly costEstimate?: number;
}

/**
 * Provider-neutral usage: inputTokens never includes cached tokens, which are reported on their own.
 */
export function normalizeUsage(raw: { input: number; output: number; cacheRead?: number; cacheCreation?: number; inputIncludesCache?: boolean; messageId?: string }): IAgentUsage {
	const cacheRead = raw.cacheRead ?? 0;
	const cacheCreation = raw.cacheCreation ?? 0;
	const input = raw.inputIncludesCache ? Math.max(0, raw.input - cacheRead - cacheCreation) : raw.input;

	return { inputTokens: input, outputTokens: raw.output, cacheReadTokens: cacheRead, cacheCreationTokens: cacheCreation, messageId: raw.messageId };
}

export type AgentEvent =
	| { readonly kind: 'session'; readonly sessionId: string; readonly model?: string }
	| { readonly kind: 'message'; readonly text: string }
	| { readonly kind: 'input'; readonly text: string }
	| { readonly kind: 'toolCall'; readonly call: IToolCall }
	| { readonly kind: 'toolResult'; readonly id: string; readonly output: string; readonly isError: boolean }
	| { readonly kind: 'fileEdit'; readonly path: string }
	| { readonly kind: 'command'; readonly command: string; readonly exitCode?: number; readonly output?: string }
	| { readonly kind: 'permission'; readonly call: IToolCall; readonly reason: string }
	| { readonly kind: 'usage'; readonly usage: IAgentUsage }
	| { readonly kind: 'result'; readonly text: string; readonly isError: boolean }
	| { readonly kind: 'error'; readonly message: string }
	| { readonly kind: 'raw'; readonly text: string };

export interface IAgentLaunchOptions {
	readonly worktree: string;
	readonly prompt: string;
	readonly model?: string;
	readonly policy: PermissionPolicy;
	readonly testCommand?: readonly string[];
	readonly resumeSessionId?: string;
	readonly allowOnce?: readonly string[];
	readonly mcpConfigPath?: string;
}

export interface IAgentLaunch {
	readonly command: AgentCliId;
	readonly args: readonly string[];
	readonly cwd: string;
	readonly env: Readonly<Record<string, string>>;
	readonly stdin?: string;
	readonly keepStdinOpen: boolean;
}

export interface IMcpConfigFile {
	readonly relativePath: string;
	readonly content: string;
}

export interface IAgentOutputParser {
	push(chunk: string): AgentEvent[];
	flush(): AgentEvent[];
}

/**
 * A local coding agent CLI: how to launch it, wire the platform MCP server and read its output.
 */
export interface IAgentProvider {
	readonly id: AgentCliId;
	readonly displayName: string;
	readonly supportsPause: boolean;
	readonly supportsStreamingInput: boolean;
	readonly supportsResume: boolean;
	readonly installHint: string;
	models(): readonly string[];
	buildLaunch(options: IAgentLaunchOptions): IAgentLaunch;
	configureMcp(server: IMcpServer): readonly IMcpConfigFile[];
	createParser(): IAgentOutputParser;
	formatInput(text: string): string | undefined;
}

export class AgentUnsupportedError extends Error {

	constructor(readonly provider: AgentCliId, readonly feature: string) {
		super(`${provider} does not support ${feature}`);
		this.name = 'AgentUnsupportedError';
	}
}

export class JsonLineParser implements IAgentOutputParser {

	private buffer = '';

	constructor(private readonly map: (value: Record<string, unknown>) => AgentEvent[]) { }

	push(chunk: string): AgentEvent[] {
		this.buffer += chunk;

		const lines = this.buffer.split('\n');

		this.buffer = lines.pop() ?? '';

		return lines.flatMap(line => this.line(line));
	}

	flush(): AgentEvent[] {
		const rest = this.buffer;

		this.buffer = '';

		return this.line(rest);
	}

	private line(line: string): AgentEvent[] {
		const text = line.trim();

		if (!text) {
			return [];
		}

		try {
			const value = JSON.parse(text);

			return value && typeof value === 'object' ? this.map(value as Record<string, unknown>) : [{ kind: 'raw', text }];
		} catch {
			return [{ kind: 'raw', text }];
		}
	}
}

export class TextLineParser implements IAgentOutputParser {

	private buffer = '';

	push(chunk: string): AgentEvent[] {
		this.buffer += chunk;

		const lines = this.buffer.split('\n');

		this.buffer = lines.pop() ?? '';

		return lines.filter(line => line.trim()).map(text => ({ kind: 'message', text }));
	}

	flush(): AgentEvent[] {
		const rest = this.buffer.trim();

		this.buffer = '';

		return rest ? [{ kind: 'message', text: rest }] : [];
	}
}

export function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function asString(value: unknown): string {
	if (typeof value === 'string') {
		return value;
	}

	if (Array.isArray(value)) {
		return value.map(part => typeof part === 'string' ? part : asString(asRecord(part).text)).join('');
	}

	return value === undefined || value === null ? '' : JSON.stringify(value);
}

export function aggregateUsage(events: readonly AgentEvent[]): IAgentUsage {
	const byMessage = new Map<string, IAgentUsage>();
	let inputTokens = 0;
	let outputTokens = 0;
	let cacheReadTokens = 0;
	let cacheCreationTokens = 0;
	let requests = 0;
	let costEstimate: number | undefined;

	for (const event of events) {
		if (event.kind !== 'usage') {
			continue;
		}

		const usage = event.usage;

		if (usage.messageId) {
			const known = byMessage.get(usage.messageId);

			byMessage.set(usage.messageId, known ? {
				inputTokens: Math.max(known.inputTokens, usage.inputTokens),
				outputTokens: Math.max(known.outputTokens, usage.outputTokens),
				cacheReadTokens: Math.max(known.cacheReadTokens ?? 0, usage.cacheReadTokens ?? 0),
				cacheCreationTokens: Math.max(known.cacheCreationTokens ?? 0, usage.cacheCreationTokens ?? 0),
			} : usage);

			continue;
		}

		inputTokens += usage.inputTokens;
		outputTokens += usage.outputTokens;
		cacheReadTokens += usage.cacheReadTokens ?? 0;
		cacheCreationTokens += usage.cacheCreationTokens ?? 0;
		requests += usage.requests ?? 0;

		if (usage.costEstimate !== undefined) {
			costEstimate = (costEstimate ?? 0) + usage.costEstimate;
		}
	}

	for (const usage of byMessage.values()) {
		inputTokens += usage.inputTokens;
		outputTokens += usage.outputTokens;
		cacheReadTokens += usage.cacheReadTokens ?? 0;
		cacheCreationTokens += usage.cacheCreationTokens ?? 0;
		requests++;
	}

	const total: IAgentUsage = { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, requests };

	return costEstimate === undefined ? total : { ...total, costEstimate };
}

export type ToolCategory = 'read' | 'edit' | 'command' | 'mcpRead' | 'mcpWrite' | 'network' | 'other';

export interface IPolicyDecision {
	readonly allowed: boolean;
	readonly category: ToolCategory;
	readonly reason?: string;
}

const READ_TOOLS = new Set(['read', 'glob', 'grep', 'ls', 'notebookread', 'todowrite', 'task', 'read_file', 'read_many_files', 'list_directory', 'glob_tool', 'search_file_content', 'view', 'exitplanmode']);
const EDIT_TOOLS = new Set(['edit', 'write', 'multiedit', 'notebookedit', 'write_file', 'replace', 'edit_file', 'create', 'str_replace', 'apply_patch']);
const COMMAND_TOOLS = new Set(['bash', 'shell', 'run_shell_command', 'command_execution', 'exec', 'local_shell']);
const NETWORK_TOOLS = new Set(['webfetch', 'websearch', 'web_fetch', 'google_web_search', 'fetch']);
const MCP_WRITE = /(^|_)(create|add|edit|remove|delete|set|push|merge|open|deploy|release|rollback|commit|start|sync|apply|install|invite|grant|revoke|retry|run|cancel|record|decide|configure|move|import|publish|fix|update|init|issue|checkout|protect|change|adopt|scan|link|leave|offboard|assign|send|write|migrate)(_|$)/;
const SAFE_COMMANDS = /^(ls|pwd|cat|head|tail|wc|grep|rg|find|echo|which|sed -n|awk|sort|uniq|diff|tree|file|stat|true|test)\b/;
const GIT_LOCAL = /^git\s+(add|commit|status|diff|log|show|rev-parse|branch\s+--show-current|ls-files|restore|stash\s+list|blame)\b/;
const TEST_COMMANDS = /^((npm|pnpm|yarn|bun)\s+(run\s+)?(test|lint|typecheck|check)\b|npx\s+(vitest|jest|mocha|tsc|eslint)\b|pytest\b|python3?\s+-m\s+(pytest|unittest)\b|go\s+(test|vet|build)\b|cargo\s+(test|check|build|clippy)\b|make\s+(test|check|lint)\b|\.?\/?scripts\/test|uv\s+run\s+pytest\b|poetry\s+run\s+pytest\b|dotnet\s+test\b|mvn\s+(-q\s+)?test\b|gradle\s+test\b|\.\/gradlew\s+test\b|ruff\b|mypy\b)/;
const OUT_COMMANDS: [RegExp, string][] = [
	[/\bgit\s+push\b/, 'git push'],
	[/\bgit\s+(merge|rebase|reset\s+--hard|checkout\s+(main|master|develop)\b|switch\s+(main|master|develop)\b)/, 'changes branches outside the task'],
	[/\bgit\s+(worktree|remote|config)\b/, 'changes the repository setup'],
	[/\b(curl|wget|ssh|scp|nc|telnet)\b/, 'network access'],
	[/\b(npm|pnpm|yarn|bun)\s+(install|add|i|update|upgrade)\b|\bpip3?\s+install\b|\bpoetry\s+add\b|\buv\s+(add|pip\s+install)\b|\bbrew\s+install\b|\bcargo\s+(add|install)\b|\bgo\s+(get|install)\b/, 'package install'],
	[/\bsudo\b/, 'sudo'],
	[/\bgh\s+|\bglab\s+/, 'code host CLI'],
	[/\baction-platform\s+/, 'platform CLI'],
];

function normalizeName(name: string): string {
	return name.trim().toLowerCase();
}

function pathOf(input: Readonly<Record<string, unknown>>): string | undefined {
	for (const key of ['file_path', 'path', 'notebook_path', 'absolute_path', 'filePath']) {
		if (typeof input[key] === 'string') {
			return input[key] as string;
		}
	}

	return undefined;
}

function isInside(worktree: string, path: string): boolean {
	const root = worktree.replace(/[\\/]+$/, '');
	const absolute = /^([A-Za-z]:)?[\\/]/.test(path) ? path : `${root}/${path}`;
	const parts: string[] = [];

	for (const part of absolute.split(/[\\/]+/)) {
		if (part === '..') {
			parts.pop();
		} else if (part && part !== '.') {
			parts.push(part);
		}
	}

	const normalized = `/${parts.join('/')}`;
	const normalizedRoot = `/${root.split(/[\\/]+/).filter(Boolean).join('/')}`;

	return normalized === normalizedRoot || normalized.startsWith(`${normalizedRoot}/`);
}

export function commandOf(input: Readonly<Record<string, unknown>>): string {
	const value = input.command ?? input.cmd;

	return Array.isArray(value) ? value.map(String).join(' ') : typeof value === 'string' ? value : '';
}

function evaluateCommand(command: string, worktree: string, policy: PermissionPolicy, testCommand: readonly string[] | undefined): IPolicyDecision {
	const segments = command.split(/&&|\|\||;|\|/).map(part => part.trim().replace(/^(bash|sh|zsh)\s+-c\s+["']?/, '')).filter(Boolean);

	for (const [pattern, reason] of OUT_COMMANDS) {
		if (pattern.test(command)) {
			return { allowed: false, category: 'command', reason };
		}
	}

	for (const segment of segments) {
		const cd = /^cd\s+(?<dir>\S+)/.exec(segment)?.groups?.dir;

		if (cd) {
			if (!isInside(worktree, cd.replace(/^["']|["']$/g, ''))) {
				return { allowed: false, category: 'command', reason: 'leaves the worktree' };
			}

			continue;
		}

		const isTest = TEST_COMMANDS.test(segment) || (!!testCommand?.length && segment.startsWith(testCommand.join(' ')));

		if (isTest || GIT_LOCAL.test(segment)) {
			continue;
		}

		if (policy === 'recommended' && SAFE_COMMANDS.test(segment)) {
			continue;
		}

		return { allowed: false, category: 'command', reason: `runs "${segment.slice(0, 80)}"` };
	}

	return { allowed: true, category: 'command' };
}

export function evaluatePolicy(call: IToolCall, worktree: string, policy: PermissionPolicy, testCommand?: readonly string[]): IPolicyDecision {
	if (policy === 'allowAll') {
		return { allowed: true, category: 'other' };
	}

	const name = normalizeName(call.name);

	if (name.startsWith('mcp__') || name.includes('/') || name.startsWith('mcp_')) {
		const tool = name.split(/__|\//).pop() ?? name;

		return MCP_WRITE.test(tool) ? { allowed: false, category: 'mcpWrite', reason: `platform write tool ${tool}` } : { allowed: true, category: 'mcpRead' };
	}

	if (NETWORK_TOOLS.has(name)) {
		return { allowed: false, category: 'network', reason: 'network access' };
	}

	if (READ_TOOLS.has(name)) {
		const path = pathOf(call.input);

		return !path || isInside(worktree, path) || policy === 'recommended' ? { allowed: true, category: 'read' } : { allowed: false, category: 'read', reason: `reads ${path} outside the worktree` };
	}

	if (EDIT_TOOLS.has(name)) {
		const path = pathOf(call.input);

		return path && !isInside(worktree, path) ? { allowed: false, category: 'edit', reason: `writes ${path} outside the worktree` } : { allowed: true, category: 'edit' };
	}

	if (COMMAND_TOOLS.has(name)) {
		return evaluateCommand(commandOf(call.input), worktree, policy, testCommand);
	}

	return { allowed: false, category: 'other', reason: `unknown tool ${call.name}` };
}

export function claudeAllowedTools(policy: PermissionPolicy, testCommand: readonly string[] | undefined): string[] {
	const tools = ['Read', 'Glob', 'Grep', 'LS', 'TodoWrite', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Bash(git add:*)', 'Bash(git commit:*)', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(git ls-remote:*)', 'Bash(git rev-parse:*)', 'Bash(git remote:*)'];

	if (testCommand?.length) {
		tools.push(`Bash(${testCommand.join(' ')}:*)`);
	}

	if (policy === 'recommended') {
		tools.push('Bash(ls:*)', 'Bash(cat:*)', 'Bash(head:*)', 'Bash(tail:*)', 'Bash(wc:*)', 'Bash(rg:*)', 'Bash(grep:*)', 'Bash(find:*)', 'Bash(npm test:*)', 'Bash(npm run test:*)', 'Bash(pnpm test:*)', 'Bash(pnpm run test:*)', 'Bash(yarn test:*)', 'Bash(pytest:*)', 'Bash(go test:*)', 'Bash(cargo test:*)', 'Bash(make test:*)');
	}

	return tools;
}

export const CLAUDE_DISALLOWED_TOOLS = ['Bash(git push:*)', 'Bash(git merge:*)', 'Bash(git rebase:*)', 'Bash(git worktree:*)', 'Bash(curl:*)', 'Bash(wget:*)', 'Bash(sudo:*)', 'Bash(gh:*)', 'WebFetch', 'WebSearch'];
