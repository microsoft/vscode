/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import type { VSBuffer } from '../../../../base/common/buffer.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ChannelClient, ChannelServer, ProxyChannel, type IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { LoadEstimator } from '../../../../base/parts/ipc/common/ipc.net.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../base/test/common/virtualScheduling/index.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { IConfigurationService } from '../../../configuration/common/configuration.js';
import { IDefaultAccountService } from '../../../defaultAccount/common/defaultAccount.js';
import { IEnvironmentService } from '../../../environment/common/environment.js';
import { ILabelService } from '../../../label/common/label.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { NullTelemetryService, NullTelemetryServiceShape } from '../../../telemetry/common/telemetryUtils.js';
import { IConfirmation, IDialogService } from '../../../dialogs/common/dialogs.js';
import { INotificationService, Severity, type INotification, type INotificationHandle } from '../../../notification/common/notification.js';
import { TestNotificationService } from '../../../notification/test/common/testNotificationService.js';
import { IProductService } from '../../../product/common/productService.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../workspace/common/workspaceTrust.js';
import { IAssignmentService } from '../../../assignment/common/assignment.js';

import { ISharedProcessService } from '../../../ipc/electron-browser/services.js';
import { IQuickInputService } from '../../../quickinput/common/quickInput.js';
import { addSSHRemoteAgentHostEntry, getEntryAddress, IRemoteAgentHostService, readSSHRemoteAgentHostEntries, RemoteAgentHostAutoConnectSettingId, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId, RemoteAgentHostsSettingId, removeSSHRemoteAgentHostEntry, type IRawRemoteAgentHostEntry, type IRemoteAgentHostConnectionFactory, type IRemoteAgentHostConnectionInfo, type IRemoteAgentHostEntry } from '../../common/remoteAgentHostService.js';
import type { IAgentConnection } from '../../common/agentService.js';
import { AHP_UNSUPPORTED_PROTOCOL_VERSION, JsonRpcErrorCodes, ProtocolError, ReconnectResultType, isJsonRpcRequest, type JsonRpcRequest, type ProtocolMessage } from '../../common/state/sessionProtocol.js';
import { IRemoteAgentHostLocationPreferenceChange, IRemoteAgentHostLocationPreferenceService, type RemoteAgentHostLocationPreference } from '../../common/remoteAgentHostLocationPreference.js';
import { ISSHHostKeyTrustService } from '../../common/sshHostKeyTrust.js';
import { SSHHostKeyTrustService } from '../../browser/sshHostKeyTrustService.js';
import { InMemoryStorageService, IStorageService } from '../../../storage/common/storage.js';
import {
	SSHAuthMethod,
	SSHAuthenticationFailedError,
	SSHConnectFailureCode,
	SSH_REMOTE_AGENT_HOST_CHANNEL,
	computeSSHConnectionKey,
	encodeSSHConnectFailureCode,
	setSSHConnectFailureCode,
	type ISSHAgentHostConfig,
	type ISSHConnectProgress,
	type ISSHConnectResult,
	type ISSHEndpointCandidate,
	type ISSHEndpointSelection,
	type ISSHEndpointSelectionRequest,
	type ISSHHostKeyVerificationRequest,
	type ISSHHostKeysAnnouncement,
	type ISSHKeyboardInteractiveRequest,
	type ISSHResolvedConfig,
	type ISSHRemoteAgentHostMainService,
} from '../../common/sshRemoteAgentHost.js';
import type { IRelayMessage } from '../../common/relayTransport.js';
import { PROTOCOL_VERSION } from '../../common/state/protocol/version/registry.js';
import { ISSHRelayClientFactory, SSHRelayClientFactory, SSHRemoteAgentHostService } from '../../electron-browser/sshRemoteAgentHostServiceImpl.js';
import { AgentHostProtocolClient } from '../../browser/agentHostProtocolClient.js';
import { EditorWindowRemoteAgentHostService } from '../../browser/remoteAgentHostServiceImpl.js';
import { IAgentHostResourceService } from '../../common/agentHostResourceService.js';
import { AgentHostTransportFailureReason, type IProtocolTransport } from '../../common/state/sessionTransport.js';

/**
 * In-renderer mock of the shared-process SSH service. Exposes the same
 * surface that the renderer accesses through ProxyChannel, plus a small
 * test API to drive close events and inspect calls.
 */
class MockSSHMainService {
	private readonly _onDidChangeConnections = new Emitter<void>();
	readonly onDidChangeConnections = this._onDidChangeConnections.event;

	private readonly _onDidCloseConnection = new Emitter<string>();
	readonly onDidCloseConnection = this._onDidCloseConnection.event;

	private readonly _onDidReportConnectProgress = new Emitter<{ connectionKey: string; message: string }>();
	readonly onDidReportConnectProgress = this._onDidReportConnectProgress.event;

	private readonly _onDidRelayMessage = new Emitter<IRelayMessage>();
	readonly onDidRelayMessage = this._onDidRelayMessage.event;

	private readonly _onDidRelayActivity = new Emitter<string>();
	readonly onDidRelayActivity = this._onDidRelayActivity.event;

	private readonly _onDidRelayClose = new Emitter<string>();
	readonly onDidRelayClose = this._onDidRelayClose.event;

	private readonly _onDidRequestKeyboardInteractive = new Emitter<ISSHKeyboardInteractiveRequest>();
	readonly onDidRequestKeyboardInteractive = this._onDidRequestKeyboardInteractive.event;

	private readonly _onDidCancelKeyboardInteractive = new Emitter<string>();
	readonly onDidCancelKeyboardInteractive = this._onDidCancelKeyboardInteractive.event;

	readonly kbiResponses: Array<{ requestId: string; responses: ReadonlyArray<string> | undefined }> = [];

	async respondKeyboardInteractive(requestId: string, responses?: ReadonlyArray<string>): Promise<void> {
		this.kbiResponses.push({ requestId, responses });
	}

	private readonly _onDidRequestEndpointSelection = new Emitter<ISSHEndpointSelectionRequest>();
	readonly onDidRequestEndpointSelection = this._onDidRequestEndpointSelection.event;

	private readonly _onDidCancelEndpointSelection = new Emitter<string>();
	readonly onDidCancelEndpointSelection = this._onDidCancelEndpointSelection.event;

	private readonly _onDidRequestHostKeyVerification = new Emitter<ISSHHostKeyVerificationRequest>();
	readonly onDidRequestHostKeyVerification = this._onDidRequestHostKeyVerification.event;

	private readonly _onDidCancelHostKeyVerification = new Emitter<string>();
	readonly onDidCancelHostKeyVerification = this._onDidCancelHostKeyVerification.event;

	private readonly _onDidAnnounceHostKeys = new Emitter<ISSHHostKeysAnnouncement>();
	readonly onDidAnnounceHostKeys = this._onDidAnnounceHostKeys.event;

	readonly hostKeyResponses: Array<{ requestId: string; trusted: boolean }> = [];
	private readonly _hostKeyResponseWaiters: DeferredPromise<void>[] = [];

	async respondHostKeyVerification(requestId: string, trusted: boolean): Promise<void> {
		this.hostKeyResponses.push({ requestId, trusted });
		this._hostKeyResponseWaiters.splice(0).forEach(waiter => waiter.complete());
	}

	/** Test helper: fire a host key verification request as the shared process would. */
	fireHostKeyVerificationRequest(request: ISSHHostKeyVerificationRequest): void {
		this._onDidRequestHostKeyVerification.fire(request);
	}

	/** Test helper: cancel a host key verification as the shared process would. */
	fireHostKeyVerificationCancel(requestId: string): void {
		this._onDidCancelHostKeyVerification.fire(requestId);
	}

	/** Test helper: fire a host key announcement as the shared process would. */
	fireHostKeysAnnouncement(announcement: ISSHHostKeysAnnouncement): void {
		this._onDidAnnounceHostKeys.fire(announcement);
	}

	/** Test helper: resolves once {@link respondHostKeyVerification} is next called. */
	waitForHostKeyResponse(): Promise<void> {
		const deferred = new DeferredPromise<void>();
		this._hostKeyResponseWaiters.push(deferred);
		return deferred.p;
	}

	readonly endpointSelectionResponses: Array<{ requestId: string; selection: ISSHEndpointSelection | undefined }> = [];
	private readonly _endpointSelectionResponseWaiters: DeferredPromise<void>[] = [];

	/** Test helper: fire an endpoint-selection request as the main process would. */
	fireEndpointSelectionRequest(request: ISSHEndpointSelectionRequest): void {
		this._onDidRequestEndpointSelection.fire(request);
	}

	/** Test helper: fire an endpoint-selection cancellation as the main process would. */
	fireEndpointSelectionCancel(requestId: string): void {
		this._onDidCancelEndpointSelection.fire(requestId);
	}

	/** Test helper: resolves once {@link respondEndpointSelection} is next called. */
	waitForEndpointSelectionResponse(): Promise<void> {
		const deferred = new DeferredPromise<void>();
		this._endpointSelectionResponseWaiters.push(deferred);
		return deferred.p;
	}

	async respondEndpointSelection(requestId: string, selection: ISSHEndpointSelection | undefined): Promise<void> {
		this.endpointSelectionResponses.push({ requestId, selection });
		this._endpointSelectionResponseWaiters.splice(0).forEach(d => d.complete());
	}

	readonly disconnectCalls: string[] = [];
	readonly releaseRelayCalls: string[] = [];
	readonly connectCalls: ISSHAgentHostConfig[] = [];
	readonly expectedConnectionIds: Array<string | undefined> = [];
	readonly reconnectCalls: Array<{ sshConfigHost: string; name: string; remoteAgentHostCommand?: string; agentForward?: boolean; userInitiated?: boolean; preferredAgentLocation?: RemoteAgentHostLocationPreference }> = [];
	private _nextConnectionId = 1;

	connectResult: Partial<ISSHConnectResult> | undefined;

	async connect(config: ISSHAgentHostConfig, expectedConnectionId?: string): Promise<ISSHConnectResult> {
		this.connectCalls.push(config);
		this.expectedConnectionIds.push(expectedConnectionId);
		const connectionId = this.connectResult?.connectionId ?? `conn-${this._nextConnectionId++}`;
		return {
			connectionId,
			address: this.connectResult?.address ?? `ssh:${config.host}`,
			name: config.name,
			connectionToken: 'test-token',
			config: { host: config.host, username: config.username, authMethod: config.authMethod, name: config.name, sshConfigHost: config.sshConfigHost },
			sshConfigHost: config.sshConfigHost,
			serverType: this.connectResult?.serverType,
			instanceId: this.connectResult?.instanceId,
			primary: this.connectResult?.primary,
			lifecycle: this.connectResult?.lifecycle,
		};
	}

	async reconnect(sshConfigHost: string, name: string, remoteAgentHostCommand?: string, agentForward?: boolean, userInitiated?: boolean, preferredAgentLocation?: RemoteAgentHostLocationPreference, _expectedConnectionId?: string): Promise<ISSHConnectResult> {
		this.reconnectCalls.push({ sshConfigHost, name, remoteAgentHostCommand, agentForward, userInitiated, preferredAgentLocation });
		return {
			connectionId: this.connectResult?.connectionId ?? `conn-${this._nextConnectionId++}`,
			address: this.connectResult?.address ?? `ssh:${sshConfigHost}`,
			name,
			connectionToken: 'test-token',
			config: { host: sshConfigHost, username: 'u', authMethod: SSHAuthMethod.Agent, name, sshConfigHost },
			sshConfigHost,
			serverType: this.connectResult?.serverType,
			instanceId: this.connectResult?.instanceId,
			primary: this.connectResult?.primary,
			lifecycle: this.connectResult?.lifecycle,
		};
	}

	async relaySend(_connectionId: string, _message: string): Promise<void> { /* no-op */ }
	async releaseRelay(connectionId: string): Promise<void> {
		this.releaseRelayCalls.push(connectionId);
	}

	async disconnect(connectionId: string): Promise<void> {
		this.disconnectCalls.push(connectionId);
	}

	async listSSHConfigHosts(): Promise<string[]> { return []; }
	async ensureUserSSHConfig(): Promise<URI> { return URI.file('/tmp/ssh-config'); }
	async listSSHConfigFiles(): Promise<URI[]> { return [URI.file('/tmp/ssh-config')]; }
	async resolveSSHConfig(_host: string): Promise<ISSHResolvedConfig> {
		return { hostname: '', user: undefined, port: 22, identityFile: [], identityAgent: undefined, forwardAgent: false, userKnownHostsFiles: [], globalKnownHostsFiles: [], strictHostKeyChecking: undefined };
	}

	dispose(): void {
		this._onDidChangeConnections.dispose();
		this._onDidCloseConnection.dispose();
		this._onDidReportConnectProgress.dispose();
		this._onDidRelayMessage.dispose();
		this._onDidRelayActivity.dispose();
		this._onDidRelayClose.dispose();
		this._onDidRequestKeyboardInteractive.dispose();
		this._onDidCancelKeyboardInteractive.dispose();
		this._onDidRequestEndpointSelection.dispose();
		this._onDidCancelEndpointSelection.dispose();
		this._onDidRequestHostKeyVerification.dispose();
		this._onDidCancelHostKeyVerification.dispose();
		this._onDidAnnounceHostKeys.dispose();
	}
}

class SSHLifecycleProtocolTransport extends Disposable implements IProtocolTransport {
	private readonly _onMessage = this._register(new Emitter<ProtocolMessage>());
	readonly onMessage = this._onMessage.event;

	private readonly _onClose = this._register(new Emitter<void>());
	readonly onClose = this._onClose.event;

	private readonly _initializeRequest = new DeferredPromise<JsonRpcRequest>();

	constructor(
		private readonly _connectionId: string,
		private readonly _initializedRelays: Set<string>,
	) {
		super();
	}

	send(message: ProtocolMessage): void {
		if (isJsonRpcRequest(message) && message.method === 'initialize') {
			void this._initializeRequest.complete(message);
		}
	}

	async completeInitialize(): Promise<void> {
		const initialize = await this._initializeRequest.p;
		if (this._initializedRelays.has(this._connectionId)) {
			this._onMessage.fire({
				jsonrpc: '2.0',
				id: initialize.id,
				error: { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not found: initialize' },
			});
			return;
		}
		this._initializedRelays.add(this._connectionId);
		this._onMessage.fire({
			jsonrpc: '2.0',
			id: initialize.id,
			result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] },
		});
	}
}

class LifecycleSSHMainService extends Disposable implements ISSHRemoteAgentHostMainService {
	declare readonly _serviceBrand: undefined;

