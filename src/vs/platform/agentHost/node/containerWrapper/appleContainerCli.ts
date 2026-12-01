/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'child_process';
import { promises as fs, constants as fsConstants } from 'fs';
import { constants as osConstants } from 'os';

export interface ICommandResult {
	readonly stdout: string;
	readonly stderr: string;
	readonly code: number;
}

export interface IPassthroughOptions {
	/** Whether the command reads the wrapper's standard input. */
	readonly stdin: boolean;
	/**
	 * `forward` sends the wrapper's termination signals to the command. `detach` kills the command without signalling its
	 * container, which keeps running, as Docker's `--sig-proxy=false` leaves a container running when its client stops.
	 */
	readonly signals: 'forward' | 'detach';
}

/** Runs Apple's `container` CLI. */
export interface IAppleContainerCli {
	/** Runs a command and captures its output. */
	run(args: readonly string[]): Promise<ICommandResult>;
	/** Runs a command with the wrapper's standard input and output, translating its errors; resolves to its exit code. */
	passthrough(args: readonly string[], options: IPassthroughOptions): Promise<number>;
}

/** The environment variable with the path of Apple's `container` CLI, which is otherwise looked up on the `PATH`. */
export const containerPathEnvironmentVariable = 'VSCODE_CONTAINER_WRAPPER_CONTAINER_PATH';

const appleNotFoundPatterns = [
	/^Error: .*?\b(?<kind>container|image|volume) not found: (?<name>.*)$/,
	/^Error: .*?\b(?<kind>container|image|volume) (?:with ID )?"?(?<name>[^\s"]+)"? not found"?$/,
];
const vmStorageErrorPattern = /The storage device attachment is invalid/;
/** The Dev Containers CLI's shell server waits for this marker after each command, which Apple's errors don't contain. */
const shellServerMarker = '\u2404';
const serviceNotRunningPattern = /XPC connection error|apiserver is not running|Connection invalid/i;

/**
 * Translates the errors of Apple's CLI to Docker's, which Dev Container tools look for, e.g. "No such container", and
 * adds hints to errors that don't explain themselves.
 */
export function translateAppleErrors(stderr: string): string {
	return stderr.split('\n').map(line => {
		const notFound = appleNotFoundPatterns.map(pattern => pattern.exec(line.trim())).find(match => match);
		if (notFound) {
			const { kind, name } = notFound.groups!;
			return kind === 'volume' ? `Error response from daemon: get ${name}: no such volume` : `Error response from daemon: No such ${kind}: ${name}`;
		}
		if (vmStorageErrorPattern.test(line)) {
			return `${line}\nApple container cannot mount a volume that another running container mounts.`;
		}
		if (serviceNotRunningPattern.test(line)) {
			return `${line}\nApple container's services are not running. Start them with: container system start`;
		}
		return line;
	}).join('\n');
}

/**
 * Translates streamed standard error output with {@link translateAppleErrors}. Only a partial line that may become one
 * of Apple's errors waits for the rest of its line: other output, like the markers that the Dev Containers CLI's shell
 * server writes without a line break, passes through right away, also after a command's partial line.
 */
export class AppleErrorTranslator {
	private _pending = '';

	write(chunk: string): string {
		const lines = (this._pending + chunk).split('\n');
		this._pending = lines.pop()!;
		let output = lines.length ? `${translateAppleErrors(lines.join('\n'))}\n` : '';
		if ((!this._pending.startsWith('Error: ') && !'Error: '.startsWith(this._pending)) || this._pending.includes(shellServerMarker)) {
			output += this._pending;
			this._pending = '';
		}
		return output;
	}

	end(): string {
		const output = this._pending && translateAppleErrors(this._pending);
		this._pending = '';
		return output;
	}
}

/** Finds Apple's `container` CLI on macOS: the path of {@link containerPathEnvironmentVariable}, or else `container` on the `PATH` or in `/usr/local/bin`. */
export async function findContainerExecutable(env: Readonly<Record<string, string | undefined>>): Promise<string | undefined> {
	const configured = env[containerPathEnvironmentVariable];
	const candidates = configured ? [configured] : [...(env.PATH ?? '').split(':').filter(dir => dir).map(dir => `${dir.replace(/\/+$/, '')}/container`), '/usr/local/bin/container'];
	for (const candidate of candidates) {
		try {
			await fs.access(candidate, fsConstants.X_OK);
			return candidate;
		} catch {
			// Try the next candidate.
		}
	}
	return undefined;
}

/** Runs Apple's `container` CLI as a child process of the wrapper. */
export class NodeAppleContainerCli implements IAppleContainerCli {
	constructor(private readonly _executable: string) { }

	run(args: readonly string[]): Promise<ICommandResult> {
		return new Promise(resolve => {
			const child = spawn(this._executable, args, { stdio: ['ignore', 'pipe', 'pipe'] });
			const stdout: Buffer[] = [];
			const stderr: Buffer[] = [];
			child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
			child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
			child.on('error', error => resolve({ stdout: '', stderr: `${error.message}\n`, code: 127 }));
			child.on('close', (code, signal) => resolve({
				stdout: Buffer.concat(stdout).toString('utf8'),
				stderr: translateAppleErrors(Buffer.concat(stderr).toString('utf8')),
				code: code ?? 128 + (signal ? osConstants.signals[signal] : 0),
			}));
		});
	}

	passthrough(args: readonly string[], options: IPassthroughOptions): Promise<number> {
		return new Promise(resolve => {
			const child = spawn(this._executable, args, { stdio: [options.stdin ? 'inherit' : 'ignore', 'inherit', 'pipe'] });
			const translator = new AppleErrorTranslator();
			// After a hangup, the terminal that output would go to is gone.
			let hungUp = false;
			const writeError = (text: string) => {
				if (text && !hungUp) {
					process.stderr.write(text);
				}
			};
			// Decoding as a stream keeps a multibyte character that chunks split.
			child.stderr.setEncoding('utf8');
			child.stderr.on('data', (chunk: string) => writeError(translator.write(chunk)));
			let received: NodeJS.Signals | undefined;
			const onSignal = (signal: NodeJS.Signals) => {
				received ??= signal;
				hungUp ||= signal === 'SIGHUP';
				child.kill(options.signals === 'forward' ? signal : 'SIGKILL');
			};
			const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
			for (const signal of signals) {
				process.on(signal, onSignal);
			}
			const done = (code: number) => {
				for (const signal of signals) {
					process.off(signal, onSignal);
				}
				resolve(code);
			};
			child.on('error', error => {
				writeError(`${error.message}\n`);
				done(127);
			});
			child.on('close', (code, signal) => {
				writeError(translator.end());
				const exitSignal = received ?? signal;
				done(code ?? 128 + (exitSignal ? osConstants.signals[exitSignal] : 0));
			});
		});
	}
}
