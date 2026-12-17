/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { autorun } from '../../../../../base/common/observable.js';
import { WebSocketConnectionFactory } from '../../../../../platform/agentHost/browser/webSocketConnectionFactory.js';
import { agentsWindowAgentHostClientInfo } from '../../../../../platform/agentHost/common/agentHostClientInfo.js';
import { normalizeRemoteAgentHostAddress } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IExtensionRemoteAgentHostsService, toExtensionRemoteAgentHostEntry } from '../../../../../platform/agentHost/common/extensionRemoteAgentHosts.js';
import { DISCONNECTED_REMOTE_AGENT_HOSTS_STORAGE_KEY, getEntryAddress, type IRemoteAgentHostEntry, IRemoteAgentHostService, parseWebSocketRemoteAgentHostEntries, readDisconnectedRemoteAgentHostAddresses, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId, RemoteAgentHostsSettingId, removeWebSocketRemoteAgentHostEntry, setRemoteAgentHostDisconnected } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { EntryDrivenProviderContribution, type IEntryDrivenProviderOptions } from '../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/entryDrivenProviderContribution.js';

/**
 * Owns the session providers of hosts dialed at a WebSocket address: those users add in settings,
 * and those running extensions register, which it also has the remote agent host service dial.
 * A host the user disconnected keeps its provider, which connects it again on demand. Disconnecting
 * a host from settings keeps its entry and only stops dialing it; removing it deletes the entry.
 *
 * Both kinds share one owner because an extension can register the address of a host the user
 * already added. The remote agent host service then supplies a single entry for the address, of
 * the extension's kind until its registration ends, and this owner replaces the provider in one pass.
 */
export class WebSocketAgentHostContribution extends EntryDrivenProviderContribution implements IWorkbenchContribution {

	static readonly ID = 'sessions.contrib.webSocketAgentHostContribution';

	protected readonly _entryType = RemoteAgentHostEntryType.WebSocket;

