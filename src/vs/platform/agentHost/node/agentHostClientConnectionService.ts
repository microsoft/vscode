/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, type Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import type { URI } from '../../../base/common/uri.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import type { IAgentHostMcpAuthenticationRequest, IAgentHostWorkspaceTrustRequest } from '../common/agentHostExtensionProtocol.js';
import { AgentHostClientConnectionKind } from '../common/agentHostTelemetry.js';
import type { AutomationDefinition } from '../common/state/protocol/channels-automation/state.js';

export const AGENT_HOST_CLIENT_CONNECTION_HISTORY_RETENTION = 30_000 * 10;

/** The ways other devices connect when this computer is shared through Remote Connections. */
const remoteDeviceConnectionKinds: ReadonlySet<AgentHostClientConnectionKind> = new Set([
	AgentHostClientConnectionKind.MissionControl,
	AgentHostClientConnectionKind.DevTunnel,
]);

export interface IAgentHostClientConnectionCounts {
	readonly connectedClientCount: number;
	readonly connectedTransportCount: number;
	readonly clientTransportCount: number;
}

export interface IAgentHostConnectedClient {
	readonly clientId: string;
	readonly connectionKind: AgentHostClientConnectionKind;
	/** The machine the client reports, if it reports one, so that clients on the same device count once. */
	readonly machineId?: string;
}

export interface IAgentHostClientConnectionSource {
	/** Fires when a transport of a client connects or disconnects. */
	readonly onDidChangeConnectedClients?: Event<void>;
	/** The live transports of connected clients, one entry per transport. */
	getConnectedClients?(): readonly IAgentHostConnectedClient[];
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
	/** Whether the connected client is limited to this host's relay workspace grants. */
	usesRelayWorkspaceGrants?(clientId: string): boolean;
	/** Why an Automation authored by a relay client may no longer run under the current relay grants, if it may not. */
	getRelayAutomationRejection?(definition: AutomationDefinition): Promise<string | undefined>;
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
	/** Fires with {@link getRemoteDeviceCount} when it changes. */
	readonly onDidChangeRemoteDeviceCount: Event<number>;
	/**
	 * The number of other devices connected through a GitHub environment or a Dev Tunnel. Clients that report the same
	 * machine count once; other clients count once each.
	 */
	getRemoteDeviceCount(): number;
	requestWorkspaceTrust(clientId: string, request: IAgentHostWorkspaceTrustRequest): Promise<boolean>;
	/** Requests silent MCP authentication, stopping at the first successful source. */
	requestMcpAuthentication(request: IAgentHostMcpAuthenticationRequest): Promise<boolean>;
	/**
	 * The folders on this host that the connected client recently used, most recent first. Empty when the client is not
	 * connected or doesn't report them.
	 */
	listRecentFolders(clientId: string): Promise<readonly URI[]>;
	/** Whether any source limits the connected client to relay workspace grants. */
	usesRelayWorkspaceGrants(clientId: string): boolean;
	/**
	 * Why an Automation authored by a relay client may no longer run, from the first attached relay that rejects it.
	 * Undefined when no relay is attached, so turning off remote management leaves existing schedules running.
	 */
	getRelayAutomationRejection(definition: AutomationDefinition): Promise<string | undefined>;
}

export class AgentHostClientConnectionService extends Disposable implements IAgentHostClientConnectionService {
	declare readonly _serviceBrand: undefined;
	private readonly _sources = new Set<IAgentHostClientConnectionSource>();
	private readonly _sourceListeners = this._register(new DisposableMap<IAgentHostClientConnectionSource>());
	private readonly _onDidChangeRemoteDeviceCount = this._register(new Emitter<number>());
	readonly onDidChangeRemoteDeviceCount = this._onDidChangeRemoteDeviceCount.event;
	private _remoteDeviceCount = 0;

	constructor() {
		super();
		this._register(toDisposable(() => this._sources.clear()));
	}

	registerSource(source: IAgentHostClientConnectionSource): IDisposable {
		if (this._sources.has(source)) {
			throw new Error('Agent Host client connection source is already registered');
		}
		this._sources.add(source);
		if (source.onDidChangeConnectedClients) {
			this._sourceListeners.set(source, source.onDidChangeConnectedClients(() => this._updateRemoteDeviceCount()));
		}
		this._updateRemoteDeviceCount();
		return toDisposable(() => {
			if (this._sources.delete(source)) {
				this._sourceListeners.deleteAndDispose(source);
				this._updateRemoteDeviceCount();
			}
		});
	}

	getRemoteDeviceCount(): number {
		// A client can report its machine on only some of its transports, e.g. after turning telemetry off.
		const machineByClient = new Map<string, string | undefined>();
		for (const source of this._sources) {
			for (const client of source.getConnectedClients?.() ?? []) {
				if (remoteDeviceConnectionKinds.has(client.connectionKind)) {
					machineByClient.set(client.clientId, machineByClient.get(client.clientId) ?? client.machineId);
				}
			}
		}
		const devices = new Set<string>();
		for (const [clientId, machineId] of machineByClient) {
			devices.add(machineId ? `machine:${machineId}` : `client:${clientId}`);
		}
		return devices.size;
	}

	private _updateRemoteDeviceCount(): void {
		const count = this.getRemoteDeviceCount();
		if (count !== this._remoteDeviceCount) {
			this._remoteDeviceCount = count;
			this._onDidChangeRemoteDeviceCount.fire(count);
		}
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

	usesRelayWorkspaceGrants(clientId: string): boolean {
		return [...this._sources].some(source => source.usesRelayWorkspaceGrants?.(clientId) === true);
	}

	async getRelayAutomationRejection(definition: AutomationDefinition): Promise<string | undefined> {
		for (const source of [...this._sources]) {
			const rejection = await source.getRelayAutomationRejection?.(definition);
			if (rejection) {
				return rejection;
			}
		}
		return undefined;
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
