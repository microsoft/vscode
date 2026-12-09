/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'child_process';
import { Socket } from 'net';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';

/** How a canvas server process ended. */
export interface ICanvasServerExit {
	/** The exit code, when the process ran to completion. */
	readonly code?: number;
	/** The terminating signal, when the process was killed by one. */
	readonly signal?: string;
	/** Set when the process could not be started or the OS reported a failure. */
	readonly error?: Error;
}

/**
 * A running canvas server process, reduced to the text channels the MCP stdio
 * transport needs. Disposing it terminates the process.
 */
export interface ICanvasServerProcess extends IDisposable {
	/** Decoded chunks of standard output; not aligned to lines. */
	readonly onStdout: Event<string>;
	/** Decoded chunks of standard error; not aligned to lines. */
	readonly onStderr: Event<string>;
	/** Fires at most once, after the process has ended and its output has been delivered. */
	readonly onExit: Event<ICanvasServerExit>;
	/** Writes to standard input. */
	write(data: string): void;
}

/** Starts canvas server processes. Injected so tests can substitute a fake. */
export interface ICanvasServerSpawner {
	spawn(command: string, args: readonly string[], cwd: string): ICanvasServerProcess;
}

/** Grace period between asking a process to stop and forcing it. */
const FORCE_KILL_DELAY_MS = 2000;

const COMMON_ENVIRONMENT_NAMES: ReadonlySet<string> = new Set(['PATH', 'HOME', 'USERPROFILE', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'TZ']);
const WINDOWS_ENVIRONMENT_NAMES: ReadonlySet<string> = new Set(['systemroot', 'systemdrive', 'comspec', 'pathext', 'appdata', 'localappdata', 'windir']);
const BLOCKED_ENVIRONMENT_PREFIXES: readonly string[] = ['VSCODE_', 'ELECTRON_'];

/**
 * Builds the environment of a canvas server process from the host's own: only the variables a program needs to locate
 * itself, its temporary files and the user's language settings. Everything else, including credentials the host holds
 * and anything starting with `VSCODE_` or `ELECTRON_`, is left out. On Windows names match case-insensitively.
 */
export function buildCanvasServerEnvironment(hostEnvironment: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform): Record<string, string> {
	const windows = platform === 'win32';
	const environment: Record<string, string> = {};
	for (const [name, value] of Object.entries(hostEnvironment)) {
		if (value === undefined) {
			continue;
		}
		const upper = name.toUpperCase();
		if (BLOCKED_ENVIRONMENT_PREFIXES.some(prefix => upper.startsWith(prefix))) {
			continue;
		}
		const comparable = windows ? upper : name;
		const lower = name.toLowerCase();
		const allowed = COMMON_ENVIRONMENT_NAMES.has(comparable)
			|| comparable.startsWith('LC_')
			|| windows && (WINDOWS_ENVIRONMENT_NAMES.has(lower) || lower.startsWith('programfiles'));
		if (allowed) {
			environment[name] = value;
		}
	}
	return environment;
}

class NodeCanvasServerProcess extends Disposable implements ICanvasServerProcess {

	private readonly _onStdout = this._register(new Emitter<string>());
	readonly onStdout = this._onStdout.event;
	private readonly _onStderr = this._register(new Emitter<string>());
	readonly onStderr = this._onStderr.event;
	private readonly _onExit = this._register(new Emitter<ICanvasServerExit>());
	readonly onExit = this._onExit.event;

	private readonly _child: ChildProcessWithoutNullStreams;
	private _exited = false;
	private _disposing = false;
	private _hostExitHooked = false;
	private readonly _ownsProcessGroup = process.platform !== 'win32';

	constructor(command: string, args: readonly string[], cwd: string) {
		super();
		// On POSIX the child leads its own process group, so that stopping it also stops what a wrapper command started.
		this._child = spawn(command, [...args], { cwd, env: buildCanvasServerEnvironment(process.env, process.platform), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: this._ownsProcessGroup });
		if (this._ownsProcessGroup) {
			// A detached child must not keep the host alive, and must not outlive it.
			this._child.unref();
			for (const stream of [this._child.stdin, this._child.stdout, this._child.stderr]) {
				if (stream instanceof Socket) {
					stream.unref();
				}
			}
		}
		process.on('exit', this._killOnHostExit);
		this._hostExitHooked = true;
		this._child.stdout.setEncoding('utf8');
		this._child.stderr.setEncoding('utf8');
		this._child.stdout.on('data', (chunk: string) => this._onStdout.fire(chunk));
		this._child.stderr.on('data', (chunk: string) => this._onStderr.fire(chunk));
		// A closed pipe surfaces as an exit; the stream error itself carries nothing extra.
		this._child.stdin.on('error', () => { });
		this._child.on('error', error => this._handleExit({ error }));
		this._child.on('close', (code, signal) => this._handleExit({ code: code ?? undefined, signal: signal ?? undefined }));
	}

	write(data: string): void {
		this._child.stdin.write(data);
	}

	private _handleExit(exit: ICanvasServerExit): void {
		if (this._exited) {
			return;
		}
		this._exited = true;
		if (!this._disposing) {
			this._unhookHostExit();
		}
		this._onExit.fire(exit);
	}

	private readonly _killOnHostExit = () => this._killTree(true, true);

	private _unhookHostExit(): void {
		if (this._hostExitHooked) {
			this._hostExitHooked = false;
			process.off('exit', this._killOnHostExit);
		}
	}

	/** Signals the child and everything it started: its process group on POSIX, its process tree on Windows. */
	private _killTree(force: boolean, synchronous: boolean): void {
		const pid = this._child.pid;
		if (pid === undefined) {
			return;
		}
		if (!this._ownsProcessGroup) {
			const taskkillArgs = ['/pid', String(pid), '/T', '/F'];
			if (synchronous) {
				spawnSync('taskkill', taskkillArgs, { stdio: 'ignore', windowsHide: true });
			} else {
				spawn('taskkill', taskkillArgs, { stdio: 'ignore', windowsHide: true }).on('error', () => this._child.kill());
			}
			return;
		}
		try {
			process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM');
		} catch {
			// The group is gone already.
		}
	}

	override dispose(): void {
		if (!this._disposing && !this._exited) {
			this._disposing = true;
			this._killTree(false, false);
			if (this._ownsProcessGroup) {
				// The direct child may exit on SIGTERM and leave members of its group behind, so the group is forced regardless.
				setTimeout(() => {
					this._killTree(true, false);
					this._unhookHostExit();
				}, FORCE_KILL_DELAY_MS);
			} else {
				this._unhookHostExit();
			}
		}
		super.dispose();
	}
}

/** The default spawner, backed by `child_process.spawn` without a shell. */
export const nodeCanvasServerSpawner: ICanvasServerSpawner = {
	spawn: (command, args, cwd) => new NodeCanvasServerProcess(command, args, cwd),
};