	readonly onDidChangeConnections = Event.None;
	readonly onDidCloseConnection = Event.None;
	readonly onDidReportConnectProgress: Event<ISSHConnectProgress> = Event.None;
	private readonly _onDidRelayMessage = this._register(new Emitter<IRelayMessage>());
	readonly onDidRelayMessage = this._onDidRelayMessage.event;
	readonly onDidRelayActivity = Event.None;
	private readonly _onDidRelayClose = this._register(new Emitter<string>());
	readonly onDidRelayClose = this._onDidRelayClose.event;
	private readonly _onDidReconnect = this._register(new Emitter<void>());
	readonly onDidReconnect = this._onDidReconnect.event;
	private readonly _onDidInitializeRelay = this._register(new Emitter<string>());
	readonly onDidInitializeRelay = this._onDidInitializeRelay.event;
	private readonly _onDidReleaseRelay = this._register(new Emitter<string>());
	readonly onDidReleaseRelay = this._onDidReleaseRelay.event;
	readonly onDidRequestKeyboardInteractive = Event.None;
	readonly onDidCancelKeyboardInteractive = Event.None;
	readonly onDidRequestEndpointSelection = Event.None;
	readonly onDidCancelEndpointSelection = Event.None;
	readonly onDidRequestHostKeyVerification = Event.None;
	readonly onDidCancelHostKeyVerification = Event.None;
	readonly onDidAnnounceHostKeys = Event.None;

	readonly initializedRelays = new Set<string>();
	readonly forwardingRequests: Array<boolean | undefined> = [];
	readonly connectCalls: Array<{ config: ISSHAgentHostConfig; expectedConnectionId: string | undefined }> = [];
	readonly reconnectCalls: Array<{ sshConfigHost: string; preferredAgentLocation: RemoteAgentHostLocationPreference | undefined; expectedConnectionId: string | undefined }> = [];
	readonly disconnectCalls: string[] = [];
	readonly releaseRelayCalls: string[] = [];
	readonly activeRelayIds = new Set<string>();
	relayGeneration = 0;
	sessionStartCount = 0;
	sessionCloseCount = 0;
	selectedEndpoint: string | undefined;
	nextConnectError: Error | undefined;
	nextReconnectError: Error | undefined;

	async connect(config: ISSHAgentHostConfig, expectedConnectionId?: string): Promise<ISSHConnectResult> {
		this.connectCalls.push({ config, expectedConnectionId });
		const error = this.nextConnectError;
		this.nextConnectError = undefined;
		if (error) {
			throw error;
		}
		this.relayGeneration++;
		return this._acquireRelay(config, config.sshConfigHost);
	}

	async reconnect(sshConfigHost: string, name: string, _remoteAgentHostCommand?: string, agentForward?: boolean, _userInitiated?: boolean, preferredAgentLocation?: RemoteAgentHostLocationPreference, expectedConnectionId?: string): Promise<ISSHConnectResult> {
		this.reconnectCalls.push({ sshConfigHost, preferredAgentLocation, expectedConnectionId });
		this.forwardingRequests.push(agentForward);
		this._onDidReconnect.fire();
		const error = this.nextReconnectError;
		this.nextReconnectError = undefined;
		if (error) {
			throw error;
		}
		this.relayGeneration++;
		return this._acquireRelay({ host: 'remote.example', username: 'user', authMethod: SSHAuthMethod.Agent, name, sshConfigHost }, sshConfigHost);
	}

	async disconnect(connectionId: string): Promise<void> {
		this.disconnectCalls.push(connectionId);
	}

	async relaySend(connectionId: string, message: string): Promise<void> {
		const request = JSON.parse(message) as { readonly id?: number; readonly method?: string };
		if ((request.method !== 'initialize' && request.method !== 'reconnect') || typeof request.id !== 'number') {
			return;
		}
		if (this.initializedRelays.has(connectionId)) {
			this._onDidRelayMessage.fire({
				connectionId,
				data: JSON.stringify({
					jsonrpc: '2.0',
					id: request.id,
					error: { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not found: initialize' },
				}),
			});
			return;
		}
		this.initializedRelays.add(connectionId);
		this._onDidInitializeRelay.fire(connectionId);
		this._onDidRelayMessage.fire({
			connectionId,
			data: JSON.stringify({
				jsonrpc: '2.0',
				id: request.id,
				result: request.method === 'reconnect'
					? { type: ReconnectResultType.Replay, actions: [], missing: [] }
					: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] },
			}),
		});
	}
	async releaseRelay(connectionId: string): Promise<void> {
		this.releaseRelayCalls.push(connectionId);
		if (this.activeRelayIds.delete(connectionId) && this.activeRelayIds.size === 0) {
			this.sessionCloseCount++;
			this.selectedEndpoint = undefined;
		}
		this._onDidReleaseRelay.fire(connectionId);
	}
	fireRelayClose(connectionId: string): void {
		this._onDidRelayClose.fire(connectionId);
	}
	async respondKeyboardInteractive(_requestId: string, _responses?: ReadonlyArray<string>): Promise<void> { }
	async respondEndpointSelection(_requestId: string, _selection: ISSHEndpointSelection | undefined): Promise<void> { }
	async respondHostKeyVerification(_requestId: string, _trusted: boolean): Promise<void> { }
	async listSSHConfigHosts(): Promise<string[]> { return []; }
	async ensureUserSSHConfig(): Promise<URI> { return URI.file('/tmp/ssh-config'); }
	async listSSHConfigFiles(): Promise<URI[]> { return []; }
	async resolveSSHConfig(_host: string): Promise<ISSHResolvedConfig> {
		return { hostname: 'remote.example', user: 'user', port: 22, identityFile: [], identityAgent: undefined, forwardAgent: false, userKnownHostsFiles: [], globalKnownHostsFiles: [], strictHostKeyChecking: undefined };
	}

	private _result(config: ISSHAgentHostConfig, sshConfigHost: string | undefined): ISSHConnectResult {
		return {
			connectionId: `${computeSSHConnectionKey(config)}:${this.relayGeneration}`,
			address: computeSSHConnectionKey(config),
			name: config.name,
			connectionToken: 'token',
			config,
			sshConfigHost,
			serverType: 'editor',
			instanceId: 'editor-7',
			primary: true,
			lifecycle: 'managed',
		};
	}

	private _acquireRelay(config: ISSHAgentHostConfig, sshConfigHost: string | undefined): ISSHConnectResult {
		if (this.activeRelayIds.size === 0) {
			this.sessionStartCount++;
			this.selectedEndpoint = 'editor-7';
		}
		const result = this._result(config, sshConfigHost);
		this.activeRelayIds.add(result.connectionId);
		return result;
	}
}

/** Adapt a mock service object to the IChannel surface ProxyChannel expects. */
function asChannel(target: object): IChannel {
	return {
		call: async <T>(method: string, args?: unknown): Promise<T> => {
			const fn = (target as Record<string, unknown>)[method];
			if (typeof fn !== 'function') {
				throw new Error(`MockChannel: no method ${method}`);
			}
			return (fn as (...a: unknown[]) => Promise<T>).apply(target, (args as unknown[]) ?? []);
		},
		listen: <T>(event: string): Event<T> => {
			const ev = (target as Record<string, unknown>)[event];
			if (typeof ev !== 'function') {
				throw new Error(`MockChannel: no event ${event}`);
			}
			return ev as Event<T>;
		},
	};
}

/** Drives registered connection factories like RemoteAgentHostService. */
class MockRemoteAgentHostService extends Disposable {
	readonly added: Array<{ address: string; status?: RemoteAgentHostConnectionStatus; transport?: IDisposable }> = [];
	private readonly _entries = new Map<string, { transport?: IDisposable; client: { dispose?: () => void }; status: RemoteAgentHostConnectionStatus }>();
	private readonly _onDidChangeConnections = this._register(new Emitter<void>());
	readonly onDidChangeConnections = this._onDidChangeConnections.event;
	private readonly _connectionWaits = new Map<string, DeferredPromise<IRemoteAgentHostConnectionInfo>>();
	private readonly _factories = new Map<RemoteAgentHostEntryType, IRemoteAgentHostConnectionFactory>();
	private readonly _pendingConnections = new Set<string>();

	get connections(): readonly IRemoteAgentHostConnectionInfo[] {
		return [...this._entries].map(([address, entry]) => ({
			address,
			name: address,
			clientId: 'mock',
			defaultDirectory: undefined,
			status: entry.status,
		}));
	}

	registerConnectionFactory(factory: IRemoteAgentHostConnectionFactory): IDisposable {
		this._factories.set(factory.kind, factory);
		return toDisposable(() => this._factories.delete(factory.kind));
	}

	getFactory(kind: RemoteAgentHostEntryType): IRemoteAgentHostConnectionFactory | undefined {
		return this._factories.get(kind);
	}

	reconnect(address: string, userInitiated = true): void {
		if (this._pendingConnections.has(address)) {
			return;
		}
		this._pendingConnections.add(address);
		void this._createAndConnect(address, userInitiated).finally(() => this._pendingConnections.delete(address));
	}

	async waitForConnection(address: string): Promise<IRemoteAgentHostConnectionInfo> {
		const existing = this.connections.find(connection => connection.address === address && RemoteAgentHostConnectionStatus.isConnected(connection.status));
		if (existing) {
			return existing;
		}
		let wait = this._connectionWaits.get(address);
		if (!wait) {
			wait = new DeferredPromise<IRemoteAgentHostConnectionInfo>();
			this._connectionWaits.set(address, wait);
		}
		return wait.p;
	}

	private async _createAndConnect(address: string, userInitiated: boolean): Promise<void> {
		const factory = this._factories.get(RemoteAgentHostEntryType.SSH);
		const entry = factory?.entries.get().find(candidate => candidate.connection.type === RemoteAgentHostEntryType.SSH && candidate.connection.address === address);
		if (!factory || !entry) {
			this._rejectConnectionWait(address, new Error(`No SSH entry found for ${address}.`));
			return;
		}

		const previous = this._entries.get(address);
		if (previous) {
			previous.client.dispose?.();
			this._entries.delete(address);
		}

		try {
			const created = await factory.createConnection(entry, { userInitiated });
			const added = { address, status: RemoteAgentHostConnectionStatus.connecting, transport: created.transportDisposable };
			this.added.push(added);
			const managed = { client: created.connection as { dispose?: () => void }, transport: created.transportDisposable, status: RemoteAgentHostConnectionStatus.connecting };
			this._entries.set(address, managed);
			this._onDidChangeConnections.fire();
			try {
				await created.connection.connect();
				managed.status = RemoteAgentHostConnectionStatus.connected;
				added.status = managed.status;
				this._resolveConnectionWait(address);
			} catch (err) {
				const incompatible = RemoteAgentHostConnectionStatus.fromConnectError(err, [PROTOCOL_VERSION]);
				if (incompatible) {
					managed.status = incompatible;
					added.status = managed.status;
				} else {
					this._entries.delete(address);
					managed.client.dispose?.();
					managed.transport?.dispose();
				}
				this._rejectConnectionWait(address, err);
			}
			this._onDidChangeConnections.fire();
		} catch (err) {
			this._rejectConnectionWait(address, err);
		}
	}

	private _resolveConnectionWait(address: string): void {
		const wait = this._connectionWaits.get(address);
		const connection = this.connections.find(candidate => candidate.address === address && RemoteAgentHostConnectionStatus.isConnected(candidate.status));
		if (wait && connection) {
			this._connectionWaits.delete(address);
			wait.complete(connection);
		}
	}

	private _rejectConnectionWait(address: string, err: unknown): void {
		const wait = this._connectionWaits.get(address);
		if (wait) {
			this._connectionWaits.delete(address);
			wait.error(err);
		}
	}

	/** Mirrors IRemoteAgentHostService.getConnection: returns the client only when the entry is connected. */
	getConnection(address: string): IAgentConnection | undefined {
		const entry = this._entries.get(address);
		return entry && RemoteAgentHostConnectionStatus.isConnected(entry.status) ? entry.client as unknown as IAgentConnection : undefined;
	}

	notifyConnectionClosed(_address: string): void {
		// no-op in tests — the defense-in-depth notification is exercised separately
	}

	/** Simulate user clicking "Remove Remote": disposes the per-entry store, which runs the transport disposable. */
	removeEntry(address: string): void {
		const e = this._entries.get(address);
		if (!e) {
			return;
		}
		this._entries.delete(address);
		e.client.dispose?.();
		e.transport?.dispose();
		this._onDidChangeConnections.fire();
	}

	override dispose(): void {
		// Dispose any still-registered entries (mirrors the per-entry store cleanup
		// done by the real RemoteAgentHostService when it itself is disposed).
		for (const [, e] of this._entries) {
			e.client.dispose?.();
			e.transport?.dispose();
		}
		this._entries.clear();
		for (const wait of this._connectionWaits.values()) {
			wait.error(new Error('Mock remote agent host service disposed.'));
		}
		this._connectionWaits.clear();
		super.dispose();
	}
}

class MockProtocolClient extends Disposable {
	readonly clientId = 'mock-protocol-client';
	readonly onDidClose = Event.None;
	readonly onDidAction = Event.None;
	readonly onDidNotification = Event.None;
	readonly connectDeferred = new DeferredPromise<void>();
	async connect(): Promise<void> { return this.connectDeferred.p; }
	registerOwned<T extends IDisposable>(d: T): T { return this._register(d); }
}

class TestConfigurationService {
	readonly onDidChangeConfiguration = Event.None;
	private _entries: readonly IRawRemoteAgentHostEntry[] = [];
	updateValueCalls = 0;

	constructor(private _remoteAgentHostsEnabled = true, private readonly _autoConnect = false) { }
	getValue(key?: string): unknown {
		if (key === RemoteAgentHostsEnabledSettingId) {
			return this._remoteAgentHostsEnabled;
		}
		if (key === RemoteAgentHostsSettingId) {
			return this._entries;
		}
		if (key === RemoteAgentHostAutoConnectSettingId) {
			return this._autoConnect;
		}
		return undefined;
	}
	inspect(): { userValue: readonly IRawRemoteAgentHostEntry[] } {
		return { userValue: this._entries };
	}
	async updateValue(_key: string, value: readonly IRawRemoteAgentHostEntry[]): Promise<void> {
		this.updateValueCalls++;
		this._entries = value;
	}
	setRawEntries(entries: readonly IRawRemoteAgentHostEntry[]): void {
		this._entries = entries;
	}
	get entries(): readonly IRawRemoteAgentHostEntry[] {
		return this._entries;
	}
	setRemoteAgentHostsEnabled(enabled: boolean): void { this._remoteAgentHostsEnabled = enabled; }
}

/** Captures every message passed to `info()` so tests can assert on the SSH failover notification. */
class CapturingNotificationService extends TestNotificationService {
	readonly infoMessages: string[] = [];
	readonly notifications: INotification[] = [];

	override info(message: string): INotificationHandle {
		this.infoMessages.push(message);
		return super.info(message);
	}

