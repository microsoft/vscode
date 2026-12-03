/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import type { URI } from '../../../base/common/uri.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import type { IAgentHostMcpAuthenticationRequest, IAgentHostWorkspaceTrustRequest } from '../common/agentHostExtensionProtocol.js';

export const AGENT_HOST_CLIENT_CONNECTION_HISTORY_RETENTION = 30_000 * 10;

export interface IAgentHostClientConnectionCounts {
	readonly connectedClientCount: number;
	readonly connectedTransportCount: number;
	readonly clientTransportCount: number;
}

export interface IAgentHostClientConnectionSource {
	hasSeenClient(clientId: string): boolean;
	isClientConnected(clientId: string): boolean;
	/** Whether an active connection is local and uses the server's MessagePort transport. */
	isLocalClient(clientId: string): boolean;
	/** Compatibility addressing for a positively identified legacy VS Code connection. */
	usesLegacySessionUris?(clientId: string): boolean;
	/** Whether a positively identified VS Code connection lacks opaque chat URI support (`vscode.ahpChatUris`). */
	usesLegacyChatUris(clientId: string): boolean;
	getConnectedClientTransportCounts(): ReadonlyMap<string, number>;
	requestWorkspaceTrust(clientId: string, request: IAgentHostWorkspaceTrustRequest): Promise<boolean>;
	/** Requests silent MCP authentication from connected clients. */
	requestMcpAuthentication(request: IAgentHostMcpAuthenticationRequest): Promise<boolean>;
	/** The folders on this host that the client recently used, most recent first; none when it doesn't report them. */
	listRecentFolders?(clientId: string): Promise<readonly URI[]>;
}

export const IAgentHostClientConnectionService = createDecorator<IAgentHostClientConnectionService>('agentHostClientConnectionService');

export interface IAgentHostClientConnectionService {
	readonly _serviceBrand: undefined;
	registerSource(source: IAgentHostClientConnectionSource): IDisposable;
	hasSeenClient(clientId: string): boolean;
	isClientConnected(clientId: string): boolean;
	/** Whether any source has an active local MessagePort connection for this client. */
	isLocalClient(clientId: string): boolean;
	usesLegacySessionUris(clientId: string): boolean;
	usesLegacyChatUris(clientId: string): boolean;
	getConnectionCounts(clientId: string): IAgentHostClientConnectionCounts;
	/** The number of distinct clients connected through any source. */
	getConnectedClientCount(): number;
	requestWorkspaceTrust(clientId: string, request: IAgentHostWorkspaceTrustRequest): Promise<boolean>;
	/** Requests silent MCP authentication, stopping at the first successful source. */
	requestMcpAuthentication(request: IAgentHostMcpAuthenticationRequest): Promise<boolean>;
	/**
	 * The folders on this host that the connected client recently used, most recent first. Empty when the client is not
	 * connected or doesn't report them.
	 */
	listRecentFolders(clientId: string): Promise<readonly URI[]>;
}

export class AgentHostClientConnectionService extends Disposable implements IAgentHostClientConnectionService {
	declare readonly _serviceBrand: undefined;
	private readonly _sources = new Set<IAgentHostClientConnectionSource>();

	constructor() {
		super();
		this._register(toDisposable(() => this._sources.clear()));
	}

	registerSource(source: IAgentHostClientConnectionSource): IDisposable {
		if (this._sources.has(source)) {
			throw new Error('Agent Host client connection source is already registered');
		}
		this._sources.add(source);
		return toDisposable(() => this._sources.delete(source));
	}

	hasSeenClient(clientId: string): boolean {
		for (const source of this._sources) {
			if (source.hasSeenClient(clientId)) {
				return true;
			}
		}
		return false;
	}

	isClientConnected(clientId: string): boolean {
		for (const source of this._sources) {
			if (source.isClientConnected(clientId)) {
				return true;
			}
		}
		return false;
	}

	isLocalClient(clientId: string): boolean {
		for (const source of this._sources) {
			if (source.isLocalClient(clientId)) {
				return true;
			}
		}
		return false;
	}

	getConnectedClientCount(): number {
		const connectedClients = new Set<string>();
		for (const source of this._sources) {
			for (const connectedClientId of source.getConnectedClientTransportCounts().keys()) {
				connectedClients.add(connectedClientId);
			}
		}
		return connectedClients.size;
	}

	getConnectionCounts(clientId: string): IAgentHostClientConnectionCounts {
		const connectedClients = new Set<string>();
		let connectedTransportCount = 0;
		let clientTransportCount = 0;
		for (const source of this._sources) {
			for (const [connectedClientId, transportCount] of source.getConnectedClientTransportCounts()) {
				connectedClients.add(connectedClientId);
				connectedTransportCount += transportCount;
				if (connectedClientId === clientId) {
					clientTransportCount += transportCount;
				}
			}
		}
		return {
			connectedClientCount: connectedClients.size,
			connectedTransportCount,
			clientTransportCount,
		};
	}

	usesLegacySessionUris(clientId: string): boolean {
		return [...this._sources].some(source => source.usesLegacySessionUris?.(clientId) === true);
	}

	usesLegacyChatUris(clientId: string): boolean {
		return [...this._sources].some(source => source.usesLegacyChatUris(clientId));
	}

	async requestMcpAuthentication(request: IAgentHostMcpAuthenticationRequest): Promise<boolean> {
		for (const source of this._sources) {
			if (await source.requestMcpAuthentication(request)) {
				return true;
			}
		}
		return false;
	}

	requestWorkspaceTrust(clientId: string, request: IAgentHostWorkspaceTrustRequest): Promise<boolean> {
		for (const source of this._sources) {
			if (source.isClientConnected(clientId)) {
				return source.requestWorkspaceTrust(clientId, request);
			}
		}
		return Promise.reject(new Error(`Cannot request workspace trust because client ${clientId} is not connected.`));
	}

	async listRecentFolders(clientId: string): Promise<readonly URI[]> {
		for (const source of this._sources) {
			if (source.isClientConnected(clientId)) {
				return await source.listRecentFolders?.(clientId) ?? [];
			}
		}
		return [];
	}
}
