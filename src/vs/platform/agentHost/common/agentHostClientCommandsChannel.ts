/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Event } from '../../../base/common/event.js';
import { IChannel, IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { CommandsRegistry, ICommandService } from '../../commands/common/commands.js';

/**
 * IPC channel name the renderer registers so the local agent host can run
 * workbench commands in that exact window. The agent host reaches it via
 * `server.getChannel(name, c => c.ctx === clientId)`.
 */
export const AGENT_HOST_CLIENT_COMMANDS_CHANNEL = 'agentHostClientCommands';

/**
 * The agent host's handle on one window's command service.
 */
export interface IAgentHostClientCommandsConnection {
	list(): Promise<string[]>;
	execute(command: string, args: readonly unknown[], token: CancellationToken): Promise<unknown>;
}

export function createAgentHostClientCommandsConnection(channel: IChannel): IAgentHostClientCommandsConnection {
	return {
		list: () => channel.call<string[]>('list'),
		execute: (command, args, token) => channel.call('execute', { command, args }, token),
	};
}

/**
 * Serves the agent host's command requests with the window's {@link ICommandService},
 * so command activation, errors and results match `vscode.commands.executeCommand`.
 */
export class AgentHostClientCommandsChannel implements IServerChannel {

	constructor(
		@ICommandService private readonly _commandService: ICommandService,
	) { }

	listen<T>(_ctx: unknown, event: string): Event<T> {
		throw new Error(`No event '${event}' on AgentHostClientCommandsChannel`);
	}

	async call<T>(_ctx: unknown, command: string, arg?: { command: string; args: unknown[] }, cancellationToken?: CancellationToken): Promise<T> {
		if (cancellationToken?.isCancellationRequested) {
			throw new CancellationError();
		}
		switch (command) {
			case 'list':
				return [...CommandsRegistry.getCommands().keys()] as T;
			case 'execute':
				if (!arg || typeof arg.command !== 'string' || !Array.isArray(arg.args)) {
					throw new Error('Invalid command execution request');
				}
				// `ICommandService.executeCommand` does not accept a CancellationToken, so
				// cancellation prevents dispatch when already cancelled and cancels waiting
				// for the IPC reply, rather than aborting an already-dispatched command.
				return toSerializableResult(await this._commandService.executeCommand(arg.command, ...arg.args)) as T;
		}
		throw new Error(`Call '${command}' not found on AgentHostClientCommandsChannel`);
	}
}

/**
 * Commands may return live objects such as editor panes. Because the command has
 * already executed by this point, returning `null` matches the extension host RPC
 * protocol (`safeStringify`) rather than throwing an error that could invite a
 * duplicate retry.
 */
function toSerializableResult(result: unknown): unknown {
	let json: string | undefined;
	try {
		json = JSON.stringify(result);
	} catch {
		return null;
	}
	return json === undefined ? undefined : JSON.parse(json);
}