	override notify(notification: INotification): INotificationHandle {
		this.notifications.push(notification);
		return super.notify(notification);
	}
}

/** In-memory stand-in for {@link IRemoteAgentHostLocationPreferenceService}, keyed the same way as the real storage-backed implementation. */
class TestRemoteAgentHostLocationPreferenceService implements IRemoteAgentHostLocationPreferenceService {
	declare readonly _serviceBrand: undefined;

	private readonly _preferences = new Map<string, RemoteAgentHostLocationPreference>();

	private readonly _onDidChangePreference = new Emitter<IRemoteAgentHostLocationPreferenceChange>();
	readonly onDidChangePreference = this._onDidChangePreference.event;

	getPreference(hostKey: string): RemoteAgentHostLocationPreference | undefined {
		return this._preferences.get(hostKey);
	}

	setPreference(hostKey: string, preference: RemoteAgentHostLocationPreference): void {
		const previous = this._preferences.get(hostKey);
		this._preferences.set(hostKey, preference);
		this._onDidChangePreference.fire({ hostKey, previous });
	}

	readonly onDidChangeEditorBound = Event.None;
	isEditorBound(): boolean { return false; }
	setEditorBound(): void { }

	dispose(): void {
		this._onDidChangePreference.dispose();
	}
}

suite('SSHRemoteAgentHostService (renderer)', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let mainService: MockSSHMainService;
	let remoteAgentHostService: MockRemoteAgentHostService;
	let configurationService: TestConfigurationService;
	let notificationService: CapturingNotificationService;
	let createdClients: MockProtocolClient[];
	let waitForClient: (index: number) => Promise<MockProtocolClient>;
	let service: SSHRemoteAgentHostService;
	let instantiationService: TestInstantiationService;
	let quickInputServiceStub: Partial<IQuickInputService>;
	let locationPreferenceService: TestRemoteAgentHostLocationPreferenceService;
	let hostKeyTrustService: SSHHostKeyTrustService;
	let sshStorageService: InMemoryStorageService;

	setup(() => {
		mainService = new MockSSHMainService();
		disposables.add({ dispose: () => mainService.dispose() });
		remoteAgentHostService = disposables.add(new MockRemoteAgentHostService());
		createdClients = [];

		const sharedProcessService: Partial<ISharedProcessService> = {
			getChannel: () => asChannel(mainService),
		};

		instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		configurationService = new TestConfigurationService();
		instantiationService.stub(IConfigurationService, configurationService as Partial<IConfigurationService>);
		sshStorageService = disposables.add(new InMemoryStorageService());
		instantiationService.stub(IStorageService, sshStorageService);
		quickInputServiceStub = {};
		instantiationService.stub(IQuickInputService, quickInputServiceStub as Partial<IQuickInputService>);
		instantiationService.stub(ISharedProcessService, sharedProcessService as ISharedProcessService);
		instantiationService.stub(IRemoteAgentHostService, remoteAgentHostService as Partial<IRemoteAgentHostService>);
		notificationService = new CapturingNotificationService();
		instantiationService.stub(INotificationService, notificationService as Partial<INotificationService>);
		locationPreferenceService = disposables.add(new TestRemoteAgentHostLocationPreferenceService());
		instantiationService.stub(IRemoteAgentHostLocationPreferenceService, locationPreferenceService as Partial<IRemoteAgentHostLocationPreferenceService>);
		instantiationService.stub(IDialogService, {
			prompt: (() => { throw new Error('unexpected dialogService.prompt call'); }) as unknown as IDialogService['prompt'],
		} as Partial<IDialogService>);
		instantiationService.stub(IProductService, { _serviceBrand: undefined, nameShort: 'Test Product' } as IProductService);
		hostKeyTrustService = disposables.add(new SSHHostKeyTrustService(disposables.add(new InMemoryStorageService())));
		instantiationService.stub(ISSHHostKeyTrustService, hostKeyTrustService as Partial<ISSHHostKeyTrustService>);

		const clientWaiters: DeferredPromise<MockProtocolClient>[] = [];
		waitForClient = (index: number): Promise<MockProtocolClient> => {
			if (createdClients[index]) {
				return Promise.resolve(createdClients[index]);
			}
			return (clientWaiters[index] ??= new DeferredPromise<MockProtocolClient>()).p;
		};

		instantiationService.stub(ISSHRelayClientFactory, {
			createClient: (relayMainService: ISSHRemoteAgentHostMainService, connectionId: string, _address: string) => {
				const c = new MockProtocolClient();
				c.registerOwned(toDisposable(() => {
					void relayMainService.releaseRelay(connectionId);
				}));
				disposables.add(c);
				const index = createdClients.length;
				createdClients.push(c);
				clientWaiters[index]?.complete(c);
				return c as unknown as AgentHostProtocolClient;
			},
		});

		service = disposables.add(instantiationService.createInstance(SSHRemoteAgentHostService));
	});


	const sampleConfig: ISSHAgentHostConfig = {
		host: 'remote.example',
		username: 'user',
		authMethod: SSHAuthMethod.Agent,
		name: 'My Remote',
		sshConfigHost: 'remote.example',
	};

	/** Wait until the renderer has created its protocol client, then resolve its handshake. */
	async function awaitClientThenResolve(index: number): Promise<void> {
		const client = await waitForClient(index);
		client.connectDeferred.complete();
	}

	test('connect registers an SSH factory connection with a transport disposable', async () => {
		mainService.connectResult = { serverType: 'standalone', instanceId: 'standalone-1', primary: true, lifecycle: 'managed' };
		const connectPromise = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		const handle = await connectPromise;

		assert.deepStrictEqual({
			managedConnection: remoteAgentHostService.added.length,
			address: remoteAgentHostService.added[0].address,
			status: remoteAgentHostService.added[0].status?.kind,
			hasTransport: !!remoteAgentHostService.added[0].transport,
			stored: readSSHRemoteAgentHostEntries(sshStorageService),
			connectionCount: service.connections.length,
			handleAddress: handle.localAddress,
		}, {
			managedConnection: 1,
			address: 'ssh:remote.example',
			status: 'connected',
			hasTransport: true,
			stored: [{
				name: 'My Remote',
				connectionToken: 'test-token',
				connection: {
					type: RemoteAgentHostEntryType.SSH,
					address: 'ssh:remote.example',
					sshConfigHost: 'remote.example',
					hostName: 'remote.example',
					user: 'user',
					port: undefined,
					serverType: 'standalone',
					instanceId: 'standalone-1',
					primary: true,
					lifecycle: 'managed',
				},
			}],
			connectionCount: 1,
			handleAddress: 'ssh:remote.example',
		});
	});

	test('migrates legacy SSH settings to the SSH factory store once and preserves WebSocket settings', async () => {
		service.dispose();
		configurationService.setRawEntries([{
			address: 'ssh:legacy',
			name: 'Legacy SSH Host',
			connectionToken: 'ssh-token',
			sshConfigHost: 'legacy',
			sshHostName: 'legacy.example',
			sshUser: 'me',
			sshPort: 2222,
		}, {
			address: 'host1:8080',
			name: 'WebSocket Host',
			connectionToken: 'websocket-token',
		}]);

		service = disposables.add(instantiationService.createInstance(SSHRemoteAgentHostService));
		while (configurationService.updateValueCalls === 0) {
			await Promise.resolve();
		}

		assert.deepStrictEqual({
			settings: configurationService.entries,
			stored: readSSHRemoteAgentHostEntries(sshStorageService),
			settingsWrites: configurationService.updateValueCalls,
		}, {
			settings: [{
				address: 'host1:8080',
				name: 'WebSocket Host',
				connectionToken: 'websocket-token',
			}],
			stored: [{
				name: 'Legacy SSH Host',
				connectionToken: 'ssh-token',
				connection: {
					type: RemoteAgentHostEntryType.SSH,
					address: 'ssh:legacy',
					sshConfigHost: 'legacy',
					hostName: 'legacy.example',
					user: 'me',
					port: 2222,
				},
			}],
			settingsWrites: 1,
		});
	});

	test('disconnect removes the persisted SSH entry', async () => {
		const connectPromise = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		await connectPromise;

		await service.disconnect('ssh:remote.example');

		assert.deepStrictEqual({
			stored: readSSHRemoteAgentHostEntries(sshStorageService),
			disconnectCalls: mainService.disconnectCalls,
		}, {
			stored: [],
			disconnectCalls: ['ssh:remote.example'],
		});
	});

	test('disconnect keeping the entry stops dialing it until cleared, then dials it as user-initiated', async () => {
		const connectPromise = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		await connectPromise;
		const factory = remoteAgentHostService.getFactory(RemoteAgentHostEntryType.SSH)!;
		const snapshot = () => ({
			connectable: factory.entries.get().map(getEntryAddress),
			disconnected: service.disconnectedEntries.get().map(getEntryAddress),
			stored: readSSHRemoteAgentHostEntries(sshStorageService).map(getEntryAddress),
		});

		await service.disconnect('ssh:remote.example', { keepEntry: true });
		const afterDisconnect = snapshot();
		service.clearDisconnected('ssh:remote.example');
		const entry = factory.entries.get()[0];

		assert.deepStrictEqual({
			afterDisconnect,
			afterClear: snapshot(),
			pendingInitiation: factory.getPendingConnectionInitiation?.(entry),
			disconnectCalls: mainService.disconnectCalls,
		}, {
			afterDisconnect: { connectable: [], disconnected: ['ssh:remote.example'], stored: ['ssh:remote.example'] },
			afterClear: { connectable: ['ssh:remote.example'], disconnected: [], stored: ['ssh:remote.example'] },
			pendingInitiation: true,
			disconnectCalls: ['ssh:remote.example'],
		});
	});

	test('disconnect flags and removes a legacy entry by its saved address while tearing down its SSH key', async () => {
		addSSHRemoteAgentHostEntry(sshStorageService, {
			name: 'Legacy',
			connection: { type: RemoteAgentHostEntryType.SSH, address: 'localhost:1234', sshConfigHost: 'host', hostName: 'host.example' },
		});
		const factory = remoteAgentHostService.getFactory(RemoteAgentHostEntryType.SSH)!;
		const snapshot = () => ({
			connectable: factory.entries.get().map(getEntryAddress),
			disconnected: service.disconnectedEntries.get().map(getEntryAddress),
			stored: readSSHRemoteAgentHostEntries(sshStorageService).map(getEntryAddress),
		});

		await service.disconnect('ssh:host', { keepEntry: true });
		const afterDisconnect = snapshot();
		service.clearDisconnected('ssh:host');
		const afterClear = snapshot();
		await service.disconnect('ssh:host');

		assert.deepStrictEqual({ afterDisconnect, afterClear, afterRemove: snapshot(), disconnectCalls: mainService.disconnectCalls }, {
			afterDisconnect: { connectable: [], disconnected: ['localhost:1234'], stored: ['localhost:1234'] },
			afterClear: { connectable: ['localhost:1234'], disconnected: [], stored: ['localhost:1234'] },
			afterRemove: { connectable: [], disconnected: [], stored: [] },
			disconnectCalls: ['ssh:host', 'ssh:host'],
		});
	});

	test('forgetting a disconnected legacy entry before tearing down its SSH key clears its disconnected flag', async () => {
		const legacy: IRemoteAgentHostEntry = {
			name: 'Legacy',
			connection: { type: RemoteAgentHostEntryType.SSH, address: 'localhost:1234', sshConfigHost: 'host', hostName: 'host.example' },
		};
		addSSHRemoteAgentHostEntry(sshStorageService, legacy);
		const factory = remoteAgentHostService.getFactory(RemoteAgentHostEntryType.SSH)!;
		await service.disconnect('ssh:host', { keepEntry: true });

		// The Remotes editor removes the saved entry first, so the SSH key no longer resolves to it.
		removeSSHRemoteAgentHostEntry(sshStorageService, 'localhost:1234');
		await service.disconnect('ssh:host');
		addSSHRemoteAgentHostEntry(sshStorageService, legacy);

		assert.deepStrictEqual({
			connectable: factory.entries.get().map(getEntryAddress),
			disconnected: service.disconnectedEntries.get().map(getEntryAddress),
		}, { connectable: ['localhost:1234'], disconnected: [] });
	});

	test('connect threads the stored location preference for the stable connection key into the main-process config', async () => {
		locationPreferenceService.setPreference('ssh:remote.example', 'editor');

		const connectPromise = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		await connectPromise;

		assert.strictEqual(mainService.connectCalls.length, 1);
		assert.strictEqual(mainService.connectCalls[0].preferredAgentLocation, 'editor');
		assert.strictEqual(mainService.connectCalls[0].userInitiated, true);
	});

	test('connect omits preferredAgentLocation from the main-process config when no preference is stored', async () => {
		const connectPromise = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		await connectPromise;

		assert.strictEqual(mainService.connectCalls.length, 1);
		assert.strictEqual(mainService.connectCalls[0].preferredAgentLocation, undefined);
		assert.deepStrictEqual(mainService.expectedConnectionIds, [undefined]);
	});

	test('reuses an existing connected client without replacing its SSH relay', async () => {
		const firstConnect = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		const firstHandle = await firstConnect;

		const secondHandle = await service.connect(sampleConfig);

		assert.deepStrictEqual({
			sameHandle: secondHandle === firstHandle,
			clientCount: createdClients.length,
			connectCalls: mainService.connectCalls.length,
			expectedConnectionIds: mainService.expectedConnectionIds,
			disconnectCalls: mainService.disconnectCalls,
		}, {
			sameHandle: true,
			clientCount: 1,
			connectCalls: 1,
			expectedConnectionIds: [undefined],
			disconnectCalls: [],
		});
	});

	test('joins concurrent connects without creating competing SSH relays', async () => {
		const firstConnect = service.connect(sampleConfig);
		const secondConnect = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		const [firstHandle, secondHandle] = await Promise.all([firstConnect, secondConnect]);

		assert.deepStrictEqual({
			sameHandle: secondHandle === firstHandle,
			clientCount: createdClients.length,
			connectCalls: mainService.connectCalls.length,
			expectedConnectionIds: mainService.expectedConnectionIds,
			disconnectCalls: mainService.disconnectCalls,
		}, {
			sameHandle: true,
			clientCount: 1,
			connectCalls: 1,
			expectedConnectionIds: [undefined],
			disconnectCalls: [],
		});
	});

	test('config-less recovery replaces the retained relay before creating a client', async () => {
		addSSHRemoteAgentHostEntry(sshStorageService, {
			name: 'Config-less Remote',
			connection: {
				type: RemoteAgentHostEntryType.SSH,
				address: 'user@remote.example:22',
				hostName: 'remote.example',
				user: 'user',
				port: 22,
			},
		});

		remoteAgentHostService.reconnect('user@remote.example:22');
		await awaitClientThenResolve(0);
		await remoteAgentHostService.waitForConnection('user@remote.example:22');

		assert.deepStrictEqual({
			connectCalls: mainService.connectCalls.map(config => ({
				host: config.host,
				port: config.port,
				username: config.username,
				sshConfigHost: config.sshConfigHost,
			})),
			expectedConnectionIds: mainService.expectedConnectionIds,
			reconnectCalls: mainService.reconnectCalls,
		}, {
			connectCalls: [{
				host: 'remote.example',
				port: 22,
				username: 'user',
				sshConfigHost: undefined,
			}],
			expectedConnectionIds: [undefined],
			reconnectCalls: [],
		});
	});

	test('reconnect threads the stored location preference for sshConfigHost into the main-process reconnect call', async () => {
		locationPreferenceService.setPreference('ssh:remote.example', 'dedicated');
		addSSHRemoteAgentHostEntry(sshStorageService, {
			name: 'My Remote',
			connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:remote.example', sshConfigHost: 'remote.example', hostName: 'remote.example', user: 'user' },
		});

		const reconnectPromise = service.reconnect('remote.example', 'My Remote');
		await awaitClientThenResolve(0);
		await reconnectPromise;

		assert.strictEqual(mainService.reconnectCalls.length, 1);
		assert.strictEqual(mainService.reconnectCalls[0].sshConfigHost, 'remote.example');
		assert.strictEqual(mainService.reconnectCalls[0].preferredAgentLocation, 'dedicated');
		assert.strictEqual(mainService.reconnectCalls[0].userInitiated, true);
	});

	test('reconnect omits preferredAgentLocation from the main-process call when no preference is stored', async () => {
		addSSHRemoteAgentHostEntry(sshStorageService, {
			name: 'My Remote',
			connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:remote.example', sshConfigHost: 'remote.example', hostName: 'remote.example', user: 'user' },
		});

		const reconnectPromise = service.reconnect('remote.example', 'My Remote');
		await awaitClientThenResolve(0);
		await reconnectPromise;

		assert.strictEqual(mainService.reconnectCalls.length, 1);
		assert.strictEqual(mainService.reconnectCalls[0].preferredAgentLocation, undefined);
	});

	test('connect uses the preference for its own stable connection key, not an unrelated host\'s', async () => {
		locationPreferenceService.setPreference('ssh:remote.example', 'editor');
		locationPreferenceService.setPreference('ssh:other.example', 'dedicated');

		const connectPromise = service.connect({ ...sampleConfig, host: 'other.example', sshConfigHost: 'other.example' });
		await awaitClientThenResolve(0);
		await connectPromise;

		assert.strictEqual(mainService.connectCalls[0].preferredAgentLocation, 'dedicated', 'must use the preference for this config\'s own key, not an unrelated host\'s');
	});

	test('incompatible handshake keeps SSH tunnel registered for server upgrade', async () => {
		const connectPromise = service.connect(sampleConfig);
		const client = await waitForClient(0);
		await client.connectDeferred.error(new ProtocolError(
			AHP_UNSUPPORTED_PROTOCOL_VERSION,
			'Unsupported protocol version',
			{ supportedVersions: ['^0.2.0'], _meta: { vscodeUpgradeMethod: '_vscodeUpgrade' } },
		));

		await assert.rejects(connectPromise, /Unsupported protocol version/);

		assert.deepStrictEqual({
			added: remoteAgentHostService.added.map(({ address, status }) => ({ address, status })),
			connections: service.connections.map(connection => connection.localAddress),
			disconnectCalls: mainService.disconnectCalls,
		}, {
			added: [{
				address: 'ssh:remote.example',
				status: RemoteAgentHostConnectionStatus.incompatible('Unsupported protocol version', [PROTOCOL_VERSION], ['^0.2.0'], '_vscodeUpgrade'),
			}],
			connections: ['ssh:remote.example'],
			disconnectCalls: [],
		});
	});

	test('reconnect after incompatible handshake replaces the stale handle and re-handshakes', async () => {
		// First connect: handshake rejected as incompatible. Per the existing
		// fix, this still registers a managed connection in `incompatible`
		// state so the server-upgrade RPC can reach the host.
		const firstConnect = service.connect(sampleConfig);
		const firstClient = await waitForClient(0);
		await firstClient.connectDeferred.error(new ProtocolError(
			AHP_UNSUPPORTED_PROTOCOL_VERSION,
			'Unsupported protocol version',
			{ supportedVersions: ['^0.2.0'], _meta: { vscodeUpgradeMethod: '_vscodeUpgrade' } },
		));
		await assert.rejects(firstConnect, /Unsupported protocol version/);

		// User triggers the server upgrade and then the contribution reconnects.
		// The reconnect must NOT short-circuit to the stale handle (whose
		// protocol client is permanently stuck in incompatible state); it must
		// build a fresh client and complete a fresh handshake against the
		// upgraded server.
		const reconnectPromise = service.reconnect('remote.example', 'My Remote');
		const secondClient = await waitForClient(1);
		await secondClient.connectDeferred.complete();
		await reconnectPromise;

		assert.deepStrictEqual({
			clientCount: createdClients.length,
			added: remoteAgentHostService.added.map(({ address, status }) => ({ address, statusKind: status?.kind })),
			// Renewal keeps the SSH tunnel alive — the renderer must not ask
			// the main service to disconnect it.
			disconnectCalls: mainService.disconnectCalls,
			// Exactly one renderer-side handle for the address.
			connections: service.connections.map(connection => connection.localAddress),
		}, {
			clientCount: 2,
			added: [
				{ address: 'ssh:remote.example', statusKind: 'incompatible' },
				{ address: 'ssh:remote.example', statusKind: 'connected' },
			],
			disconnectCalls: [],
			connections: ['ssh:remote.example'],
		});
	});

	test('disabled setting prevents SSH tunnel connects and reconnects', async () => {
		configurationService.setRemoteAgentHostsEnabled(false);

		await assert.rejects(() => service.connect(sampleConfig), /not enabled/);
		await assert.rejects(() => service.reconnect('remote.example', 'My Remote'), /not enabled/);

		assert.deepStrictEqual({ connectCalls: mainService.connectCalls, reconnectCalls: mainService.reconnectCalls, added: remoteAgentHostService.added }, {
			connectCalls: [],
			reconnectCalls: [],
			added: [],
		});
	});

	test('removing the entry tears down the SSH tunnel and the renderer-side handle', async () => {
		const connectPromise = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		await connectPromise;

		assert.strictEqual(mainService.disconnectCalls.length, 0);
		assert.strictEqual(service.connections.length, 1);

		// Simulate the user clicking "Remove Remote": IRemoteAgentHostService
		// disposes the per-entry store, which runs our transport disposable.
		remoteAgentHostService.removeEntry('ssh:remote.example');

		assert.deepStrictEqual(mainService.releaseRelayCalls, ['conn-1'], 'main-process relay lease is released');
		assert.strictEqual(service.connections.length, 0, 'renderer-side handle is dropped');
	});

	test('connect after removal does not reuse the previous handle', async () => {
		// First connect → entry registered, then removed.
		const c1 = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		await c1;
		remoteAgentHostService.removeEntry('ssh:remote.example');
		assert.strictEqual(service.connections.length, 0);

		// Second connect → main returns a new connectionId; renderer creates
		// a fresh handle and registers a new managed entry.
		mainService.connectResult = { connectionId: 'conn-2', address: 'ssh:remote.example' };
		const c2 = service.connect(sampleConfig);
		await awaitClientThenResolve(1);
		await c2;

		assert.strictEqual(service.connections.length, 1);
		assert.strictEqual(remoteAgentHostService.added.length, 2, 'each connect produces a fresh service-owned connection');
	});

	test('main-process onDidCloseConnection cleans up renderer handle without double-disconnecting', async () => {
		const connectPromise = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		await connectPromise;
		assert.strictEqual(service.connections.length, 1);

		// Simulate main process closing the connection on its own (e.g. SSH dropped).
		// We can't directly fire on the wrapped emitter through the channel because
		// ProxyChannel is one-directional; instead we trigger via the mock service
		// emitter that the renderer subscribed to.
		(mainService as unknown as { _onDidCloseConnection: Emitter<string> })._onDidCloseConnection.fire('conn-1');

		assert.strictEqual(service.connections.length, 0, 'handle dropped on main close');
		// Removing the (already-gone) entry shouldn't trigger another disconnect call.
		remoteAgentHostService.removeEntry('ssh:remote.example');
		// One disconnect from the transport disposable is fine; we just want to make
		// sure we're not at risk of issuing a second one against a stale id.
		assert.ok(mainService.disconnectCalls.length <= 1, 'no duplicate disconnect against a stale connectionId');
	});

	// --- SSH failover notification: editor-owned → standalone on an unattended reconnect ---

	const NOTIFICATION_MESSAGE = 'The editor agent host exited. Reconnected to a dedicated agent host. In-progress work may have been interrupted.';

	/** Fires the main-process close event to simulate natural connection cleanup between connect/reconnect calls. */
	function fireMainProcessClose(connectionId: string): void {
		(mainService as unknown as { _onDidCloseConnection: Emitter<string> })._onDidCloseConnection.fire(connectionId);
	}

	test('initial connect never notifies, even when it lands on a standalone endpoint', async () => {
		mainService.connectResult = { serverType: 'standalone' };
		const c1 = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		await c1;

		assert.deepStrictEqual(notificationService.infoMessages, []);
	});

	test('an automatic/background reconnect that fails over from an editor-owned endpoint to a standalone endpoint shows exactly one notification', async () => {
		// Initial connect selects an editor-owned endpoint.
		mainService.connectResult = { serverType: 'editor' };
		const c1 = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		await c1;
		assert.deepStrictEqual(notificationService.infoMessages, [], 'no notification on initial connect');

		// The SSH tunnel drops and the renderer-side handle is cleaned up.
		// This disconnect cleanup must NOT erase the last-known server type.
		fireMainProcessClose('conn-1');
		assert.strictEqual(service.connections.length, 0);

		// A silent/background reconnect (userInitiated: false) lands on a
		// standalone endpoint instead of the editor-owned one.
		mainService.connectResult = { connectionId: 'conn-2', serverType: 'standalone' };
		const r = service.reconnect('remote.example', 'My Remote', false);
		await awaitClientThenResolve(1);
		await r;

		assert.strictEqual(mainService.reconnectCalls[0].userInitiated, false);
		assert.deepStrictEqual(notificationService.infoMessages, [NOTIFICATION_MESSAGE]);
	});

	test('a user-initiated reconnect from an editor-owned endpoint to a standalone endpoint does not notify', async () => {
		mainService.connectResult = { serverType: 'editor' };
		const c1 = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		await c1;

		fireMainProcessClose('conn-1');

		mainService.connectResult = { connectionId: 'conn-2', serverType: 'standalone' };
		const r = service.reconnect('remote.example', 'My Remote', /* userInitiated */ true);
		await awaitClientThenResolve(1);
		await r;

		assert.deepStrictEqual(notificationService.infoMessages, []);
	});

	test('reconnect without an explicit userInitiated argument defaults to user-initiated and does not notify', async () => {
		mainService.connectResult = { serverType: 'editor' };
		const c1 = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		await c1;

		fireMainProcessClose('conn-1');

		mainService.connectResult = { connectionId: 'conn-2', serverType: 'standalone' };
		const r = service.reconnect('remote.example', 'My Remote');
		await awaitClientThenResolve(1);
		await r;

		assert.deepStrictEqual(notificationService.infoMessages, []);
	});

	test('an automatic reconnect that stays on an editor-owned endpoint does not notify', async () => {
		mainService.connectResult = { serverType: 'editor' };
		const c1 = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		await c1;

		fireMainProcessClose('conn-1');

		mainService.connectResult = { connectionId: 'conn-2', serverType: 'editor' };
		const r = service.reconnect('remote.example', 'My Remote', false);
		await awaitClientThenResolve(1);
		await r;

		assert.deepStrictEqual(notificationService.infoMessages, []);
	});

	test('an automatic reconnect that stays on a standalone endpoint does not notify', async () => {
		mainService.connectResult = { serverType: 'standalone' };
		const c1 = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		await c1;

		fireMainProcessClose('conn-1');

		mainService.connectResult = { connectionId: 'conn-2', serverType: 'standalone' };
		const r = service.reconnect('remote.example', 'My Remote', false);
		await awaitClientThenResolve(1);
		await r;

		assert.deepStrictEqual(notificationService.infoMessages, []);
	});

	test('a failed (incompatible) automatic reconnect does not notify even though it targets a standalone endpoint', async () => {
		mainService.connectResult = { serverType: 'editor' };
		const c1 = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		await c1;

		fireMainProcessClose('conn-1');

		mainService.connectResult = { connectionId: 'conn-2', serverType: 'standalone' };
		const r = service.reconnect('remote.example', 'My Remote', false);
		const client = await waitForClient(1);
		await client.connectDeferred.error(new ProtocolError(
			AHP_UNSUPPORTED_PROTOCOL_VERSION,
			'Unsupported protocol version',
			{ supportedVersions: ['^0.2.0'], _meta: { vscodeUpgradeMethod: '_vscodeUpgrade' } },
		));
		await assert.rejects(r, /Unsupported protocol version/);

		assert.deepStrictEqual(notificationService.infoMessages, []);
	});

	test('a duplicate setup reuses the connected client without notifying', async () => {
		mainService.connectResult = { connectionId: 'conn-1', serverType: 'editor' };
		const c1 = service.connect(sampleConfig);
		await awaitClientThenResolve(0);
		const firstHandle = await c1;

		const c2 = service.connect(sampleConfig);
		const secondHandle = await c2;

		assert.strictEqual(secondHandle, firstHandle, 'the service reuses the existing connection handle');
		assert.strictEqual(createdClients.length, 1, 'the service does not create another protocol client');
		assert.deepStrictEqual(notificationService.infoMessages, []);
	});
});

