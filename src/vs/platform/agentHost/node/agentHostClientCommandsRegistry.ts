/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IAgentHostClientCommandsConnection } from '../common/agentHostClientCommandsChannel.js';

export const IAgentHostClientCommandsRegistry = createDecorator<IAgentHostClientCommandsRegistry>('agentHostClientCommandsRegistry');

/**
 * Tracks the connected windows whose commands this host can run, keyed by AHP client id.
 * Only the local utility-process host has an IPC path back to its windows.
 */
export interface IAgentHostClientCommandsRegistry {
	readonly _serviceBrand: undefined;
	/** Whether this host can reach any window's commands at all. */
	readonly isAvailable: boolean;
	register(clientId: string, connection: IAgentHostClientCommandsConnection): IDisposable;
	get(clientId: string): IAgentHostClientCommandsConnection | undefined;
}

export class AgentHostClientCommandsRegistry implements IAgentHostClientCommandsRegistry {
	declare readonly _serviceBrand: undefined;

	private readonly _connections = new Map<string, IAgentHostClientCommandsConnection>();

	constructor(readonly isAvailable: boolean) { }

	register(clientId: string, connection: IAgentHostClientCommandsConnection): IDisposable {
		if (!this.isAvailable) {
			throw new Error('This agent host cannot reach client commands');
		}
		this._connections.set(clientId, connection);
		return toDisposable(() => {
			if (this._connections.get(clientId) === connection) {
				this._connections.delete(clientId);
			}
		});
	}

	get(clientId: string): IAgentHostClientCommandsConnection | undefined {
		return this._connections.get(clientId);
	}
}
