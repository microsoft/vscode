/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { FileAccess } from '../../../base/common/network.js';
import { win32 } from '../../../base/common/path.js';
import { devContainerEngineErrorCodePattern, type DevContainerEngine } from '../common/devContainerAgentHost.js';
import { containerWrapperContainerPathEnvironmentVariable, containerWrapperNodeEnvironmentVariable } from './containerWrapper/containerWrapperLaunch.js';
import type { ICommandResult } from './devContainerSamples.js';

/** Whether an executable path names WSLc: its file name is `wslc` or `wslc.exe`, in any case and with either path separator. */
export function isWslcExecutable(path: string): boolean {
	return /^wslc(?:\.exe)?$/i.test(win32.basename(path));
}

/**
 * The line after WSLc's error message with its error code, e.g., `Error code: WSLC_E_SESSION_NOT_FOUND`, whose label WSLc
 * localizes, some languages with a full-width colon.
 */
const wslcErrorCodeLinePattern = new RegExp(String.raw`^[^:\uFF1A\r\n]{1,40}[:\uFF1A][ \t]*(?<code>${devContainerEngineErrorCodePattern})[ \t]*\r?$`, 'gm');

/** The error code that WSLc printed after its error message, if any: the last line with one, since the message may have others. */
export function getWslcErrorCode(output: string): string | undefined {
	let code: string | undefined;
	for (const match of output.matchAll(wslcErrorCodeLinePattern)) {
		code = match.groups?.code;
	}
	return code;
}

/**
 * The Docker CLI that runs Docker CLI commands with Apple's `container` CLI, for the Dev Containers CLI and this
 * launcher, see `containerWrapper/README.md`.
 */
export function getContainerWrapperPath(): string {
	return FileAccess.asFileUri('vs/platform/agentHost/node/containerWrapper/containerWrapper.sh').fsPath;
}

/**
 * The environment that runs the Docker CLI wrapper with this process's runtime, which also runs the Dev Containers CLI, and
 * with the Apple `container` CLI that this process found, so that both use the same one.
 */
export function getContainerWrapperEnvironment(environment: NodeJS.ProcessEnv, containerExecutable: string): NodeJS.ProcessEnv {
	return { ...environment, [containerWrapperNodeEnvironmentVariable]: process.execPath, [containerWrapperContainerPathEnvironmentVariable]: containerExecutable };
}

/**
 * Whether several running containers of the engine can mount a volume at once, as they do to share the server cache.
 * Each of Apple's containers is a VM, and a volume is a disk image that only one of them can mount.
 */
export function canEngineShareVolumes(engine: DevContainerEngine): boolean {
	return engine !== 'appleContainer';
}

/** A Docker CLI command converted for another container engine's CLI. */
export interface IDevContainerEngineCommand {
	readonly args: readonly string[];
	/** Converts the result of {@link args} to the Docker CLI's result for the original arguments. */
	readonly transformResult: (result: ICommandResult) => ICommandResult;
}

/** The Go templates of the Dev Container commands: `{{.Path}}`, `{{json .Path}}` and `{{index .Path "key"}}`. */
const templatePattern = /^\{\{\s*(?:(?<fn>json|index)\s+)?(?<path>\.(?:[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)?)(?:\s+"(?<key>[^"]*)")?\s*\}\}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether the command lists or inspects objects, so its `--format` is the CLI's and not a container command's. */
function isFormattedCommand(args: readonly string[]): boolean {
	return args[0] === 'inspect' || args[0] === 'ps'
		|| (args[0] === 'container' && (args[1] === 'inspect' || args[1] === 'ps' || args[1] === 'ls'))
		|| (args[0] === 'volume' && (args[1] === 'inspect' || args[1] === 'ls'));
}

/** Formats a value like Go's text/template, which prints `<no value>` for a missing field. */
function formatValue(value: unknown): string {
	if (value === undefined || value === null) {
		return '<no value>';
	}
	return typeof value === 'string' ? value : JSON.stringify(value);
}

function evaluateTemplate(template: RegExpExecArray, value: unknown): string {
	const { fn, path, key } = template.groups!;
	const target = path === '.' ? value : path.slice(1).split('.').reduce<unknown>((object, name) => isRecord(object) ? object[name] : undefined, value);
	if (fn === 'json') {
		return JSON.stringify(target ?? null);
	}
	if (fn === 'index') {
		return formatValue(isRecord(target) && key !== undefined ? target[key] : undefined);
	}
	return formatValue(target);
}

/** Parses an inspect command's JSON array, or a list command's JSON object per line. */
function parseJsonOutput(stdout: string): readonly unknown[] {
	const trimmed = stdout.trim();
	if (!trimmed) {
		return [];
	}
	try {
		const value: unknown = JSON.parse(trimmed);
		return Array.isArray(value) ? value : [value];
	} catch {
		return trimmed.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
	}
}

/**
 * Converts Docker CLI arguments to WSLc's (`wslc.exe`), which has Docker's commands but whose `--format` only accepts
 * `json` and `table`. A Go template of a list or inspect command is evaluated on WSLc's JSON output instead.
 */
export function toWslcCommand(args: readonly string[]): IDevContainerEngineCommand {
	const formatIndex = isFormattedCommand(args) ? args.indexOf('--format') : -1;
	const template = formatIndex !== -1 ? templatePattern.exec(args[formatIndex + 1] ?? '') : null;
	if (!template) {
		return { args, transformResult: result => result };
	}
	return {
		args: [...args.slice(0, formatIndex + 1), 'json', ...args.slice(formatIndex + 2)],
		transformResult: result => {
			if (result.code !== 0) {
				return result;
			}
			try {
				return { ...result, stdout: parseJsonOutput(result.stdout).map(value => `${evaluateTemplate(template, value)}\n`).join('') };
			} catch (error) {
				return { stdout: '', stderr: `Cannot read the JSON output of wslc ${args[0]}: ${error instanceof Error ? error.message : String(error)}\n${result.stderr}`, code: 1 };
			}
		},
	};
}