suite('SSHRemoteAgentHostService endpoint selection preference (renderer)', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let mainService: MockSSHMainService;
	let locationPreferenceService: TestRemoteAgentHostLocationPreferenceService;
	let dialogServiceStub: Partial<IDialogService>;

	setup(() => {
		mainService = new MockSSHMainService();
		disposables.add({ dispose: () => mainService.dispose() });

		const sharedProcessService: Partial<ISharedProcessService> = {
			getChannel: () => asChannel(mainService),
		};

		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService() as Partial<IConfigurationService>);
		instantiationService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
		instantiationService.stub(IQuickInputService, {} as Partial<IQuickInputService>);
		instantiationService.stub(ISharedProcessService, sharedProcessService as ISharedProcessService);
		instantiationService.stub(IRemoteAgentHostService, disposables.add(new MockRemoteAgentHostService()) as Partial<IRemoteAgentHostService>);
		instantiationService.stub(INotificationService, new CapturingNotificationService() as Partial<INotificationService>);
		instantiationService.stub(ISSHRelayClientFactory, {
			createClient: () => disposables.add(new MockProtocolClient()) as unknown as AgentHostProtocolClient,
		});

		locationPreferenceService = disposables.add(new TestRemoteAgentHostLocationPreferenceService());
		instantiationService.stub(IRemoteAgentHostLocationPreferenceService, locationPreferenceService as Partial<IRemoteAgentHostLocationPreferenceService>);
		instantiationService.stub(ISSHHostKeyTrustService, disposables.add(new SSHHostKeyTrustService(disposables.add(new InMemoryStorageService()))) as Partial<ISSHHostKeyTrustService>);

		// Default to throwing so any test that doesn't expect the modal to
		// appear fails loudly if the implementation shows it unexpectedly.
		dialogServiceStub = {
			prompt: (() => { throw new Error('unexpected dialogService.prompt call'); }) as unknown as IDialogService['prompt'],
		};
		instantiationService.stub(IDialogService, dialogServiceStub as IDialogService);
		instantiationService.stub(IProductService, { _serviceBrand: undefined, nameShort: 'Test Product' } as IProductService);

		// Instantiating the service is enough to register the
		// onDidRequestEndpointSelection/onDidCancelEndpointSelection listeners;
		// the resulting handle isn't otherwise used by these tests.
		disposables.add(instantiationService.createInstance(SSHRemoteAgentHostService));
	});


	const connectionKey = 'ssh:remote.example';

	const editorCandidate: ISSHEndpointCandidate = {
		type: 'editor',
		pid: 111,
		instanceId: 'editor-instance-2',
		quality: 'stable',
		endpoint: { type: 'socket', path: '/run/agent-host/editor-111.sock' },
	};
	const otherEditorCandidate: ISSHEndpointCandidate = {
		type: 'editor',
		pid: 333,
		instanceId: 'editor-instance-1',
		endpoint: { type: 'socket', path: '/run/agent-host/editor-333.sock' },
	};
	const standaloneCandidate: ISSHEndpointCandidate = {
		type: 'standalone',
		pid: 222,
		instanceId: 'standalone-instance-2',
		endpoint: { type: 'tcp', host: '127.0.0.1', port: 43210 },
	};
	const otherStandaloneCandidate: ISSHEndpointCandidate = {
		type: 'standalone',
		pid: 444,
		instanceId: 'standalone-instance-1',
		endpoint: { type: 'tcp', host: '127.0.0.1', port: 43211 },
	};

	function makeRequest(candidates: readonly ISSHEndpointCandidate[], key = connectionKey): ISSHEndpointSelectionRequest {
		return { requestId: 'req-1', connectionKey: key, displayHost: 'remote.example', candidates };
	}

	test('no stored preference with a live editor shows the shared modal and persists a chosen "editor" preference', async () => {
		dialogServiceStub.prompt = (async () => ({ result: 'editor' })) as unknown as IDialogService['prompt'];

		mainService.fireEndpointSelectionRequest(makeRequest([editorCandidate, standaloneCandidate]));
		await mainService.waitForEndpointSelectionResponse();

		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: { kind: 'candidate', type: 'editor', pid: 111, instanceId: 'editor-instance-2' } },
		]);
		assert.strictEqual(locationPreferenceService.getPreference(connectionKey), 'editor');
	});

	test('no stored preference with a live editor shows the shared modal and persists a chosen "dedicated" preference', async () => {
		dialogServiceStub.prompt = (async () => ({ result: 'dedicated' })) as unknown as IDialogService['prompt'];

		mainService.fireEndpointSelectionRequest(makeRequest([editorCandidate, standaloneCandidate]));
		await mainService.waitForEndpointSelectionResponse();

		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: { kind: 'candidate', type: 'standalone', pid: 222, instanceId: 'standalone-instance-2' } },
		]);
		assert.strictEqual(locationPreferenceService.getPreference(connectionKey), 'dedicated');
	});

	test('no stored preference and no live editor resolves to a dedicated selection without prompting or persisting anything', async () => {
		mainService.fireEndpointSelectionRequest(makeRequest([standaloneCandidate]));
		await mainService.waitForEndpointSelectionResponse();

		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: { kind: 'candidate', type: 'standalone', pid: 222, instanceId: 'standalone-instance-2' } },
		]);
		assert.strictEqual(locationPreferenceService.getPreference(connectionKey), undefined);
	});

	test('no stored preference and no live candidates at all spawns a new dedicated host without prompting', async () => {
		mainService.fireEndpointSelectionRequest(makeRequest([]));
		await mainService.waitForEndpointSelectionResponse();

		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: { kind: 'spawn' } },
		]);
		assert.strictEqual(locationPreferenceService.getPreference(connectionKey), undefined);
	});

	test('a stored "editor" preference bypasses the modal and resolves to the live editor candidate', async () => {
		locationPreferenceService.setPreference(connectionKey, 'editor');

		mainService.fireEndpointSelectionRequest(makeRequest([editorCandidate, standaloneCandidate]));
		await mainService.waitForEndpointSelectionResponse();

		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: { kind: 'candidate', type: 'editor', pid: 111, instanceId: 'editor-instance-2' } },
		]);
	});

	test('a stored "dedicated" preference bypasses the modal even when an editor is live', async () => {
		locationPreferenceService.setPreference(connectionKey, 'dedicated');

		mainService.fireEndpointSelectionRequest(makeRequest([editorCandidate, standaloneCandidate]));
		await mainService.waitForEndpointSelectionResponse();

		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: { kind: 'candidate', type: 'standalone', pid: 222, instanceId: 'standalone-instance-2' } },
		]);
	});

	test('a stored "dedicated" preference with no live standalone endpoint spawns a new one', async () => {
		locationPreferenceService.setPreference(connectionKey, 'dedicated');

		mainService.fireEndpointSelectionRequest(makeRequest([editorCandidate]));
		await mainService.waitForEndpointSelectionResponse();

		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: { kind: 'spawn' } },
		]);
	});

	test('a stored "editor" preference with no live editor falls back to a dedicated selection without mutating the stored preference', async () => {
		locationPreferenceService.setPreference(connectionKey, 'editor');

		mainService.fireEndpointSelectionRequest(makeRequest([standaloneCandidate]));
		await mainService.waitForEndpointSelectionResponse();

		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: { kind: 'candidate', type: 'standalone', pid: 222, instanceId: 'standalone-instance-2' } },
		]);
		assert.strictEqual(locationPreferenceService.getPreference(connectionKey), 'editor', 'a live-editor-unavailable fallback must not downgrade the stored preference, so a future connect can prefer an editor again');
	});

	test('a stored "editor" preference with neither a live editor nor a live standalone spawns a new dedicated host', async () => {
		locationPreferenceService.setPreference(connectionKey, 'editor');

		mainService.fireEndpointSelectionRequest(makeRequest([]));
		await mainService.waitForEndpointSelectionResponse();

		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: { kind: 'spawn' } },
		]);
		assert.strictEqual(locationPreferenceService.getPreference(connectionKey), 'editor');
	});

	test('resolves to the first live editor candidate in newest-first registry order', async () => {
		locationPreferenceService.setPreference(connectionKey, 'editor');

		mainService.fireEndpointSelectionRequest(makeRequest([editorCandidate, otherEditorCandidate]));
		await mainService.waitForEndpointSelectionResponse();

		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: { kind: 'candidate', type: 'editor', pid: 111, instanceId: 'editor-instance-2' } },
		]);
	});

	test('resolves to the first live standalone candidate in newest-first registry order', async () => {
		locationPreferenceService.setPreference(connectionKey, 'dedicated');

		mainService.fireEndpointSelectionRequest(makeRequest([standaloneCandidate, otherStandaloneCandidate]));
		await mainService.waitForEndpointSelectionResponse();

		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: { kind: 'candidate', type: 'standalone', pid: 222, instanceId: 'standalone-instance-2' } },
		]);
	});

	test('a main-process cancellation aborts the open modal cleanly, responds with undefined, and persists nothing', async () => {
		let capturedToken: CancellationToken | undefined;
		dialogServiceStub.prompt = ((prompt: { token?: CancellationToken }) => new Promise(resolve => {
			capturedToken = prompt.token;
			const listener = prompt.token?.onCancellationRequested(() => {
				listener?.dispose();
				resolve({ result: undefined });
			});
		})) as unknown as IDialogService['prompt'];

		mainService.fireEndpointSelectionRequest(makeRequest([editorCandidate, standaloneCandidate]));
		assert.ok(capturedToken, 'the modal should have been opened synchronously with a cancellation token');

		const responsePromise = mainService.waitForEndpointSelectionResponse();
		mainService.fireEndpointSelectionCancel('req-1');
		await responsePromise;

		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: undefined },
		]);
		assert.strictEqual(locationPreferenceService.getPreference(connectionKey), undefined);
	});

	test('the user dismissing the modal responds with undefined and does not persist a preference', async () => {
		dialogServiceStub.prompt = (async () => ({ result: undefined })) as unknown as IDialogService['prompt'];

		mainService.fireEndpointSelectionRequest(makeRequest([editorCandidate, standaloneCandidate]));
		await mainService.waitForEndpointSelectionResponse();

		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: undefined },
		]);
		assert.strictEqual(locationPreferenceService.getPreference(connectionKey), undefined);
	});

	test('cancelling an unrelated requestId does not abort the current modal', async () => {
		dialogServiceStub.prompt = (async () => ({ result: undefined })) as unknown as IDialogService['prompt'];

		mainService.fireEndpointSelectionRequest(makeRequest([editorCandidate, standaloneCandidate]));
		mainService.fireEndpointSelectionCancel('some-other-request');
		await mainService.waitForEndpointSelectionResponse();

		// The modal resolved on its own (user dismissed it); the unrelated
		// cancel event must not have interfered with routing the response.
		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: undefined },
		]);
	});

	test('preferences are isolated per connectionKey: a preference stored for one host does not suppress the modal for another', async () => {
		locationPreferenceService.setPreference('ssh:other.example', 'dedicated');
		dialogServiceStub.prompt = (async () => ({ result: 'editor' })) as unknown as IDialogService['prompt'];

		mainService.fireEndpointSelectionRequest(makeRequest([editorCandidate, standaloneCandidate], connectionKey));
		await mainService.waitForEndpointSelectionResponse();

		assert.deepStrictEqual(mainService.endpointSelectionResponses, [
			{ requestId: 'req-1', selection: { kind: 'candidate', type: 'editor', pid: 111, instanceId: 'editor-instance-2' } },
		]);
		assert.strictEqual(locationPreferenceService.getPreference(connectionKey), 'editor');
		assert.strictEqual(locationPreferenceService.getPreference('ssh:other.example'), 'dedicated');
	});
});

