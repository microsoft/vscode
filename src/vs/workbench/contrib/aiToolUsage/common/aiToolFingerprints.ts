/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CLAUDE_AGENT_PROVIDER_ID, CODEX_AGENT_PROVIDER_ID, COPILOT_CLI_AGENT_PROVIDER_ID } from '../../../../platform/agentHost/common/agent.js';
import { GeneralShellType } from '../../../../platform/terminal/common/terminal.js';
import { AiTool, AiToolSignal } from './aiToolUsage.js';

// Fingerprints that AI coding tools leave behind. They are matched locally:
// branch names, paths, commit messages and environment values never leave the machine.

const terminalShellTypes: ReadonlyMap<string, AiTool> = new Map([
	[GeneralShellType.Claude, AiTool.ClaudeCode],
	[GeneralShellType.Codex, AiTool.Codex],
	[GeneralShellType.Copilot, AiTool.Copilot],
	[GeneralShellType.Gemini, AiTool.Gemini],
]);

/**
 * The tool whose CLI an integrated terminal runs, based on its detected shell type.
 */
export function getTerminalShellTypeTool(shellType: string | undefined): AiTool | undefined {
	return shellType ? terminalShellTypes.get(shellType) : undefined;
}

const agentHostProviders: ReadonlyMap<string, AiTool> = new Map([
	[CLAUDE_AGENT_PROVIDER_ID, AiTool.ClaudeCode],
	[CODEX_AGENT_PROVIDER_ID, AiTool.Codex],
	[COPILOT_CLI_AGENT_PROVIDER_ID, AiTool.Copilot],
]);

export function getAgentHostProviderTool(provider: string): AiTool | undefined {
	return agentHostProviders.get(provider);
}

export const aiToolExtensions: readonly { readonly id: string; readonly tool: AiTool }[] = [
	{ id: 'anthropic.claude-code', tool: AiTool.ClaudeCode },
	{ id: 'openai.chatgpt', tool: AiTool.Codex },
	{ id: 'google.gemini-cli-vscode-ide-companion', tool: AiTool.Gemini },
	{ id: 'google.geminicodeassist', tool: AiTool.Gemini },
];

/**
 * Environment variables that tools set for the processes they spawn. When the
 * environment that opened a window has one, the tool ran `code`.
 */
export const aiToolLaunchEnvironmentVariables: readonly { readonly name: string; readonly tool: AiTool }[] = [
	{ name: 'CLAUDECODE', tool: AiTool.ClaudeCode },
	{ name: 'CLAUDE_CODE_CHILD_SESSION', tool: AiTool.ClaudeCode },
	{ name: 'CODEX_THREAD_ID', tool: AiTool.Codex },
	{ name: 'CODEX_SESSION_ID', tool: AiTool.Codex },
	{ name: 'CODEX_SANDBOX', tool: AiTool.Codex },
	{ name: 'GEMINI_CLI', tool: AiTool.Gemini },
	{ name: 'COPILOT_CLI', tool: AiTool.Copilot },
];

export function getLaunchEnvironmentTools(env: { readonly [name: string]: string | undefined }): AiTool[] {
	const tools = new Set<AiTool>();
	for (const { name, tool } of aiToolLaunchEnvironmentVariables) {
		if (env[name]) {
			tools.add(tool);
		}
	}
	return [...tools];
}

/**
 * Configuration files, relative to a workspace folder. Personal files are meant
 * to stay out of version control, so they point at the user rather than their team.
 */
