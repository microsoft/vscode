/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { net } from 'electron';
import { promises as fs } from 'fs';
import { homedir, hostname } from 'os';
import { sep } from '../../../base/common/path.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { isLinux, isMacintosh } from '../../../base/common/platform.js';
import { ILogService } from '../../log/common/log.js';
import { IActionPlatformCliPin } from '../common/actionPlatformCliVersion.js';
import { ActionPlatformCliManager } from './actionPlatformCliInstall.js';
import {
	ACTION_PLATFORM_CLI_SERVICE,
	cliCredentialsFromEnv,
	cliHome,
	IActionPlatformCliCredentials,
	parseCliCredentialsFile,
} from '../common/actionPlatformCli.js';
import {
	ActionPlatformKeyringResult,
	ActionPlatformRequestCommand,
	ACTION_PLATFORM_REQUEST_TIMEOUT,
	ACTION_PLATFORM_RESPONSE_LIMIT,
	CLI_RESOLUTION_EVENT,
	IActionPlatformRequest,
	IActionPlatformResponse,
	isAllowedActionPlatformUrl,
} from '../common/actionPlatformRequest.js';
import { IActionPlatformGitCloneRequest, IActionPlatformGitStatusRequest, TaskGitRequest } from '../common/actionPlatformGit.js';
import { AGENT_PROCESS_EVENT, IAgentSignalRequest, IAgentSpawnRequest, IAgentWriteRequest, ICommandRunRequest } from '../common/actionPlatformAgentProcess.js';
import { gitClone, gitPull, gitStatus, taskGit } from './actionPlatformGit.js';
import { AgentProcesses, detectTools, runCommand } from './actionPlatformAgents.js';

export class ActionPlatformRequestChannel extends Disposable implements IServerChannel {

	private readonly cli: ActionPlatformCliManager;
	private readonly agents: AgentProcesses;

	constructor(userDataPath: string, pin: IActionPlatformCliPin | undefined, logService: ILogService) {
		super();
		this.cli = this._register(new ActionPlatformCliManager(userDataPath, pin, logService));
		this.agents = this._register(new AgentProcesses(this.cli));
		this.cli.start();
	}

	listen<T>(_ctx: unknown, event: string): Event<T> {
		if (event === AGENT_PROCESS_EVENT) {
			return this.agents.onEvent as Event<unknown> as Event<T>;
		}

		if (event === CLI_RESOLUTION_EVENT) {
			return this.cli.onDidChange as Event<unknown> as Event<T>;
		}

		throw new Error(`Unknown event: ${event}`);
	}

	async call<T>(_ctx: unknown, command: string, arg?: unknown, token: CancellationToken = CancellationToken.None): Promise<T> {
		switch (command) {
			case ActionPlatformRequestCommand.Request:
				return await this.request(arg as IActionPlatformRequest, token) as T;
			case ActionPlatformRequestCommand.DeviceName:
				return deviceName() as T;
			case ActionPlatformRequestCommand.CliCredentials:
				return await readCliCredentials() as T;
			case ActionPlatformRequestCommand.CliKeyringToken:
				return await readKeyringToken() as T;
			case ActionPlatformRequestCommand.GitStatus:
				return await gitStatus(arg as IActionPlatformGitStatusRequest) as T;
			case ActionPlatformRequestCommand.GitClone:
				return await gitClone(arg as IActionPlatformGitCloneRequest) as T;
			case ActionPlatformRequestCommand.GitPull:
				return await gitPull(arg as IActionPlatformGitStatusRequest) as T;
			case ActionPlatformRequestCommand.DetectTools:
				return await detectTools(this.cli) as T;
			case ActionPlatformRequestCommand.TaskGit:
				return await taskGit(arg as TaskGitRequest) as T;
			case ActionPlatformRequestCommand.RunCommand:
				return await runCommand(arg as ICommandRunRequest, this.cli) as T;
			case ActionPlatformRequestCommand.AgentSpawn:
				return await this.agents.spawn(arg as IAgentSpawnRequest) as T;
			case ActionPlatformRequestCommand.AgentWrite:
				return this.agents.write(arg as IAgentWriteRequest) as T;
			case ActionPlatformRequestCommand.AgentSignal:
				return this.agents.signal(arg as IAgentSignalRequest) as T;
			case ActionPlatformRequestCommand.CliResolution:
				return await this.cli.resolve((arg as { refresh?: boolean } | undefined)?.refresh === true) as T;
			case ActionPlatformRequestCommand.CliInstall:
				return await this.cli.install() as T;
			default:
				throw new Error(`Unknown command: ${command}`);
		}
	}

	private async request(request: IActionPlatformRequest, token: CancellationToken): Promise<IActionPlatformResponse> {
		if (!request || typeof request.url !== 'string' || !isAllowedActionPlatformUrl(request.url)) {
			throw new Error('URL not allowed');
		}

		const controller = new AbortController();
		const timeoutMs = Math.min(Math.max(request.timeoutMs ?? ACTION_PLATFORM_REQUEST_TIMEOUT, 1000), 120_000);
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		const listener = token.onCancellationRequested(() => controller.abort());

		try {
			const response = await net.fetch(request.url, {
				method: request.method,
				headers: request.headers,
				body: request.body,
				redirect: 'manual',
				signal: controller.signal
			});
			const headers: Record<string, string> = {};

			response.headers.forEach((value, key) => headers[key] = value);

			return { status: response.status, headers, body: await readLimited(response) };
		} catch (err) {
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}

			if (controller.signal.aborted) {
				throw new Error('Request timed out');
			}

			throw err;
		} finally {
			clearTimeout(timer);
			listener.dispose();
		}
	}
}

async function readLimited(response: Response): Promise<string> {
	if (!response.body) {
		return '';
	}

	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;

	while (true) {
		const { done, value } = await reader.read();

		if (done) {
			break;
		}

		size += value.byteLength;

		if (size > ACTION_PLATFORM_RESPONSE_LIMIT) {
			await reader.cancel();
			throw new Error('Response too large');
		}

		chunks.push(value);
	}

	return Buffer.concat(chunks).toString('utf8');
}

function deviceName(): string | undefined {
	try {
		return hostname() || undefined;
	} catch {
		return undefined;
	}
}

async function readCliCredentials(): Promise<IActionPlatformCliCredentials | undefined> {
	const home = cliHome(process.env, homedir(), sep);

	if (!home) {
		return undefined;
	}

	const fromEnv = cliCredentialsFromEnv(process.env, home);

	if (fromEnv) {
		return fromEnv;
	}

	try {
		const text = await fs.readFile(`${home}${sep}credentials.json`, 'utf8');

		return parseCliCredentialsFile(text, home);
	} catch {
		return undefined;
	}
}

async function readKeyringToken(): Promise<ActionPlatformKeyringResult> {
	const home = cliHome(process.env, homedir(), sep);

	if (!home) {
		return { kind: 'notFound' };
	}

	let file: string;
	let args: string[];

	if (isMacintosh) {
		file = '/usr/bin/security';
		args = ['find-generic-password', '-s', ACTION_PLATFORM_CLI_SERVICE, '-a', home, '-w'];
	} else if (isLinux) {
		file = 'secret-tool';
		args = ['lookup', 'service', ACTION_PLATFORM_CLI_SERVICE, 'username', home];
	} else {
		return { kind: 'unsupported' };
	}

	const token = await new Promise<string | undefined>(resolve => {
		execFile(file, args, { timeout: 60_000, maxBuffer: 64 * 1024 }, (error, stdout) => resolve(error ? undefined : stdout.trim()));
	});

	return token ? { kind: 'token', token } : { kind: 'notFound' };
}