suite('SSHRemoteAgentHostService host key verification (renderer)', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let mainService: MockSSHMainService;
	let hostKeyTrustService: SSHHostKeyTrustService;
	let notificationService: CapturingNotificationService;
	let confirmResult: boolean;
	let confirmCalls: number;
	/** When set, the confirm dialog blocks on this until the test releases it. */
	let confirmGate: (() => Promise<void>) | undefined;
	let inFlightVerifications: Promise<void>[];
	/** The options the last confirm dialog was opened with. */
	let lastConfirmOptions: IConfirmation | undefined;

	setup(() => {
		mainService = disposables.add(new MockSSHMainService());
		const sharedProcessService: Partial<ISharedProcessService> = {
			getChannel: () => asChannel(mainService),
		};

		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService() as Partial<IConfigurationService>);
		instantiationService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
		instantiationService.stub(IQuickInputService, {} as Partial<IQuickInputService>);
		instantiationService.stub(ISharedProcessService, sharedProcessService as ISharedProcessService);
		instantiationService.stub(IRemoteAgentHostService, disposables.add(new MockRemoteAgentHostService()) as Partial<IRemoteAgentHostService>);
		notificationService = new CapturingNotificationService();
		instantiationService.stub(INotificationService, notificationService as Partial<INotificationService>);
		instantiationService.stub(ISSHRelayClientFactory, {
			createClient: () => disposables.add(new MockProtocolClient()) as unknown as AgentHostProtocolClient,
		});
		instantiationService.stub(IRemoteAgentHostLocationPreferenceService, disposables.add(new TestRemoteAgentHostLocationPreferenceService()) as Partial<IRemoteAgentHostLocationPreferenceService>);
		instantiationService.stub(IProductService, { _serviceBrand: undefined, nameShort: 'Test Product' } as IProductService);

		confirmResult = false;
		confirmCalls = 0;
		confirmGate = undefined;
		lastConfirmOptions = undefined;
		inFlightVerifications = [];
		instantiationService.stub(IDialogService, {
			confirm: (async (confirmation: IConfirmation) => {
				confirmCalls++;
				lastConfirmOptions = confirmation;
				if (confirmGate) {
					await confirmGate();
				}
				return { confirmed: confirmResult };
			}) as unknown as IDialogService['confirm'],
		} as Partial<IDialogService>);

		hostKeyTrustService = disposables.add(new SSHHostKeyTrustService(disposables.add(new InMemoryStorageService())));
		instantiationService.stub(ISSHHostKeyTrustService, hostKeyTrustService as Partial<ISSHHostKeyTrustService>);

		// Subclassed so tests can await the real handler settling rather than
		// sleeping for a fixed interval, which is load-dependent and flaky.
		class TestableService extends SSHRemoteAgentHostService {
			protected override _trackHostKeyVerification(handled: Promise<void>): void {
				inFlightVerifications.push(handled);
			}
		}
		disposables.add(instantiationService.createInstance(TestableService));
	});


	/** Settles once every verification the test has triggered has finished. */
	async function settleVerifications(): Promise<void> {
		while (inFlightVerifications.length) {
			await Promise.all(inFlightVerifications.splice(0));
		}
	}

	const FINGERPRINT = 'SHA256:testfingerprintaaaaaaaaaaaaaaaaaaaaaaaaaaa';

	function makeHostKeyRequest(overrides: Partial<ISSHHostKeyVerificationRequest> = {}): ISSHHostKeyVerificationRequest {
		return {
			requestId: 'hostkey-1',
			connectionKey: 'ssh:remote.example',
			displayHost: 'remote.example',
			host: 'remote.example',
			resolvedHost: 'remote.example',
			port: 22,
			keyType: 'ssh-ed25519',
			fingerprint: FINGERPRINT,
			knownHostsMatch: 'unknown',
			userInitiated: true,
			...overrides,
		};
	}

	async function fireAndWait(request: ISSHHostKeyVerificationRequest): Promise<void> {
		const responded = mainService.waitForHostKeyResponse();
		mainService.fireHostKeyVerificationRequest(request);
		await responded;
	}

	test('prompts for an unknown host and persists on accept', async () => {
		confirmResult = true;
		await fireAndWait(makeHostKeyRequest());

		assert.deepStrictEqual(
			{
				responses: mainService.hostKeyResponses,
				confirmCalls,
				stored: hostKeyTrustService.getTrustedKeys('remote.example', 22).map(k => `${k.keyType} ${k.fingerprint}`),
			},
			{
				responses: [{ requestId: 'hostkey-1', trusted: true }],
				confirmCalls: 1,
				stored: ['ssh-ed25519 SHA256:testfingerprintaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
			});
	});

	test('persists trust under the effective HostKeyAlias identity', async () => {
		confirmResult = true;
		await fireAndWait(makeHostKeyRequest({
			displayHost: 'ssh-config-alias',
			host: 'trusted.example',
		}));

		assert.deepStrictEqual(
			{
				effectiveHost: hostKeyTrustService.getTrustedKeys('trusted.example', 22).map(k => k.fingerprint),
				resolvedHost: hostKeyTrustService.getTrustedKeys('remote.example', 22).map(k => k.fingerprint),
			},
			{
				effectiveHost: [FINGERPRINT],
				resolvedHost: [],
			});
	});

	test('migrates matching trust from the legacy resolved-host identity to HostKeyAlias', async () => {
		hostKeyTrustService.trustHostKey('remote.example', 22, { keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, addedAt: 1 });
		await fireAndWait(makeHostKeyRequest({
			displayHost: 'ssh-config-alias',
			host: 'trusted.example',
		}));

		assert.deepStrictEqual(
			{
				responses: mainService.hostKeyResponses,
				confirmCalls,
				effectiveHost: hostKeyTrustService.getTrustedKeys('trusted.example', 22).map(k => k.fingerprint),
				resolvedHost: hostKeyTrustService.getTrustedKeys('remote.example', 22).map(k => k.fingerprint),
			},
			{
				responses: [{ requestId: 'hostkey-1', trusted: true }],
				confirmCalls: 0,
				effectiveHost: [FINGERPRINT],
				resolvedHost: [],
			});
	});

	test('forgetting a migrated HostKeyAlias requires verification on the next connection', async () => {
		hostKeyTrustService.trustHostKey('remote.example', 22, { keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, addedAt: 1 });
		await fireAndWait(makeHostKeyRequest({
			displayHost: 'ssh-config-alias',
			host: 'trusted.example',
		}));

		hostKeyTrustService.forgetHost('trusted.example', 22);
		confirmResult = false;
		await fireAndWait(makeHostKeyRequest({
			requestId: 'hostkey-2',
			displayHost: 'ssh-config-alias',
			host: 'trusted.example',
		}));

		assert.deepStrictEqual(
			{
				responses: mainService.hostKeyResponses,
				confirmCalls,
				effectiveHost: hostKeyTrustService.getTrustedKeys('trusted.example', 22).length,
				resolvedHost: hostKeyTrustService.getTrustedKeys('remote.example', 22).length,
			},
			{
				responses: [
					{ requestId: 'hostkey-1', trusted: true },
					{ requestId: 'hostkey-2', trusted: false },
				],
				confirmCalls: 1,
				effectiveHost: 0,
				resolvedHost: 0,
			});
	});

	test('refuses a key that contradicts legacy resolved-host trust for HostKeyAlias', async () => {
		hostKeyTrustService.trustHostKey('remote.example', 22, { keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, addedAt: 1 });
		await fireAndWait(makeHostKeyRequest({
			displayHost: 'ssh-config-alias',
			host: 'trusted.example',
			fingerprint: 'SHA256:impostorkey',
			strictHostKeyChecking: 'accept-new',
		}));

		assert.deepStrictEqual(
			{
				responses: mainService.hostKeyResponses,
				confirmCalls,
				effectiveHost: hostKeyTrustService.getTrustedKeys('trusted.example', 22).length,
				resolvedHost: hostKeyTrustService.getTrustedKeys('remote.example', 22).map(k => k.fingerprint),
			},
			{
				responses: [{ requestId: 'hostkey-1', trusted: false }],
				confirmCalls: 0,
				effectiveHost: 0,
				resolvedHost: [FINGERPRINT],
			});
	});

	test('HostKeyAlias trust remains authoritative after legacy migration', async () => {
		hostKeyTrustService.trustHostKey('trusted.example', 22, { keyType: 'ssh-ed25519', fingerprint: 'SHA256:aliaskey', addedAt: 2 });
		hostKeyTrustService.trustHostKey('remote.example', 22, { keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, addedAt: 1 });
		await fireAndWait(makeHostKeyRequest({
			displayHost: 'ssh-config-alias',
			host: 'trusted.example',
		}));

		assert.deepStrictEqual(
			{
				responses: mainService.hostKeyResponses,
				confirmCalls,
				effectiveHost: hostKeyTrustService.getTrustedKeys('trusted.example', 22).map(k => k.fingerprint),
			},
			{
				responses: [{ requestId: 'hostkey-1', trusted: false }],
				confirmCalls: 0,
				effectiveHost: ['SHA256:aliaskey'],
			});
	});

	test('declining the prompt refuses the key and stores nothing', async () => {
		confirmResult = false;
		await fireAndWait(makeHostKeyRequest());

		assert.deepStrictEqual(
			{
				responses: mainService.hostKeyResponses,
				stored: hostKeyTrustService.getTrustedKeys('remote.example', 22).length,
			},
			{ responses: [{ requestId: 'hostkey-1', trusted: false }], stored: 0 });
	});

	test('an already-trusted key connects silently', async () => {
		hostKeyTrustService.trustHostKey('remote.example', 22, { keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, addedAt: 1 });
		await fireAndWait(makeHostKeyRequest());

		assert.deepStrictEqual(
			{ responses: mainService.hostKeyResponses, confirmCalls },
			{ responses: [{ requestId: 'hostkey-1', trusted: true }], confirmCalls: 0 });
	});

	test('a changed key is refused with no way to click through', async () => {
		hostKeyTrustService.trustHostKey('remote.example', 22, { keyType: 'ssh-ed25519', fingerprint: 'SHA256:theoldkey', addedAt: 1 });
		await fireAndWait(makeHostKeyRequest());

		const notified = notificationService.notifications.at(-1);
		assert.deepStrictEqual(
			{
				responses: mainService.hostKeyResponses,
				// No dialog at all: recovering requires explicitly forgetting
				// the host, so a possible impersonation can't be waved away.
				confirmCalls,
				severity: notified?.severity,
				hasForgetAction: !!notified?.actions?.primary?.length,
				// The old key must remain stored until the user forgets it.
				stillStored: hostKeyTrustService.getTrustedKeys('remote.example', 22).map(k => k.fingerprint),
			},
			{
				responses: [{ requestId: 'hostkey-1', trusted: false }],
				confirmCalls: 0,
				severity: Severity.Error,
				hasForgetAction: true,
				stillStored: ['SHA256:theoldkey'],
			});
	});

	test('a known_hosts mismatch or revocation offers no forget action', async () => {
		// "Forget Saved Host Key" only clears *our* store. When the conflict
		// lives in the user's own known_hosts file, forgetting would change
		// nothing and the very same error would reappear on the next connect,
		// so the message points at the file that actually decides instead.
		await fireAndWait(makeHostKeyRequest({ knownHostsMatch: 'mismatch' }));
		const fromKnownHosts = notificationService.notifications.at(-1);

		await fireAndWait(makeHostKeyRequest({ requestId: 'hostkey-2', knownHostsMatch: 'revoked' }));
		const fromRevoked = notificationService.notifications.at(-1);

		assert.deepStrictEqual(
			{
				knownHostsHasForget: !!fromKnownHosts?.actions?.primary?.length,
				knownHostsMentionsFile: !!fromKnownHosts?.message.toString().includes('known_hosts'),
				revokedHasForget: !!fromRevoked?.actions?.primary?.length,
				revokedMentionsFile: !!fromRevoked?.message.toString().includes('known_hosts'),
				responses: mainService.hostKeyResponses,
			},
			{
				knownHostsHasForget: false,
				knownHostsMentionsFile: true,
				revokedHasForget: false,
				revokedMentionsFile: true,
				responses: [
					{ requestId: 'hostkey-1', trusted: false },
					{ requestId: 'hostkey-2', trusted: false },
				],
			});
	});

	test('the forget action clears the stored key so the next connect can re-verify', async () => {
		hostKeyTrustService.trustHostKey('remote.example', 22, { keyType: 'ssh-ed25519', fingerprint: 'SHA256:theoldkey', addedAt: 1 });
		await fireAndWait(makeHostKeyRequest());

		await notificationService.notifications.at(-1)?.actions?.primary?.[0].run();
		assert.strictEqual(hostKeyTrustService.getTrustedKeys('remote.example', 22).length, 0);
	});

	test('the forget action clears both HostKeyAlias and legacy resolved-host trust', async () => {
		hostKeyTrustService.trustHostKey('trusted.example', 22, { keyType: 'ssh-ed25519', fingerprint: 'SHA256:aliasoldkey', addedAt: 1 });
		hostKeyTrustService.trustHostKey('remote.example', 22, { keyType: 'ssh-ed25519', fingerprint: 'SHA256:legacyoldkey', addedAt: 1 });
		await fireAndWait(makeHostKeyRequest({
			displayHost: 'ssh-config-alias',
			host: 'trusted.example',
		}));

		await notificationService.notifications.at(-1)?.actions?.primary?.[0].run();
		assert.deepStrictEqual(
			{
				effectiveHost: hostKeyTrustService.getTrustedKeys('trusted.example', 22).length,
				resolvedHost: hostKeyTrustService.getTrustedKeys('remote.example', 22).length,
			},
			{
				effectiveHost: 0,
				resolvedHost: 0,
			});
	});

	test('a known_hosts match is trusted silently and copied into the store', async () => {
		await fireAndWait(makeHostKeyRequest({ knownHostsMatch: 'match' }));

		assert.deepStrictEqual(
			{
				responses: mainService.hostKeyResponses,
				confirmCalls,
				stored: hostKeyTrustService.getTrustedKeys('remote.example', 22).map(k => k.fingerprint),
			},
			{
				responses: [{ requestId: 'hostkey-1', trusted: true }],
				confirmCalls: 0,
				stored: [FINGERPRINT],
			});
	});

	test('a revoked key is refused', async () => {
		await fireAndWait(makeHostKeyRequest({ knownHostsMatch: 'revoked' }));
		assert.deepStrictEqual(
			{ responses: mainService.hostKeyResponses, confirmCalls },
			{ responses: [{ requestId: 'hostkey-1', trusted: false }], confirmCalls: 0 });
	});

	test('a background reconnect never opens a dialog', async () => {
		await fireAndWait(makeHostKeyRequest({ userInitiated: false }));
		assert.deepStrictEqual(
			{ responses: mainService.hostKeyResponses, confirmCalls },
			{ responses: [{ requestId: 'hostkey-1', trusted: false }], confirmCalls: 0 });
	});

	test('StrictHostKeyChecking accept-new trusts unknown hosts without prompting', async () => {
		await fireAndWait(makeHostKeyRequest({ strictHostKeyChecking: 'accept-new' }));
		assert.deepStrictEqual(
			{
				responses: mainService.hostKeyResponses,
				confirmCalls,
				stored: hostKeyTrustService.getTrustedKeys('remote.example', 22).length,
			},
			{ responses: [{ requestId: 'hostkey-1', trusted: true }], confirmCalls: 0, stored: 1 });
	});

	test('StrictHostKeyChecking accept-new refuses a new algorithm for a known host', async () => {
		hostKeyTrustService.trustHostKey('remote.example', 22, { keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, addedAt: 1 });
		await fireAndWait(makeHostKeyRequest({
			keyType: 'ssh-rsa',
			fingerprint: 'SHA256:impostorkey',
			strictHostKeyChecking: 'accept-new',
		}));

		assert.deepStrictEqual(
			{
				responses: mainService.hostKeyResponses,
				confirmCalls,
				stored: hostKeyTrustService.getTrustedKeys('remote.example', 22).map(k => `${k.keyType} ${k.fingerprint}`),
			},
			{
				responses: [{ requestId: 'hostkey-1', trusted: false }],
				confirmCalls: 0,
				stored: [`ssh-ed25519 ${FINGERPRINT}`],
			});
	});

	test('StrictHostKeyChecking accept-new refuses another algorithm known only through known_hosts', async () => {
		await fireAndWait(makeHostKeyRequest({
			knownHostsMatch: 'other-key-type',
			strictHostKeyChecking: 'accept-new',
		}));

		assert.deepStrictEqual(
			{
				responses: mainService.hostKeyResponses,
				confirmCalls,
				stored: hostKeyTrustService.getTrustedKeys('remote.example', 22).length,
			},
			{
				responses: [{ requestId: 'hostkey-1', trusted: false }],
				confirmCalls: 0,
				stored: 0,
			});
	});

	test('StrictHostKeyChecking accept-new prompts for a certificate-authority host', async () => {
		confirmResult = false;
		await fireAndWait(makeHostKeyRequest({
			knownHostsMatch: 'ca-only',
			strictHostKeyChecking: 'accept-new',
		}));

		assert.deepStrictEqual(
			{
				responses: mainService.hostKeyResponses,
				confirmCalls,
				stored: hostKeyTrustService.getTrustedKeys('remote.example', 22).length,
			},
			{
				responses: [{ requestId: 'hostkey-1', trusted: false }],
				confirmCalls: 1,
				stored: 0,
			});
	});

	test('a prompt for a connection that dies is dismissed, and a late answer grants nothing', async () => {
		// The dialog is opened with a cancellation token so it tears itself
		// down when the connection drops, rather than stranding the user with
		// a question about a connection that no longer exists. Answering it
		// late must also be inert.
		let releaseDialog = () => { };
		const dialogShown = new Promise<void>(resolveShown => {
			confirmGate = () => {
				resolveShown();
				return new Promise<void>(resolve => { releaseDialog = resolve; });
			};
		});
		confirmResult = true;

		mainService.fireHostKeyVerificationRequest(makeHostKeyRequest());
		await dialogShown;
		const dialogToken = lastConfirmOptions?.token;
		const dismissedBeforeCancel = dialogToken?.isCancellationRequested;
		// The connection drops while the user is still looking at the dialog.
		mainService.fireHostKeyVerificationCancel('hostkey-1');
		const dismissedAfterCancel = dialogToken?.isCancellationRequested;
		releaseDialog();
		await settleVerifications();

		assert.deepStrictEqual(
			{
				// The dialog is handed a live token that is cancelled when the
				// connection dies, which is what dismisses it.
				dismissedBeforeCancel,
				dismissedAfterCancel,
				// And a late "Connect" still grants nothing.
				responses: mainService.hostKeyResponses,
				stored: hostKeyTrustService.getTrustedKeys('remote.example', 22).length,
			},
			{ dismissedBeforeCancel: false, dismissedAfterCancel: true, responses: [], stored: 0 });
	});

	test('learns a rotated key announced over an authenticated connection', async () => {
		hostKeyTrustService.trustHostKey('remote.example', 22, { keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, addedAt: 1 });
		// Establish a session whose host key is itself trusted — that is what
		// entitles the server to tell us about its other keys.
		await fireAndWait(makeHostKeyRequest());

		mainService.fireHostKeysAnnouncement({
			connectionKey: 'ssh:remote.example',
			host: 'remote.example',
			port: 22,
			keys: [
				{ keyType: 'ssh-ed25519', fingerprint: 'SHA256:rotated' },
				{ keyType: 'ssh-rsa', fingerprint: 'SHA256:rsakey' },
			],
		});

		assert.deepStrictEqual(
			hostKeyTrustService.getTrustedKeys('remote.example', 22).map(k => `${k.keyType} ${k.fingerprint}`).sort(),
			['ssh-ed25519 SHA256:rotated', 'ssh-rsa SHA256:rsakey']);
	});

	test('a changed key is refused even when StrictHostKeyChecking is disabled', async () => {
		// The opt-out means "I accept unknown keys", not "I accept a key that
		// contradicts one I already trust". OpenSSH 9.9 keeps protecting this
		// case too: it warns and disables password auth, keyboard-interactive
		// auth and agent forwarding. We refuse outright, so no credential and
		// no agent access ever reaches a possible impostor — and the
		// announcement path is moot because the session never authenticates.
		hostKeyTrustService.trustHostKey('remote.example', 22, { keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, addedAt: 1 });
		await fireAndWait(makeHostKeyRequest({ fingerprint: 'SHA256:impostorkey', strictHostKeyChecking: 'no' }));

		mainService.fireHostKeysAnnouncement({
			connectionKey: 'ssh:remote.example',
			host: 'remote.example',
			port: 22,
			keys: [{ keyType: 'ssh-ed25519', fingerprint: 'SHA256:attackerkey' }],
		});

		assert.deepStrictEqual(
			{
				// Refused outright, before authentication.
				connected: mainService.hostKeyResponses,
				// And the genuine stored key is untouched.
				stored: hostKeyTrustService.getTrustedKeys('remote.example', 22).map(k => k.fingerprint),
			},
			{
				connected: [{ requestId: 'hostkey-1', trusted: false }],
				stored: [FINGERPRINT],
			});
	});

	test('an unverified session cannot poison stored trust via announcements', async () => {
		// A session accepted under StrictHostKeyChecking=no is unverified: the
		// key was simply not checked. ssh2 still proves announced keys belong
		// to whoever we are talking to — but that could be an impostor, so the
		// announcement must not overwrite the real stored key. Mirrors
		// OpenSSH, which only accepts additional host keys when the key that
		// authenticated the host was already trusted.
		await fireAndWait(makeHostKeyRequest({ keyType: 'ssh-rsa', fingerprint: 'SHA256:impostorkey', strictHostKeyChecking: 'no' }));
		hostKeyTrustService.trustHostKey('remote.example', 22, { keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, addedAt: 1 });

		mainService.fireHostKeysAnnouncement({
			connectionKey: 'ssh:remote.example',
			host: 'remote.example',
			port: 22,
			keys: [{ keyType: 'ssh-ed25519', fingerprint: 'SHA256:attackerkey' }],
		});

		assert.deepStrictEqual(
			{
				// The unverified session was allowed to connect...
				connected: mainService.hostKeyResponses,
				// ...but the genuine stored key is untouched.
				stored: hostKeyTrustService.getTrustedKeys('remote.example', 22).map(k => k.fingerprint),
			},
			{
				connected: [{ requestId: 'hostkey-1', trusted: true }],
				stored: [FINGERPRINT],
			});
	});

	test('ignores announcements for hosts that were never trusted', async () => {
		// Otherwise an announcement would become a way to establish trust
		// without any verification at all.
		mainService.fireHostKeysAnnouncement({
			connectionKey: 'ssh:remote.example',
			host: 'remote.example',
			port: 22,
			keys: [{ keyType: 'ssh-ed25519', fingerprint: 'SHA256:rotated' }],
		});

		assert.strictEqual(hostKeyTrustService.getTrustedKeys('remote.example', 22).length, 0);
	});
});

