/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChildProcess, execFile, spawn } from 'child_process';
import { promises as fs } from 'fs';
import { homedir } from 'os';
import { Emitter, Event } from '../../../base/common/event.js';
import { delimiter, join } from '../../../base/common/path.js';
import { isWindows } from '../../../base/common/platform.js';
import {
	AGENT_CLIS,
	AGENT_DETECT_TIMEOUT,
	AGENT_STOP_GRACE,
	AgentCliId,
	AgentProcessEvent,
	IAgentSignalRequest,
	IAgentSpawnRequest,
	IAgentWriteRequest,
	ICliDetection,
	ICommandRunRequest,
	ICommandRunResult,
	isAgentCli,
	isSafeArgv,
	isWindowsScript,
	windowsScriptCommandLine,
	IToolDetection,
	parseCliVersion,
	sanitizeExtraEnv,
} from '../common/actionPlatformAgentProcess.js';
import { isAbsoluteFolder } from '../common/actionPlatformGit.js';
import { gitVersion } from './actionPlatformGit.js';

const OUTPUT_LIMIT = 2 * 1024 * 1024;
const MAX_TIMEOUT = 24 * 60 * 60_000;

let shellPath: Promise<string> | undefined;

function loginShellPath(): Promise<string> {
	if (!shellPath) {
		shellPath = new Promise<string>(resolve => {
			const fallback = [
				process.env.PATH ?? '',
				join(homedir(), '.local', 'bin'),
				join(homedir(), '.npm-global', 'bin'),
				'/opt/homebrew/bin',
				'/usr/local/bin',
			].filter(Boolean).join(delimiter);
			const shell = process.env.SHELL;

			if (isWindows || !shell) {
				resolve(fallback);

				return;
			}

			execFile(shell, ['-ilc', 'printf "__AP_PATH__%s" "$PATH"'], { timeout: AGENT_DETECT_TIMEOUT, maxBuffer: 256 * 1024 }, (error, stdout) => {
				const found = /__AP_PATH__(?<path>.*)$/m.exec(String(stdout))?.groups?.path;

				resolve(!error && found ? `${found}${delimiter}${fallback}` : fallback);
			});
		});
	}

	return shellPath;
}

/** Where the resolved action-platform CLI lives, so child processes find it before any other copy. */
export interface ICliLocator {
	executable(): Promise<string | undefined>;
	binDir(): Promise<string | undefined>;
}

export async function childEnv(extra?: Readonly<Record<string, string>>, cliDir?: string): Promise<NodeJS.ProcessEnv> {
	const path = await loginShellPath();

	return { ...process.env, PATH: cliDir ? `${cliDir}${delimiter}${path}` : path, NO_COLOR: '1', ...sanitizeExtraEnv(extra) };
}

export async function which(command: string): Promise<string | undefined> {
	const path = await loginShellPath();
	const names = isWindows ? [`${command}.cmd`, `${command}.exe`, command] : [command];

	for (const dir of path.split(delimiter)) {
		for (const name of names) {
			const candidate = join(dir, name);

			try {
				await fs.access(candidate, fs.constants.X_OK);

				return candidate;
			} catch {
				continue;
			}
		}
	}

	return undefined;
}

function launchTarget(file: string, args: readonly string[]): { readonly file: string; readonly args: string[]; readonly verbatim: boolean } {
	if (isWindows && isWindowsScript(file)) {
		return { file: 'cmd.exe', args: ['/d', '/s', '/c', windowsScriptCommandLine(file, args)], verbatim: true };
	}

	return { file, args: [...args], verbatim: false };
}

export function run(file: string, args: readonly string[], cwd: string | undefined, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<ICommandRunResult> {
	const target = launchTarget(file, args);

	return new Promise(resolve => {
		execFile(target.file, target.args, { cwd, env, timeout: timeoutMs, maxBuffer: OUTPUT_LIMIT, windowsVerbatimArguments: target.verbatim }, (error, stdout, stderr) => {
			const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : null) : 0;

			resolve({ code, output: `${stdout}${stderr}`, timedOut: !!error && (error as { killed?: boolean }).killed === true });
		});
	});
}

async function detectCli(id: AgentCliId): Promise<ICliDetection> {
	const path = await which(id);

	if (!path) {
		return { id, installed: false };
	}

	const result = await run(path, ['--version'], undefined, await childEnv(), AGENT_DETECT_TIMEOUT);
	const version = parseCliVersion(result.output);

	return result.code === 0 || version ? { id, installed: true, path, version } : { id, installed: true, path, error: result.output.trim().slice(0, 200) };
}

export async function cliVersion(path: string): Promise<string | undefined> {
	const result = await run(path, ['--version'], undefined, await childEnv(), AGENT_DETECT_TIMEOUT);

	return parseCliVersion(result.output);
}