	constructor(
		@IRemoteAgentHostService remoteAgentHostService: IRemoteAgentHostService,
		@IExtensionRemoteAgentHostsService private readonly _extensionRemoteAgentHostsService: IExtensionRemoteAgentHostsService,
		@IConfigurationService configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ISessionsProvidersService sessionsProvidersService: ISessionsProvidersService,
		@INotificationService notificationService: INotificationService,
		@IStorageService private readonly _storageService: IStorageService,
	) {
		super(remoteAgentHostService, configurationService, instantiationService, sessionsProvidersService, notificationService);

		this._register(this._remoteAgentHostService.registerConnectionFactory(this._register(this._instantiationService.createInstance(
			WebSocketConnectionFactory,
			RemoteAgentHostEntryType.Extension,
			this._extensionRemoteAgentHostsService.connectableEntries,
			() => agentsWindowAgentHostClientInfo,
			undefined,
		))));

		this._register(this._remoteAgentHostService.onDidChangeConfiguredEntries(() => this._reconcile()));
		this._register(this._remoteAgentHostService.onDidChangeConnections(() => this._reconcile()));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(RemoteAgentHostsSettingId) || e.affectsConfiguration(RemoteAgentHostsEnabledSettingId)) {
				this._reconcile();
			}
		}));
		this._register(this._storageService.onDidChangeValue(StorageScope.APPLICATION, DISCONNECTED_REMOTE_AGENT_HOSTS_STORAGE_KEY, this._store)(() => this._reconcile()));
		// Registering or unregistering a host the user disconnected changes no configured entry.
		this._register(autorun(reader => {
			this._extensionRemoteAgentHostsService.hosts.read(reader);
			this._extensionRemoteAgentHostsService.disconnectedAddresses.read(reader);
			this._reconcile();
		}));
	}

	protected override _getProviderEntries(): readonly IRemoteAgentHostEntry[] {
		if (!this._enabled) {
			return [];
		}
		const entries = this._remoteAgentHostService.configuredEntries.filter(entry => entry.connection.type === RemoteAgentHostEntryType.WebSocket || entry.connection.type === RemoteAgentHostEntryType.Extension);
		// A host the user disconnected is registered but not dialed, so it has no configured entry; it keeps a provider to connect it from.
		const configured = new Set(entries.map(entry => getEntryAddress(entry)));
		const disconnected = this._extensionRemoteAgentHostsService.hosts.get().filter(host => !configured.has(host.address)).map(toExtensionRemoteAgentHostEntry);
		const claimed = new Set([...configured, ...disconnected.map(entry => getEntryAddress(entry))]);
		return [...entries, ...disconnected, ...this._getDisconnectedUserEntries().filter(entry => !claimed.has(getEntryAddress(entry)))];
	}

	/** The hosts from settings that the user disconnected, with the normalized addresses their providers keep while connected. */
	private _getDisconnectedUserEntries(): IRemoteAgentHostEntry[] {
		const disconnected = readDisconnectedRemoteAgentHostAddresses(this._storageService);
		if (!disconnected.size) {
			return [];
		}
		return parseWebSocketRemoteAgentHostEntries(this._configurationService.getValue(RemoteAgentHostsSettingId)).flatMap(entry => {
			if (entry.connection.type !== RemoteAgentHostEntryType.WebSocket) {
				return [];
			}
			const address = normalizeRemoteAgentHostAddress(entry.connection.address);
			return disconnected.has(address) ? [{ ...entry, connection: { ...entry.connection, address } }] : [];
		});
	}

	protected override _reconcile(): void {
		super._reconcile();
		const disconnected = new Set([...this._extensionRemoteAgentHostsService.disconnectedAddresses.get(), ...readDisconnectedRemoteAgentHostAddresses(this._storageService)]);
		for (const [address, provider] of this._providerInstances) {
			// Without a connection nothing reports its status. Like other disconnected remotes, it lists no sessions until connected again.
			if (disconnected.has(address) && !this._remoteAgentHostService.connections.some(connection => connection.address === address)) {
				provider.setConnectionStatus(RemoteAgentHostConnectionStatus.disconnected);
				provider.unpublishCachedSessions();
			}
		}
	}

	protected override _getProviderOptions(entry: IRemoteAgentHostEntry): IEntryDrivenProviderOptions {
		if (entry.connection.type === RemoteAgentHostEntryType.WebSocket) {
			const address = normalizeRemoteAgentHostAddress(entry.connection.address);
			return {
				connectOnDemand: async () => {
					// Makes the host dialable again; the reconnect joins the dial that reconciliation starts, as a user request.
					setRemoteAgentHostDisconnected(this._storageService, address, false);
					this._remoteAgentHostService.reconnect(address, true);
					await this._remoteAgentHostService.waitForConnection(address);
				},
				isUserDisconnected: () => readDisconnectedRemoteAgentHostAddresses(this._storageService).has(address),
				disconnectOnDemand: async () => {
					// Keeps the user's entry; marking it first keeps reconciliation from dialing it again.
					setRemoteAgentHostDisconnected(this._storageService, address, true);
					await this._remoteAgentHostService.removeRemoteAgentHost(address);
				},
				removeOnDemand: async () => {
					// Deleting the entry first keeps a disconnected host from being dialed once its mark is cleared.
					await removeWebSocketRemoteAgentHostEntry(this._configurationService, address);
					setRemoteAgentHostDisconnected(this._storageService, address, false);
					await this._remoteAgentHostService.removeRemoteAgentHost(address);
				},
			};
		}
		if (entry.connection.type !== RemoteAgentHostEntryType.Extension) {
			return {};
		}
		// The registering extension owns the host, so users can disconnect it but not remove it.
		const address = entry.connection.address;
		return {
			canRemove: false,
			connectOnDemand: async () => {
				// Makes the host connectable again; the reconnect joins the dial that reconciliation starts, as a user request.
				this._extensionRemoteAgentHostsService.setDisconnected(address, false);
				this._remoteAgentHostService.reconnect(address, true);
				await this._remoteAgentHostService.waitForConnection(address);
			},
			isUserDisconnected: () => this._extensionRemoteAgentHostsService.disconnectedAddresses.get().has(address),
			disconnectOnDemand: async () => {
				// Excluding the host from the connectable entries first keeps reconciliation from dialing it again.
				this._extensionRemoteAgentHostsService.setDisconnected(address, true);
				await this._remoteAgentHostService.removeRemoteAgentHost(address);
			},
		};
	}
}

registerWorkbenchContribution2(WebSocketAgentHostContribution.ID, WebSocketAgentHostContribution, WorkbenchPhase.AfterRestored);