suite('SSHRemoteAgentHostService lifecycle (renderer)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const config: ISSHAgentHostConfig = {
		host: 'remote.example',
		username: 'user',
		authMethod: SSHAuthMethod.Agent,
		name: 'My Remote',
		sshConfigHost: 'remote.example',
	};
	let mainService: LifecycleSSHMainService;
	let storageService: InMemoryStorageService;
	let instantiationService: TestInstantiationService;
	let remoteAgentHostService: EditorWindowRemoteAgentHostService;
	let service: SSHRemoteAgentHostService;
	let transports: SSHLifecycleProtocolTransport[];

	setup(() => {
		// Keep the process-wide load estimator's interval outside virtual time.
		LoadEstimator.getInstance();
		instantiationService = disposables.add(new TestInstantiationService());
		const configurationService = new TestConfigurationService();
		mainService = disposables.add(new LifecycleSSHMainService());
		storageService = disposables.add(new InMemoryStorageService());
		transports = [];

		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IConfigurationService, configurationService as Partial<IConfigurationService>);
		instantiationService.stub(IDefaultAccountService, { policyData: null, onDidChangePolicyData: Event.None });
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(IEnvironmentService, { logsHome: URI.file('/logs') } as Partial<IEnvironmentService>);
		instantiationService.stub(ILabelService, { registerFormatter: () => toDisposable(() => undefined) } as Partial<ILabelService>);
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(IAgentHostResourceService, new class extends mock<IAgentHostResourceService>() {
			override connectionClosed(): void { }
		});
		instantiationService.stub(IWorkspaceTrustEnablementService, new class extends mock<IWorkspaceTrustEnablementService>() {
			override isWorkspaceTrustEnabled() { return false; }
		});
		instantiationService.stub(IWorkspaceTrustManagementService, new class extends mock<IWorkspaceTrustManagementService>() {
			override readonly onDidChangeTrustedFolders = Event.None;
			override readonly onDidChangeTrust = Event.None;
			override getTrustedUris() { return []; }
		});
		instantiationService.stub(IWorkspaceTrustRequestService, new class extends mock<IWorkspaceTrustRequestService>() { });
		instantiationService.stub(IAssignmentService, new class extends mock<IAssignmentService>() {
			override readonly onDidRefetchAssignments = Event.None;
			override async getCurrentExperiments() { return undefined; }
		});
		instantiationService.stub(ISharedProcessService, {
			getChannel: () => asChannel(mainService),
		} as Partial<ISharedProcessService>);

		remoteAgentHostService = disposables.add(instantiationService.createInstance(EditorWindowRemoteAgentHostService));
		instantiationService.stub(IRemoteAgentHostService, remoteAgentHostService);
		instantiationService.stub(ISSHRelayClientFactory, {
			createClient: (relayMainService, connectionId, address) => {
				const transport = disposables.add(new SSHLifecycleProtocolTransport(connectionId, mainService.initializedRelays));
				transports.push(transport);
				return instantiationService.createInstance(AgentHostProtocolClient, address, transport, {
					onDispose: () => {
						void relayMainService.releaseRelay(connectionId);
					},
				});
			},
		} as Partial<ISSHRelayClientFactory>);
		instantiationService.stub(IQuickInputService, {} as Partial<IQuickInputService>);
		instantiationService.stub(INotificationService, new CapturingNotificationService() as Partial<INotificationService>);
		instantiationService.stub(IRemoteAgentHostLocationPreferenceService, disposables.add(new TestRemoteAgentHostLocationPreferenceService()) as Partial<IRemoteAgentHostLocationPreferenceService>);
		instantiationService.stub(IDialogService, { prompt: (() => { throw new Error('unexpected prompt'); }) as unknown as IDialogService['prompt'] } as Partial<IDialogService>);
		instantiationService.stub(IProductService, { _serviceBrand: undefined, nameShort: 'Test Product' } as IProductService);
		instantiationService.stub(ISSHHostKeyTrustService, disposables.add(new SSHHostKeyTrustService(disposables.add(new InMemoryStorageService()))) as Partial<ISSHHostKeyTrustService>);

		service = disposables.add(instantiationService.createInstance(SSHRemoteAgentHostService));
	});


	async function waitForTransport(count: number): Promise<void> {
		while (transports.length < count) {
			await Event.toPromise(remoteAgentHostService.onDidChangeConnections);
		}
	}

	function createIPCChannel(): IChannel {
		const toClient = disposables.add(new Emitter<VSBuffer>());
		const toServer = disposables.add(new Emitter<VSBuffer>());
		const client = disposables.add(new ChannelClient({ onMessage: toClient.event, send: buffer => toServer.fire(buffer) }));
		const server = disposables.add(new ChannelServer({ onMessage: toServer.event, send: buffer => toClient.fire(buffer) }, undefined));
		server.registerChannel(SSH_REMOTE_AGENT_HOST_CHANNEL, ProxyChannel.fromService(mainService, disposables.add(new DisposableStore())));
		return client.getChannel(SSH_REMOTE_AGENT_HOST_CHANNEL);
	}

	function createIsolatedRenderer(autoConnect = false, channel = asChannel(mainService), telemetryService: ITelemetryService = NullTelemetryService): { remoteAgentHostService: EditorWindowRemoteAgentHostService; service: SSHRemoteAgentHostService } {
		const rendererInstantiationService = disposables.add(new TestInstantiationService());
		const rendererStorageService = disposables.add(new InMemoryStorageService());
		rendererInstantiationService.stub(ILogService, new NullLogService());
		rendererInstantiationService.stub(IConfigurationService, new TestConfigurationService(true, autoConnect) as Partial<IConfigurationService>);
		rendererInstantiationService.stub(IDefaultAccountService, { policyData: null, onDidChangePolicyData: Event.None });
		rendererInstantiationService.stub(IStorageService, rendererStorageService);
		rendererInstantiationService.stub(IEnvironmentService, { logsHome: URI.file('/logs') } as Partial<IEnvironmentService>);
		rendererInstantiationService.stub(ILabelService, { registerFormatter: () => toDisposable(() => undefined) } as Partial<ILabelService>);
		rendererInstantiationService.stub(ITelemetryService, telemetryService);
		rendererInstantiationService.stub(IAgentHostResourceService, new class extends mock<IAgentHostResourceService>() {
			override connectionClosed(): void { }
		});
		rendererInstantiationService.stub(IWorkspaceTrustEnablementService, new class extends mock<IWorkspaceTrustEnablementService>() {
			override isWorkspaceTrustEnabled() { return false; }
		});
		rendererInstantiationService.stub(IWorkspaceTrustManagementService, new class extends mock<IWorkspaceTrustManagementService>() {
			override readonly onDidChangeTrustedFolders = Event.None;
			override readonly onDidChangeTrust = Event.None;
			override getTrustedUris() { return []; }
		});
		rendererInstantiationService.stub(IWorkspaceTrustRequestService, new class extends mock<IWorkspaceTrustRequestService>() { });
		rendererInstantiationService.stub(IAssignmentService, new class extends mock<IAssignmentService>() {
			override readonly onDidRefetchAssignments = Event.None;
			override async getCurrentExperiments() { return undefined; }
		});
		rendererInstantiationService.stub(ISharedProcessService, {
			getChannel: () => channel,
		} as Partial<ISharedProcessService>);
		rendererInstantiationService.stub(IQuickInputService, {} as Partial<IQuickInputService>);
		rendererInstantiationService.stub(INotificationService, new CapturingNotificationService() as Partial<INotificationService>);
		rendererInstantiationService.stub(IRemoteAgentHostLocationPreferenceService, disposables.add(new TestRemoteAgentHostLocationPreferenceService()) as Partial<IRemoteAgentHostLocationPreferenceService>);
		rendererInstantiationService.stub(IDialogService, { prompt: (() => { throw new Error('unexpected prompt'); }) as unknown as IDialogService['prompt'] } as Partial<IDialogService>);
		rendererInstantiationService.stub(IProductService, { _serviceBrand: undefined, nameShort: 'Test Product' } as IProductService);
		rendererInstantiationService.stub(ISSHHostKeyTrustService, disposables.add(new SSHHostKeyTrustService(disposables.add(new InMemoryStorageService()))) as Partial<ISSHHostKeyTrustService>);

		const isolatedRemoteAgentHostService = disposables.add(rendererInstantiationService.createInstance(EditorWindowRemoteAgentHostService));
		rendererInstantiationService.stub(IRemoteAgentHostService, isolatedRemoteAgentHostService);
		rendererInstantiationService.stub(ISSHRelayClientFactory, rendererInstantiationService.createInstance(SSHRelayClientFactory));
		return {
			remoteAgentHostService: isolatedRemoteAgentHostService,
			service: disposables.add(rendererInstantiationService.createInstance(SSHRemoteAgentHostService)),
		};
	}

	for (const sshConfigHost of [undefined, config.sshConfigHost]) {
		test(`authentication rejection across IPC stops retries until an explicit connection (${sshConfigHost ?? 'manual host'})`, () => runWithFakedTimers({}, async () => {
			const renderer = createIsolatedRenderer(true, createIPCChannel());
			const connectionConfig = { ...config, sshConfigHost };
			const address = computeSSHConnectionKey(connectionConfig);
			mainService.nextConnectError = new SSHAuthenticationFailedError('Credentials rejected');

			await assert.rejects(renderer.service.connect(connectionConfig), /Credentials rejected/);
			await timeout(180_000);
			const afterFailure = {
				connects: mainService.connectCalls.length,
				reconnects: mainService.reconnectCalls.length,
				status: renderer.remoteAgentHostService.connections[0].status,
				error: renderer.remoteAgentHostService.connections[0].lastConnectionError,
			};
			await renderer.service.connect(connectionConfig);

			assert.deepStrictEqual({
				afterFailure,
				connects: mainService.connectCalls.length,
				status: renderer.remoteAgentHostService.connections.find(connection => connection.address === address)?.status,
				error: renderer.remoteAgentHostService.connections[0].lastConnectionError,
			}, {
				afterFailure: {
					connects: 1,
					reconnects: 0,
					status: RemoteAgentHostConnectionStatus.disconnectedBecause(AgentHostTransportFailureReason.SSHAuthenticationFailed),
					error: 'Credentials rejected',
				},
				connects: 2,
				status: RemoteAgentHostConnectionStatus.connected,
				error: undefined,
			});
			renderer.remoteAgentHostService.dispose();
		}));
	}

	test('a DNS failure across IPC remains retryable', () => runWithFakedTimers({}, async () => {
		const renderer = createIsolatedRenderer(true, createIPCChannel());
		mainService.nextConnectError = new Error('getaddrinfo ENOTFOUND remote.example');
		await assert.rejects(renderer.service.connect(config), /ENOTFOUND/);
		await renderer.remoteAgentHostService.waitForConnection(computeSSHConnectionKey(config));

		assert.deepStrictEqual({
			connects: mainService.connectCalls.length,
			reconnects: mainService.reconnectCalls.length,
			status: renderer.remoteAgentHostService.connections[0].status,
		}, {
			connects: 1,
			reconnects: 1,
			status: RemoteAgentHostConnectionStatus.connected,
		});
		renderer.remoteAgentHostService.dispose();
	}));

	test('reports user-initiated and automatic connection attempts', () => runWithFakedTimers({}, async () => {
		const attempts: object[] = [];
		const telemetryService = new class extends NullTelemetryServiceShape {
			override publicLog2(eventName?: string, data?: object): void {
				if (eventName === 'vscodeAgents.sshConnect/attempt' && data) {
					attempts.push(Object.fromEntries(Object.entries(data).filter(([key]) => key !== 'durationMs')));
				}
			}
		};
		const renderer = createIsolatedRenderer(true, createIPCChannel(), telemetryService);
		const dnsFailure = new Error('getaddrinfo ENOTFOUND remote.example');
		setSSHConnectFailureCode(dnsFailure, SSHConnectFailureCode.Network);
		encodeSSHConnectFailureCode(dnsFailure);
		mainService.nextConnectError = dnsFailure;
		const failure = await renderer.service.connect(config).then(() => undefined, error => String(error));
		await renderer.remoteAgentHostService.waitForConnection(computeSSHConnectionKey(config));

		assert.deepStrictEqual({ failure, attempts }, {
			failure: 'Error: getaddrinfo ENOTFOUND remote.example',
			attempts: [
				{ operation: 'connect', userInitiated: true, attempt: 1, success: false, willRetry: true, errorCategory: 'network', stage: 'ssh' },
				{ operation: 'reconnect', userInitiated: false, attempt: 2, success: true, willRetry: false, errorCategory: '', stage: '' },
			],
		});
		renderer.remoteAgentHostService.dispose();
	}));

	test('authentication rejection during relay recovery stops inner and outer retries until explicit reconnect', () => runWithFakedTimers({}, async () => {
		const renderer = createIsolatedRenderer(true, createIPCChannel());
		await renderer.service.connect(config);
		mainService.nextReconnectError = new SSHAuthenticationFailedError('Credentials expired');
		const disconnected = Event.toPromise(Event.filter(renderer.remoteAgentHostService.onDidChangeConnections, () =>
			renderer.remoteAgentHostService.connections[0]?.status.kind === 'disconnected'));
		mainService.fireRelayClose('ssh:remote.example:1');
		await disconnected;
		await timeout(180_000);
		const afterFailure = {
			connects: mainService.connectCalls.length,
			reconnects: mainService.reconnectCalls.length,
			status: renderer.remoteAgentHostService.connections[0].status,
			error: renderer.remoteAgentHostService.connections[0].lastConnectionError,
		};
		await renderer.service.reconnect(config.sshConfigHost!, config.name, true);

		assert.deepStrictEqual({
			afterFailure,
			reconnects: mainService.reconnectCalls.length,
			status: renderer.remoteAgentHostService.connections[0].status,
			error: renderer.remoteAgentHostService.connections[0].lastConnectionError,
		}, {
			afterFailure: {
				connects: 1,
				reconnects: 1,
				status: RemoteAgentHostConnectionStatus.disconnectedBecause(AgentHostTransportFailureReason.SSHAuthenticationFailed),
				error: 'SSH authentication failed. Check your username, key, or SSH agent, then reconnect.',
			},
			reconnects: 2,
			status: RemoteAgentHostConnectionStatus.connected,
			error: undefined,
		});
		renderer.remoteAgentHostService.dispose();
	}));

	test('acquires an independent relay lease before creating the first protocol client', async () => {
		const retained = await mainService.connect(config);
		mainService.initializedRelays.add(retained.connectionId);

		const connection = service.connect(config);
		await waitForTransport(1);
		await transports[0].completeInitialize();
		await connection;

		assert.deepStrictEqual({
			relayGeneration: mainService.relayGeneration,
			connectCalls: mainService.connectCalls.map(call => call.expectedConnectionId),
			initializedRelayCount: mainService.initializedRelays.size,
		}, {
			relayGeneration: 2,
			connectCalls: [undefined, undefined],
			initializedRelayCount: 2,
		});

	});

	test('real reconnecting relay clients initialize independently and release only their own lease', async () => {
		const first = await mainService.connect(config);
		const second = await mainService.connect(config);
		const relayFactory = instantiationService.createInstance(SSHRelayClientFactory);
		const firstClient = relayFactory.createClient(mainService, first.connectionId, first.address, async () => mainService.reconnect(config.sshConfigHost!, config.name, undefined, undefined, false, undefined, first.connectionId));
		const secondClient = relayFactory.createClient(mainService, second.connectionId, second.address, async () => mainService.reconnect(config.sshConfigHost!, config.name, undefined, undefined, false, undefined, second.connectionId));
		disposables.add(firstClient);
		disposables.add(secondClient);

		await Promise.all([firstClient.connect(), secondClient.connect()]);
		firstClient.dispose();

		assert.deepStrictEqual({
			firstState: firstClient.connectionState,
			secondState: secondClient.connectionState,
			initializedRelays: [...mainService.initializedRelays].sort(),
			releasedRelays: mainService.releaseRelayCalls,
		}, {
			firstState: 'closed',
			secondState: 'connected',
			initializedRelays: [first.connectionId, second.connectionId].sort(),
			releasedRelays: [first.connectionId],
		});
	});

	test('releases a late replacement relay after the protocol client is disposed', () => runWithFakedTimers({}, async () => {
		// The relay reconnects after the default real-time backoff; advance it in virtual time.
		const initial = await mainService.connect(config);
		const replacement = new DeferredPromise<{ connectionId: string }>();
		const replacementStarted = new DeferredPromise<void>();
		const relayFactory = instantiationService.createInstance(SSHRelayClientFactory);
		const client = disposables.add(relayFactory.createClient(mainService, initial.connectionId, initial.address, async () => {
			replacementStarted.complete();
			return replacement.p;
		}));

		await client.connect();
		mainService.fireRelayClose(initial.connectionId);
		await replacementStarted.p;
		const lateRelease = Event.toPromise(Event.filter(mainService.onDidReleaseRelay, connectionId => connectionId === 'late-relay'));
		client.dispose();
		replacement.complete({ connectionId: 'late-relay' });
		await lateRelease;

		assert.deepStrictEqual(mainService.releaseRelayCalls, [initial.connectionId, 'late-relay']);
	}));

	test('two renderer services keep independent protocol leases through recovery and disposal', () => runWithFakedTimers({}, async () => {
		// The relay reconnects after the default real-time backoff; advance it in virtual time.
		const firstRenderer = createIsolatedRenderer();
		const secondRenderer = createIsolatedRenderer();

		await Promise.all([firstRenderer.service.connect(config), secondRenderer.service.connect(config)]);
		const initialFirstRelay = 'ssh:remote.example:1';

		const reconnectStarted = Event.toPromise(mainService.onDidReconnect);
		const recovered = Event.toPromise(Event.filter(firstRenderer.remoteAgentHostService.onDidChangeConnections,
			() => mainService.reconnectCalls.length === 1 && !!firstRenderer.remoteAgentHostService.getConnection('ssh:remote.example')));
		mainService.fireRelayClose(initialFirstRelay);
		await Promise.all([reconnectStarted, recovered]);

		assert.deepStrictEqual({
			firstConnected: !!firstRenderer.remoteAgentHostService.getConnection('ssh:remote.example'),
			secondConnected: !!secondRenderer.remoteAgentHostService.getConnection('ssh:remote.example'),
			reconnectCalls: mainService.reconnectCalls,
		}, {
			firstConnected: true,
			secondConnected: true,
			reconnectCalls: [{ sshConfigHost: 'remote.example', preferredAgentLocation: undefined, expectedConnectionId: initialFirstRelay }],
		});

		const replacementReleased = Event.toPromise(Event.filter(mainService.onDidReleaseRelay, connectionId => connectionId === 'ssh:remote.example:3'));
		firstRenderer.remoteAgentHostService.dispose();
		await replacementReleased;

		assert.deepStrictEqual({
			releasedRelays: mainService.releaseRelayCalls,
			secondConnected: !!secondRenderer.remoteAgentHostService.getConnection('ssh:remote.example'),
		}, {
			releasedRelays: ['ssh:remote.example:3'],
			secondConnected: true,
		});
	}));

	test('config-less persisted recovery acquires an independent relay lease', async () => {
		const directConfig = { ...config, sshConfigHost: undefined };
		const retained = await mainService.connect(directConfig);
		mainService.initializedRelays.add(retained.connectionId);
		addSSHRemoteAgentHostEntry(storageService, {
			name: config.name,
			connection: {
				type: RemoteAgentHostEntryType.SSH,
				address: retained.address,
				hostName: config.host,
				user: config.username,
				port: 22,
			},
		});
		remoteAgentHostService.reconnect(retained.address);
		await waitForTransport(1);
		await transports[0].completeInitialize();
		await remoteAgentHostService.waitForConnection(retained.address);

		assert.deepStrictEqual({
			connectCalls: mainService.connectCalls.map(call => call.expectedConnectionId),
			initializedRelayCount: mainService.initializedRelays.size,
			disconnectCalls: mainService.disconnectCalls,
		}, {
			connectCalls: [undefined, undefined],
			initializedRelayCount: 2,
			disconnectCalls: [],
		});
	});

	test('coalesces concurrent connects before staging another SSH configuration', async () => {
		const first = service.connect(config);
		const second = service.connect({ ...config, username: 'different-user' });
		await waitForTransport(1);
		await transports[0].completeInitialize();
		const [firstHandle, secondHandle] = await Promise.all([first, second]);

		assert.deepStrictEqual({
			sameHandle: firstHandle === secondHandle,
			transports: transports.length,
			connectCalls: mainService.connectCalls.length,
			username: mainService.connectCalls[0].config.username,
		}, {
			sameHandle: true,
			transports: 1,
			connectCalls: 1,
			username: 'user',
		});

		const reusedHandle = await service.connect(config);
		assert.strictEqual(reusedHandle, firstHandle);

		const recovery = service.reconnect('remote.example', config.name, false);
		await waitForTransport(2);
		await transports[1].completeInitialize();
		await recovery;
		assert.deepStrictEqual({
			connectCalls: mainService.connectCalls.length,
			reconnectCalls: mainService.reconnectCalls.length,
		}, {
			connectCalls: 1,
			reconnectCalls: 1,
		});
	});

	test('configured-host requests resolve in the main service without staging renderer credentials', async () => {
		const connecting = service.connect({ sshConfigHost: 'remote.example', name: 'My Remote' });
		await waitForTransport(1);
		await transports[0].completeInitialize();
		const connected = await connecting;

		assert.deepStrictEqual({
			connectCalls: mainService.connectCalls,
			reconnectCalls: mainService.reconnectCalls,
			address: connected.localAddress,
			forwardingRequests: mainService.forwardingRequests,
		}, {
			connectCalls: [],
			reconnectCalls: [{ sshConfigHost: 'remote.example', preferredAgentLocation: undefined, expectedConnectionId: undefined }],
			address: 'ssh:remote.example',
			forwardingRequests: [true],
		});

		const recovery = service.reconnect('remote.example', 'My Remote', false);
		await waitForTransport(2);
		await transports[1].completeInitialize();
		await recovery;
		assert.deepStrictEqual(mainService.forwardingRequests, [true, undefined]);
	});

	test('replaces the relay during explicit recovery and disposes the transferred lease without disconnecting it', async () => {
		const initial = service.connect(config);
		await waitForTransport(1);
		await transports[0].completeInitialize();
		await initial;

		const recovery = service.reconnect('remote.example', 'My Remote', false);
		await waitForTransport(2);
		await transports[1].completeInitialize();
		await recovery;

		assert.deepStrictEqual({
			relayGeneration: mainService.relayGeneration,
			reconnectCalls: mainService.reconnectCalls,
			disconnectCalls: mainService.disconnectCalls,
			initializedRelays: [...mainService.initializedRelays].sort(),
			sessionStartCount: mainService.sessionStartCount,
			sessionCloseCount: mainService.sessionCloseCount,
			selectedEndpoint: mainService.selectedEndpoint,
			connection: service.connections.map(connection => ({ address: connection.localAddress, serverType: connection.serverType, instanceId: connection.instanceId })),
		}, {
			relayGeneration: 2,
			reconnectCalls: [{ sshConfigHost: 'remote.example', preferredAgentLocation: undefined, expectedConnectionId: undefined }],
			disconnectCalls: [],
			initializedRelays: ['ssh:remote.example:1', 'ssh:remote.example:2'],
			sessionStartCount: 1,
			sessionCloseCount: 0,
			selectedEndpoint: 'editor-7',
			connection: [{ address: 'ssh:remote.example', serverType: 'editor', instanceId: 'editor-7' }],
		});

		remoteAgentHostService.dispose();
		assert.deepStrictEqual({
			releasedRelays: mainService.releaseRelayCalls,
			activeRelayIds: [...mainService.activeRelayIds],
			sessionCloseCount: mainService.sessionCloseCount,
			selectedEndpoint: mainService.selectedEndpoint,
		}, {
			releasedRelays: ['ssh:remote.example:1', 'ssh:remote.example:2'],
			activeRelayIds: [],
			sessionCloseCount: 1,
			selectedEndpoint: undefined,
		});
	});

	test('releases the retained SSH lease when explicit recovery cannot acquire a replacement', async () => {
		const initial = service.connect(config);
		await waitForTransport(1);
		await transports[0].completeInitialize();
		await initial;

		mainService.nextReconnectError = new Error('replacement failed');
		await assert.rejects(() => service.reconnect('remote.example', 'My Remote', false), /replacement failed/);

		assert.deepStrictEqual({
			releasedRelays: mainService.releaseRelayCalls,
			activeRelayIds: [...mainService.activeRelayIds],
			sessionCloseCount: mainService.sessionCloseCount,
			selectedEndpoint: mainService.selectedEndpoint,
			connection: remoteAgentHostService.getConnection('ssh:remote.example'),
		}, {
			releasedRelays: ['ssh:remote.example:1'],
			activeRelayIds: [],
			sessionCloseCount: 1,
			selectedEndpoint: undefined,
			connection: undefined,
		});
	});
});
