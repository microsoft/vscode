/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isWeb } from '../../../../base/common/platform.js';
import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { localize } from '../../../../nls.js';
import {
	IActionPlatformGitPullResult,
	IActionPlatformGitStatus,
} from '../../../../platform/actionPlatformRequest/common/actionPlatformGit.js';
import { ACTION_PLATFORM_REQUEST_CHANNEL, ActionPlatformRequestCommand } from '../../../../platform/actionPlatformRequest/common/actionPlatformRequest.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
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
}

export class ActionPlatformService extends Disposable implements IActionPlatformService {

	declare readonly _serviceBrand: undefined;

	readonly authProvider: ActionPlatformAuthenticationProvider;
	readonly onDidChangeSessions: Event<AuthenticationSessionsChangeEvent>;
	readonly supportsGit: boolean;

	private readonly channel: IChannel | undefined;

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this.authProvider = this._register(instantiationService.createInstance(ActionPlatformAuthenticationProvider));
		this.onDidChangeSessions = this.authProvider.onDidChangeSessions;
		this.channel = mainProcessChannel(instantiationService);
		this.supportsGit = !!this.channel;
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

	private git<T>(command: ActionPlatformRequestCommand, arg: object): Promise<T> {
		if (!this.channel) {
			return Promise.reject(new Error(localize('actionPlatform.gitUnavailable', "Git operations need the desktop app.")));
		}

		return this.channel.call<T>(command, arg);
	}
}

function mainProcessChannel(instantiationService: IInstantiationService): IChannel | undefined {
	if (isWeb) {
		return undefined;
	}

	try {
		return instantiationService.invokeFunction(accessor => accessor.get(IMainProcessService)).getChannel(ACTION_PLATFORM_REQUEST_CHANNEL);
	} catch {
		return undefined;
	}
}

registerSingleton(IActionPlatformService, ActionPlatformService, InstantiationType.Delayed);