export async function detectTools(cli: ICliLocator): Promise<IToolDetection> {
	const [clis, git, actionPlatform] = await Promise.all([
		Promise.all(AGENT_CLIS.map(id => detectCli(id).catch(err => ({ id, installed: false, error: String(err) })))),
		gitVersion(),
		cli.executable().then(async path => path ? await cliVersion(path) ?? 'unknown' : undefined),
	]);

	return { clis, git, actionPlatform };
}

export async function runCommand(request: ICommandRunRequest, cli: ICliLocator): Promise<ICommandRunResult> {
	if (!isAbsoluteFolder(request?.cwd) || !isSafeArgv(request?.argv)) {
		throw new Error('Command not allowed');
	}

	const [command, ...args] = request.argv;
	const file = command.includes('/') ? command : command === 'action-platform' ? await cli.executable() : await which(command);

	if (!file) {
		return { code: 127, output: `${command}: command not found`, timedOut: false };
	}

	return run(file, args, request.cwd, await childEnv({ CI: '1' }, await cli.binDir()), Math.min(request.timeoutMs ?? 30 * 60_000, MAX_TIMEOUT));
}

export class AgentProcesses {

	private readonly processes = new Map<string, { child: ChildProcess; timer?: ReturnType<typeof setTimeout> }>();
	private readonly emitter = new Emitter<AgentProcessEvent>();

	readonly onEvent: Event<AgentProcessEvent> = this.emitter.event;

	constructor(private readonly cli: ICliLocator) { }

	async spawn(request: IAgentSpawnRequest): Promise<number | undefined> {
		if (!request || typeof request.id !== 'string' || !isAgentCli(request.command) || !isAbsoluteFolder(request.cwd) || !Array.isArray(request.args) || !request.args.every(arg => typeof arg === 'string')) {
			throw new Error('Agent launch not allowed');
		}

		if (this.processes.has(request.id)) {
			throw new Error(`Agent ${request.id} is already running`);
		}

		const file = await which(request.command);

		if (!file) {
			throw new Error(`${request.command} is not installed`);
		}

		const target = launchTarget(file, request.args);
		const child = spawn(target.file, target.args, { cwd: request.cwd, env: await childEnv(request.env, await this.cli.binDir()), detached: !isWindows, stdio: ['pipe', 'pipe', 'pipe'], windowsVerbatimArguments: target.verbatim });
		const entry: { child: ChildProcess; timer?: ReturnType<typeof setTimeout> } = { child };
		let timedOut = false;

		this.processes.set(request.id, entry);
		child.stdout?.setEncoding('utf8');
		child.stderr?.setEncoding('utf8');
		child.stdout?.on('data', (data: string) => this.emitter.fire({ id: request.id, kind: 'stdout', data }));
		child.stderr?.on('data', (data: string) => this.emitter.fire({ id: request.id, kind: 'stderr', data }));
		child.on('error', err => this.emitter.fire({ id: request.id, kind: 'error', message: err.message }));
		child.on('exit', (code, signal) => {
			clearTimeout(entry.timer);
			this.processes.delete(request.id);
			this.emitter.fire({ id: request.id, kind: 'exit', code, signal, timedOut });
		});

		if (request.timeoutMs) {
			entry.timer = setTimeout(() => {
				timedOut = true;
				this.signal({ id: request.id, signal: 'kill' });
			}, Math.min(request.timeoutMs, MAX_TIMEOUT));
		}

		if (request.stdin !== undefined) {
			child.stdin?.write(request.stdin);
		}

		if (!request.keepStdinOpen) {
			child.stdin?.end();
		}

		return child.pid;
	}

	write(request: IAgentWriteRequest): boolean {
		const child = this.processes.get(request?.id)?.child;

		if (!child?.stdin || child.stdin.destroyed || typeof request.text !== 'string') {
			return false;
		}

		child.stdin.write(request.text);

		if (request.end) {
			child.stdin.end();
		}

		return true;
	}

	signal(request: IAgentSignalRequest): boolean {
		const child = this.processes.get(request?.id)?.child;

		if (!child?.pid) {
			return false;
		}

		switch (request.signal) {
			case 'pause':
				return !isWindows && this.kill(child, 'SIGSTOP');
			case 'resume':
				return !isWindows && this.kill(child, 'SIGCONT');
			case 'interrupt': {
				const sent = this.kill(child, 'SIGCONT') && this.kill(child, 'SIGINT');
				const timer = setTimeout(() => this.kill(child, 'SIGKILL'), AGENT_STOP_GRACE);

				child.once('exit', () => clearTimeout(timer));

				return sent;
			}
			case 'kill':
				return this.kill(child, 'SIGKILL');
			default:
				return false;
		}
	}

	private kill(child: ChildProcess, signal: NodeJS.Signals): boolean {
		try {
			if (!isWindows && child.pid) {
				process.kill(-child.pid, signal);
			} else {
				child.kill(signal);
			}

			return true;
		} catch {
			return child.kill(signal);
		}
	}

	dispose(): void {
		for (const { child } of this.processes.values()) {
			this.kill(child, 'SIGKILL');
		}

		this.processes.clear();
		this.emitter.dispose();
	}
}
