/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export const AGENT_CLIS = ['claude', 'codex', 'gemini', 'copilot'] as const;

export type AgentCliId = typeof AGENT_CLIS[number];

export const AGENT_PROCESS_EVENT = 'agentProcess';
export const AGENT_DETECT_TIMEOUT = 5_000;
export const AGENT_STOP_GRACE = 10_000;

export interface ICliDetection {
	readonly id: AgentCliId;
	readonly installed: boolean;
	readonly version?: string;
	readonly path?: string;
	readonly error?: string;
}

export interface IToolDetection {
	readonly clis: readonly ICliDetection[];
	readonly git?: string;
	readonly actionPlatform?: string;
}

export interface IAgentSpawnRequest {
	readonly id: string;
	readonly command: AgentCliId;
	readonly args: readonly string[];
	readonly cwd: string;
	readonly env?: Readonly<Record<string, string>>;
	readonly stdin?: string;
	readonly keepStdinOpen?: boolean;
	readonly timeoutMs?: number;
}

export interface ICommandRunRequest {
	readonly cwd: string;
	readonly argv: readonly string[];
	readonly timeoutMs?: number;
}

export interface ICommandRunResult {
	readonly code: number | null;
	readonly output: string;
	readonly timedOut: boolean;
}

export type AgentProcessSignal = 'pause' | 'resume' | 'interrupt' | 'kill';

export interface IAgentSignalRequest {
	readonly id: string;
	readonly signal: AgentProcessSignal;
}

export interface IAgentWriteRequest {
	readonly id: string;
	readonly text: string;
	readonly end?: boolean;
}

export type AgentProcessEvent =
	| { readonly id: string; readonly kind: 'stdout' | 'stderr'; readonly data: string }
	| { readonly id: string; readonly kind: 'exit'; readonly code: number | null; readonly signal: string | null; readonly timedOut: boolean }
	| { readonly id: string; readonly kind: 'error'; readonly message: string };

const VERSION = /(?<version>\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)/;
const SECRET_ENV = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE|CREDENTIAL|SESSION)/i;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

export function isAgentCli(value: unknown): value is AgentCliId {
	return typeof value === 'string' && (AGENT_CLIS as readonly string[]).includes(value);
}

export function parseCliVersion(output: string): string | undefined {
	return VERSION.exec(output ?? '')?.groups?.version;
}

export function parseGitVersion(output: string): readonly [number, number, number] | undefined {
	const match = /git version (?<major>\d+)\.(?<minor>\d+)(?:\.(?<patch>\d+))?/.exec(output ?? '');

	if (!match?.groups) {
		return undefined;
	}

	return [Number(match.groups.major), Number(match.groups.minor), Number(match.groups.patch ?? 0)];
}

export function gitSupportsWorktrees(output: string | undefined): boolean {
	const version = parseGitVersion(output ?? '');

	if (!version) {
		return false;
	}

	return version[0] > 2 || (version[0] === 2 && version[1] >= 17);
}

export function isSecretEnvName(name: string): boolean {
	return SECRET_ENV.test(name);
}

export function sanitizeExtraEnv(env: Readonly<Record<string, string>> | undefined): Record<string, string> {
	const result: Record<string, string> = {};

	for (const [key, value] of Object.entries(env ?? {})) {
		if (ENV_NAME.test(key) && !isSecretEnvName(key) && typeof value === 'string') {
			result[key] = value;
		}
	}

	return result;
}

export function isSafeArgv(argv: readonly unknown[]): argv is readonly string[] {
	return Array.isArray(argv) && argv.length > 0 && argv.every(part => typeof part === 'string' && !part.includes('\0'));
}

const WINDOWS_SCRIPT = /\.(cmd|bat)$/i;
const WINDOWS_META = /([()\][%!^"`<>&|;, *?])/g;

export function isWindowsScript(file: string): boolean {
	return WINDOWS_SCRIPT.test(file);
}

function escapeWindowsArgument(argument: string): string {
	const quoted = `"${argument.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;

	return quoted.replace(WINDOWS_META, '^$1');
}

/**
 * The cmd.exe command line that runs a .cmd or .bat file with the given arguments, with every cmd and argument-parser metacharacter escaped.
 */
export function windowsScriptCommandLine(file: string, args: readonly string[]): string {
	const command = file.replace(WINDOWS_META, '^$1');

	return `"${[command, ...args.map(escapeWindowsArgument)].join(' ')}"`;
}