export const aiToolWorkspaceFiles: readonly { readonly path: string; readonly tool: AiTool; readonly signal: AiToolSignal.PersonalConfig | AiToolSignal.ProjectConfig }[] = [
	{ path: 'CLAUDE.local.md', tool: AiTool.ClaudeCode, signal: AiToolSignal.PersonalConfig },
	{ path: '.claude/settings.local.json', tool: AiTool.ClaudeCode, signal: AiToolSignal.PersonalConfig },
	{ path: 'CLAUDE.md', tool: AiTool.ClaudeCode, signal: AiToolSignal.ProjectConfig },
	{ path: '.claude/CLAUDE.md', tool: AiTool.ClaudeCode, signal: AiToolSignal.ProjectConfig },
	{ path: '.claude/settings.json', tool: AiTool.ClaudeCode, signal: AiToolSignal.ProjectConfig },
	{ path: '.claude/commands', tool: AiTool.ClaudeCode, signal: AiToolSignal.ProjectConfig },
	{ path: '.codex/config.toml', tool: AiTool.Codex, signal: AiToolSignal.ProjectConfig },
	{ path: 'AGENTS.override.md', tool: AiTool.Codex, signal: AiToolSignal.ProjectConfig },
	{ path: '.github/copilot/settings.local.json', tool: AiTool.Copilot, signal: AiToolSignal.PersonalConfig },
	{ path: '.github/copilot/settings.json', tool: AiTool.Copilot, signal: AiToolSignal.ProjectConfig },
	{ path: 'GEMINI.md', tool: AiTool.Gemini, signal: AiToolSignal.ProjectConfig },
	{ path: '.gemini/settings.json', tool: AiTool.Gemini, signal: AiToolSignal.ProjectConfig },
	{ path: '.cursor/rules', tool: AiTool.Cursor, signal: AiToolSignal.ProjectConfig },
	{ path: '.cursor/cli.json', tool: AiTool.Cursor, signal: AiToolSignal.ProjectConfig },
	{ path: '.cursorrules', tool: AiTool.Cursor, signal: AiToolSignal.ProjectConfig },
	{ path: '.aider.chat.history.md', tool: AiTool.Aider, signal: AiToolSignal.PersonalConfig },
	{ path: '.aider.input.history', tool: AiTool.Aider, signal: AiToolSignal.PersonalConfig },
	{ path: '.aider.conf.yml', tool: AiTool.Aider, signal: AiToolSignal.ProjectConfig },
];

const branchPrefixes: readonly { readonly prefix: string; readonly tool: AiTool }[] = [
	{ prefix: 'claude/', tool: AiTool.ClaudeCode },
	{ prefix: 'codex/', tool: AiTool.Codex },
	{ prefix: 'copilot/', tool: AiTool.Copilot },
	{ prefix: 'cursor/', tool: AiTool.Cursor },
];

/**
 * The tool whose cloud agent conventionally creates branches with this name.
 */
export function getBranchTool(branchName: string): AiTool | undefined {
	const name = branchName.toLowerCase();
	return branchPrefixes.find(({ prefix }) => name.startsWith(prefix))?.tool;
}

const worktreeFolders: readonly { readonly pattern: RegExp; readonly tool: AiTool }[] = [
	{ pattern: /\/\.claude\/worktrees\//i, tool: AiTool.ClaudeCode },
	{ pattern: /\/\.codex\/worktrees\//i, tool: AiTool.Codex },
	{ pattern: /\/\.cursor\/worktrees\//i, tool: AiTool.Cursor },
];

/**
 * The tool that manages the worktree folder containing this repository root.
 * @param path A path with forward slashes, for example `URI.path`.
 */
export function getWorktreeTool(path: string): AiTool | undefined {
	return worktreeFolders.find(({ pattern }) => pattern.test(path + '/'))?.tool;
}

interface ICommitAttributionPattern {
	readonly tool: AiTool;
	readonly message?: RegExp;
	readonly author?: RegExp;
	readonly authorEmail?: RegExp;
}

const commitAttributionPatterns: readonly ICommitAttributionPattern[] = [
	{ tool: AiTool.ClaudeCode, message: /^co-authored-by:[^\n]*<noreply@anthropic\.com>/im },
	{ tool: AiTool.ClaudeCode, message: /generated with \[?claude code\b/i },
	{ tool: AiTool.Codex, message: /^co-authored-by:[^\n]*<noreply@openai\.com>/im },
	{ tool: AiTool.Codex, message: /generated with \[codex\]/i },
	{ tool: AiTool.Copilot, message: /^co-authored-by:[^\n]*<\d+\+copilot@users\.noreply\.github\.com>/im },
	{ tool: AiTool.Copilot, authorEmail: /^\d+\+copilot@users\.noreply\.github\.com$/i },
	{ tool: AiTool.Cursor, message: /^made with cursor\b/im },
	{ tool: AiTool.Cursor, authorEmail: /^cursoragent@cursor\.com$/i },
	{ tool: AiTool.Aider, message: /<aider@aider\.chat>/i },
	{ tool: AiTool.Aider, message: /^aider: /i },
	{ tool: AiTool.Aider, author: /\(aider\)$/i },
];

export interface ICommitInfo {
	readonly message: string;
	readonly author?: string;
	readonly authorEmail?: string;
}

/**
 * The tools a commit is attributed to, by trailer, marker or author.
 */
export function getCommitAttributionTools(commit: ICommitInfo): AiTool[] {
	const tools = new Set<AiTool>();
	for (const { tool, message, author, authorEmail } of commitAttributionPatterns) {
		if ((message && message.test(commit.message))
			|| (author && commit.author !== undefined && author.test(commit.author))
			|| (authorEmail && commit.authorEmail !== undefined && authorEmail.test(commit.authorEmail))) {
			tools.add(tool);
		}
	}
	return [...tools];
}
