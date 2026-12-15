/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import {
	AGENT_PROCESS_EVENT,
	AgentProcessEvent,
	IAgentSignalRequest,
	IAgentSpawnRequest,
	IAgentWriteRequest,
	ICommandRunRequest,
	ICommandRunResult,
	IToolDetection,
} from '../../../../platform/actionPlatformRequest/common/actionPlatformAgentProcess.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { localize } from '../../../../nls.js';
import {
	IActionPlatformGitPullResult,
	IActionPlatformGitStatus,
	ITaskGitResult,
	TaskGitRequest,
} from '../../../../platform/actionPlatformRequest/common/actionPlatformGit.js';
import { ICliResolution } from '../../../../platform/actionPlatformRequest/common/actionPlatformCliVersion.js';
import { ActionPlatformRequestCommand, CLI_RESOLUTION_EVENT } from '../../../../platform/actionPlatformRequest/common/actionPlatformRequest.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IActionPlatformChannel } from '../common/actionPlatformChannel.js';
import { AuthenticationSessionsChangeEvent } from '../../../services/authentication/common/authentication.js';
import { ActionPlatformAuthenticationProvider, IActionPlatformSession } from './actionPlatformAuthenticationProvider.js';

export const IActionPlatformService = createDecorator<IActionPlatformService>('actionPlatformService');

export interface IActionPlatformRequestOptions {
	readonly organization?: string;
	readonly method?: string;
	readonly body?: unknown;
}

export interface IActionPlatformService {
	readonly _serviceBrand: undefined;
	readonly authProvider: ActionPlatformAuthenticationProvider;
	readonly onDidChangeSessions: Event<AuthenticationSessionsChangeEvent>;
	readonly supportsGit: boolean;
	session(): Promise<IActionPlatformSession | undefined>;
	request<T>(path: string, options: IActionPlatformRequestOptions, token: CancellationToken): Promise<T>;
	webUrl(path: string): Promise<string | undefined>;
	gitStatus(dir: string, fetch: boolean): Promise<IActionPlatformGitStatus>;
	gitClone(url: string, dir: string): Promise<IActionPlatformGitStatus>;
	gitPull(dir: string): Promise<IActionPlatformGitPullResult>;
	readonly onAgentProcessEvent: Event<AgentProcessEvent>;
	detectTools(): Promise<IToolDetection>;
	taskGit(request: TaskGitRequest): Promise<ITaskGitResult>;
	runCommand(request: ICommandRunRequest): Promise<ICommandRunResult>;
	agentSpawn(request: IAgentSpawnRequest): Promise<number | undefined>;
	agentWrite(request: IAgentWriteRequest): Promise<boolean>;
	agentSignal(request: IAgentSignalRequest): Promise<boolean>;
	readonly onDidChangeCliResolution: Event<ICliResolution>;
	cliResolution(refresh?: boolean): Promise<ICliResolution>;
	installCli(): Promise<ICliResolution>;
}

export class ActionPlatformService extends Disposable implements IActionPlatformService {

	declare readonly _serviceBrand: undefined;

	readonly authProvider: ActionPlatformAuthenticationProvider;
	readonly onDidChangeSessions: Event<AuthenticationSessionsChangeEvent>;
	readonly supportsGit: boolean;
	readonly onAgentProcessEvent: Event<AgentProcessEvent>;
	readonly onDidChangeCliResolution: Event<ICliResolution>;

	private readonly channel: IChannel | undefined;

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IActionPlatformChannel channel: IActionPlatformChannel,
	) {
		super();
		this.authProvider = this._register(instantiationService.createInstance(ActionPlatformAuthenticationProvider));
		this.onDidChangeSessions = this.authProvider.onDidChangeSessions;
		this.channel = channel.channel;
		this.supportsGit = !!this.channel;
		this.onAgentProcessEvent = this.channel ? this.channel.listen<AgentProcessEvent>(AGENT_PROCESS_EVENT) : Event.None;
		this.onDidChangeCliResolution = this.channel ? this.channel.listen<ICliResolution>(CLI_RESOLUTION_EVENT) : Event.None;
	}

	async session(): Promise<IActionPlatformSession | undefined> {
		const [session] = await this.authProvider.getSessions(undefined);

		return session;
	}

	async request<T>(path: string, options: IActionPlatformRequestOptions, token: CancellationToken): Promise<T> {
		const session = await this.session();

		if (!session) {
			throw new Error(localize('actionPlatform.notSignedIn', "Sign in to Action Platform first."));
		}

		return this.authProvider.api<T>(session, path, options, token);
	}

	async webUrl(path: string): Promise<string | undefined> {
		const session = await this.session();

		return session ? `${session.server}/${path.replace(/^\/+/, '')}` : undefined;
	}

	gitStatus(dir: string, fetch: boolean): Promise<IActionPlatformGitStatus> {
		return this.git<IActionPlatformGitStatus>(ActionPlatformRequestCommand.GitStatus, { dir, fetch });
	}

	gitClone(url: string, dir: string): Promise<IActionPlatformGitStatus> {
		return this.git<IActionPlatformGitStatus>(ActionPlatformRequestCommand.GitClone, { url, dir });
	}

	gitPull(dir: string): Promise<IActionPlatformGitPullResult> {
		return this.git<IActionPlatformGitPullResult>(ActionPlatformRequestCommand.GitPull, { dir });
	}

	detectTools(): Promise<IToolDetection> {
		return this.git<IToolDetection>(ActionPlatformRequestCommand.DetectTools, {});
	}

	taskGit(request: TaskGitRequest): Promise<ITaskGitResult> {
		return this.git<ITaskGitResult>(ActionPlatformRequestCommand.TaskGit, request);
	}

	runCommand(request: ICommandRunRequest): Promise<ICommandRunResult> {
		return this.git<ICommandRunResult>(ActionPlatformRequestCommand.RunCommand, request);
	}

	agentSpawn(request: IAgentSpawnRequest): Promise<number | undefined> {
		return this.git<number | undefined>(ActionPlatformRequestCommand.AgentSpawn, request);
	}

	agentWrite(request: IAgentWriteRequest): Promise<boolean> {
		return this.git<boolean>(ActionPlatformRequestCommand.AgentWrite, request);
	}

	agentSignal(request: IAgentSignalRequest): Promise<boolean> {
		return this.git<boolean>(ActionPlatformRequestCommand.AgentSignal, request);
	}

	cliResolution(refresh = false): Promise<ICliResolution> {
		return this.git<ICliResolution>(ActionPlatformRequestCommand.CliResolution, { refresh });
	}

	installCli(): Promise<ICliResolution> {
		return this.git<ICliResolution>(ActionPlatformRequestCommand.CliInstall, {});
	}

	private git<T>(command: ActionPlatformRequestCommand, arg: object): Promise<T> {
		if (!this.channel) {
			return Promise.reject(new Error(localize('actionPlatform.gitUnavailable', "Git operations need the desktop app.")));
		}

		return this.channel.call<T>(command, arg);
	}
}

registerSingleton(IActionPlatformService, ActionPlatformService, InstantiationType.Delayed);
