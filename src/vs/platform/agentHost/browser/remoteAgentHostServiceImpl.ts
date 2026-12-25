/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Service implementation that manages remote agent host connections from
// entries supplied by registered connection factories.

import { Emitter, Event } from '../../../base/common/event.js';
import { localize } from '../../../nls.js';
import { CancellationError, isCancellationError } from '../../../base/common/errors.js';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { Schemas } from '../../../base/common/network.js';
import { DeferredPromise, raceTimeout } from '../../../base/common/async.js';
import { autorun, constObservable, derived, IObservable, observableFromEvent, observableValue } from '../../../base/common/observable.js';
import { ChatAIDisabledSettingId } from '../../chat/common/chatSettings.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { ILabelService } from '../../label/common/label.js';
import { ILogService } from '../../log/common/log.js';
import { observableConfigValue } from '../../observable/common/platformObservableUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../storage/common/storage.js';
import { IWorkspaceTrustManagementService } from '../../workspace/common/workspaceTrust.js';
import { hasKey } from '../../../base/common/types.js';

import { type IAgentConnection } from '../common/agentService.js';
import { resolveRemoteAgentHostTrustAuthorities } from '../common/remoteAgentHostAuthority.js';
import {
	DISCONNECTED_REMOTE_AGENT_HOSTS_STORAGE_KEY,
	IRemoteAgentHostService,
	RemoteAgentHostConnectionStatus,
	RemoteAgentHostAutoConnectSettingId,
	RemoteAgentHostsEnabledSettingId,
	RemoteAgentHostsSettingId,
	WorkspaceRemoteAgentHostsSettingId,
	getEntryTypeConfig,
	parseWebSocketRemoteAgentHostEntries,
	readDisconnectedRemoteAgentHostAddresses,
	type IRemoteAgentHostConnectionAttempt,
	type IRemoteAgentHostConnectionFactory,
	type IRemoteAgentHostConnectionInfo,
	type IRemoteAgentHostConnectOptions,
	type IRemoteAgentHostCreatedConnection,
	type IRemoteAgentHostEntry,
	type IRemoteAgentHostProtocolClient,
	type IRemoteAgentHostPendingConnection,
	type RemoteAgentHostConnectionObserver,
	RemoteAgentHostEntryType,
} from '../common/remoteAgentHostService.js';
import { computeReconnectDelay, hasExhaustedReconnectAttempts } from '../common/reconnectPolicy.js';
import { AgentHostTransportFailureReason, NonReconnectableTransportError } from '../common/state/sessionTransport.js';
import { AGENT_HOST_LABEL_FORMATTER, AGENT_HOST_SCHEME, agentHostAuthority, agentHostLabelFormatter, normalizeRemoteAgentHostAddress } from '../common/agentHostUri.js';
import { getAgentHostSupportedProtocolVersions } from '../common/agentHostProtocolCompatibility.js';
import { type IVscodeUpgradeResult } from '../common/state/protocolUpgrade.js';
import { agentsWindowAgentHostClientInfo, editorWindowAgentHostClientInfo } from '../common/agentHostClientInfo.js';
import { ConnectionDiagnosticBuffer, ConnectionDiagnosticOperation, type ConnectionDiagnosticObserver, type IRemoteConnectionDiagnosticEvent } from '../common/connectionDiagnostics.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { getAgentHostPathStyle } from '../common/agentHostPathStyle.js';
import { AgentHostAuthenticationPendingError } from '../common/agentHostAdvertisedAuthentication.js';
import { PathStyle } from '../common/state/protocol/common/commands.js';
import { WebSocketConnectionFactory } from './webSocketConnectionFactory.js';

const DISPLAY_NAME_STORAGE_PREFIX = 'remoteAgentHost.displayName.';

/** Tracks a single remote connection through its lifecycle. */
interface IConnectionEntry {
	readonly store: DisposableStore;
	readonly observer?: RemoteAgentHostConnectionObserver;
	client?: IRemoteAgentHostProtocolClient;
	/**
	 * Optional teardown for the shared-process tunnel that this entry's
	 * transport is using (SSH or dev-tunnels). Tracked separately from
	 * {@link store} because on reconnect the new entry takes ownership of
	 * the same underlying connectionId — running the old teardown would
	 * disconnect the freshly-established tunnel as a side effect.
	 */
	readonly transportDisposable?: IDisposable;
	/** Whether a replacement connection assumes transport teardown ownership. */
	readonly reconnectTransfersTransportOwnership: boolean;
	connected: boolean;
	/** Current connection status for UI display. */
	status: RemoteAgentHostConnectionStatus;
	lastConnectionError?: string;
}

interface IPendingConnectionAttempt {
	readonly promise: Promise<void>;
	readonly info: IRemoteAgentHostPendingConnection;
	/** Dial number within the current retry cycle, starting at one. */
	readonly attemptNumber: number;
	readonly observer?: RemoteAgentHostConnectionObserver;
	readonly previousError?: string;
	/** Also set when a user explicitly joins an automatic attempt already in flight. */
	showError: boolean;
	/** Whether a user explicitly joined this attempt while it was in flight. */
	userJoined: boolean;
}

function disposeEntry(entry: IConnectionEntry): void {
	entry.store.dispose();
	entry.transportDisposable?.dispose();
}

/**
 * Whether a failed connection attempt must not be retried automatically.
 *
 * A transport that declared itself non-reconnectable, and anything the user
 * cancelled or refused, are decisions rather than transient faults. Retrying
 * them re-prompts the person who just declined — the SSH host-key flow surfaces
 * both, as a cancellation and as a denial converted by its factory.
 */
function isTerminalConnectError(err: unknown): boolean {
	return err instanceof NonReconnectableTransportError || isCancellationError(err);
}

function isAuthenticationFailureReason(reason: AgentHostTransportFailureReason | undefined): boolean {
	return reason === AgentHostTransportFailureReason.AuthenticationFailed || reason === AgentHostTransportFailureReason.SSHAuthenticationFailed;
}

/**
 * Prefix for a connection failure log line; the error is logged after the colon.
 * Only WebSocket entries take their address and connection token from user
 * settings, so only those get a hint to check them.
 */
function formatConnectionFailure(action: string, address: string, entry: IRemoteAgentHostEntry): string {
	const hint = entry.connection.type === RemoteAgentHostEntryType.WebSocket ? ' (verify the address and connection token)' : '';
	return `[RemoteAgentHost] Failed to ${action} ${address}${hint}:`;
}

export class RemoteAgentHostService extends Disposable implements IRemoteAgentHostService {
	private readonly _diagnostics = new ConnectionDiagnosticBuffer();

	getConnectionDiagnostics(): readonly IRemoteConnectionDiagnosticEvent[] {
		return this._diagnostics.getEvents();
	}

	private static readonly ConnectionWaitTimeout = 10000;
	/**
	 * How long to wait for a server-upgrade trigger to be acknowledged.
	 * The CLI awaits the binary download synchronously before responding,
	 * so this needs to accommodate first-time downloads on slow networks.
	 */
	private static readonly UpgradeRequestTimeout = 5 * 60 * 1000;

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeConnections = this._register(new Emitter<void>());
	readonly onDidChangeConnections = this._onDidChangeConnections.event;
	private readonly _onDidChangeDisplayName = this._register(new Emitter<string>());
	readonly onDidChangeDisplayName = this._onDidChangeDisplayName.event;
	private readonly _onDidChangePendingConnections = this._register(new Emitter<void>());
	readonly onDidChangePendingConnections = this._onDidChangePendingConnections.event;

	private readonly _entries = new Map<string, IConnectionEntry>();
	private readonly _connectionFactories = new Map<RemoteAgentHostEntryType, IRemoteAgentHostConnectionFactory>();
	private readonly _connectionFactoriesObservable = observableValue(this, [] as readonly IRemoteAgentHostConnectionFactory[]);
	private readonly _autoConnectExclusions = observableValue(this, [] as readonly IObservable<(entry: IRemoteAgentHostEntry) => boolean>[]);
	private readonly _remoteAgentHostsEnabled: IObservable<boolean>;
	private readonly _remoteAgentHostsAutoConnect: IObservable<boolean>;
	private readonly _configuredEntries = derived(this, reader => {
		let entries: IRemoteAgentHostEntry[] = [];
		for (const factory of this._connectionFactoriesObservable.read(reader)) {
			for (const entry of factory.entries.read(reader)) {
				entries = this._upsertEntry(entries, entry);
			}
		}
		return entries;
	});
	private readonly _knownEntries = derived(this, reader => {
		let entries: IRemoteAgentHostEntry[] = [];
		for (const factory of this._connectionFactoriesObservable.read(reader)) {
			for (const entry of (factory.knownEntries ?? factory.entries).read(reader)) {
				entries = this._upsertEntry(entries, entry);
			}
		}
		return entries;
	});
	readonly onDidChangeConfiguredEntries = Event.fromObservableLight(this._configuredEntries);
	private readonly _trustAuthorityMappings = this._register(new DisposableMap<string, IDisposable>());
	private readonly _trustAuthorityMappingKeys = new Map<string, string>();
	private readonly _trustRemoteAuthorities = new Map<string, readonly string[]>();
	/** In-flight connection attempts, keyed by normalized address. */
	private readonly _pendingConnects = new Map<string, IPendingConnectionAttempt>();
	/**
	 * Protocol clients held alive while an explicit reconnect acquires their
	 * replacement. This prevents an SSH/WSL relay release from tearing down
	 * shared bootstrap state in the gap before the replacement lease exists.
	 */
	private readonly _retainedReconnectEntries = new Map<string, IConnectionEntry>();

	get pendingConnections(): readonly IRemoteAgentHostPendingConnection[] {
		if (this._store.isDisposed || !this._remoteAgentHostsEnabled.get()) {
			return [];
		}
		const configured = new Set(this._configuredEntries.get().map(entry => this._entryAddress(entry)));
		return [...this._pendingConnects.values()].filter(attempt => configured.has(attempt.info.address)).map(attempt => attempt.info);
	}
	private readonly _names = new Map<string, string>();
	private readonly _displayNameOwners = new Map<string, { readonly name: IObservable<string | undefined>; readonly setName: (name: string | undefined) => void }>();
	private readonly _tokens = new Map<string, string | undefined>();
	private readonly _pathStyles = new Map<string, PathStyle>();
	private readonly _pendingConnectionWaits = new Map<string, DeferredPromise<IRemoteAgentHostConnectionInfo>>();
	/** Errors from reconnects that could not start a dial. */
	private readonly _failedReconnects = new Map<string, Error>();
	/** Pending reconnect timeouts, keyed by normalized address. */
	private readonly _reconnectTimeouts = new Map<string, ReturnType<typeof setTimeout>>();
	/** Current reconnect attempt count per address for exponential backoff. */
	private readonly _reconnectAttempts = new Map<string, number>();
	/**
	 * Dials per address since the connection was last established or a user
	 * started a new dial. Unlike {@link _reconnectAttempts}, the drop that
	 * starts automatic recovery does not count, so its first dial is number one.
	 */
	private readonly _dialAttempts = new Map<string, number>();
	/**
	 * Per-address {@link ILabelService} formatter handles for the
	 * {@link AGENT_HOST_SCHEME}. The formatter advertises the entry's
	 * human-readable name as the host label so any UI looking up the host
	 * label for an agent host URI gets the friendly name.
	 */
	private readonly _labelFormatters = new Map<string, { readonly name: string; readonly pathStyle: PathStyle | undefined; readonly disposable: IDisposable }>();

	protected get clientInfo() {
		return editorWindowAgentHostClientInfo;
	}

	/** The setting listing the WebSocket hosts this window dials. */
	protected get webSocketEntriesSettingId(): string {
		return RemoteAgentHostsSettingId;
	}

	/** Whether this window skips the WebSocket hosts the user disconnected, which stay listed in their setting. */
	protected get skipsDisconnectedWebSocketHosts(): boolean {
		return true;
	}

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
		@ILabelService private readonly _labelService: ILabelService,
		@IStorageService private readonly _storageService: IStorageService,
		@IWorkspaceTrustManagementService private readonly _workspaceTrustManagementService: IWorkspaceTrustManagementService,
	) {
		super();

		const aiFeaturesDisabled = observableConfigValue(ChatAIDisabledSettingId, false, this._configurationService);
		const remoteAgentHostsEnabled = observableConfigValue(RemoteAgentHostsEnabledSettingId, true, this._configurationService);
		this._remoteAgentHostsEnabled = derived(this, reader => !aiFeaturesDisabled.read(reader) && remoteAgentHostsEnabled.read(reader));
		this._remoteAgentHostsAutoConnect = observableConfigValue(RemoteAgentHostAutoConnectSettingId, true, this._configurationService);

		this._register(this._storageService.onDidChangeValue(StorageScope.APPLICATION, undefined, this._store)(e => {
			if (!e.key.startsWith(DISPLAY_NAME_STORAGE_PREFIX)) {
				return;
			}
			const address = e.key.slice(DISPLAY_NAME_STORAGE_PREFIX.length);
			const name = this._names.get(address);
			if (name !== undefined) {
				this._updateHostLabelFormatter(address, name);
			}
			this._onDidChangeDisplayName.fire(address);
		}));

		// The service creates these built-in factories, so it owns their
		// lifetime too; `registerConnectionFactory` only manages registry
		// membership so externally-supplied factories stay owned by their producer.
		const rawWebSocketEntries = observableConfigValue<unknown>(this.webSocketEntriesSettingId, [], this._configurationService);
		const webSocketEntries = derived(this, reader => parseWebSocketRemoteAgentHostEntries(rawWebSocketEntries.read(reader)));
		const disconnectedAddresses = this.skipsDisconnectedWebSocketHosts
			? observableFromEvent(
				this,
				this._storageService.onDidChangeValue(StorageScope.APPLICATION, DISCONNECTED_REMOTE_AGENT_HOSTS_STORAGE_KEY, this._store),
				() => readDisconnectedRemoteAgentHostAddresses(this._storageService),
			)
			: constObservable<ReadonlySet<string>>(new Set());
		this._register(this.registerConnectionFactory(this._register(this._instantiationService.createInstance(WebSocketConnectionFactory,
			RemoteAgentHostEntryType.WebSocket,
			derived(this, reader => {
				const disconnected = disconnectedAddresses.read(reader);
				return webSocketEntries.read(reader).filter(entry => !disconnected.has(this._entryAddress(entry)));
			}),
			() => this.clientInfo,
			webSocketEntries,
		))));
		this._register(autorun(reader => {
			this._configuredEntries.read(reader);
			this._remoteAgentHostsEnabled.read(reader);
			this._remoteAgentHostsAutoConnect.read(reader);
			for (const excludes of this._autoConnectExclusions.read(reader)) {
				excludes.read(reader);
			}
			this._reconcileConnections();
		}));
		this._register(autorun(reader => {
			this._reconcileTrustAuthorityMappings(this._knownEntries.read(reader));
		}));

	}

	private _reconcileTrustAuthorityMappings(entries: readonly IRemoteAgentHostEntry[]): void {
		if (this._store.isDisposed || !this._workspaceTrustManagementService?.registerTrustAuthorityMapping) {
			return;
		}
		const desiredAddresses = new Set<string>();
		for (const entry of entries) {
			const remoteAuthorities = resolveRemoteAgentHostTrustAuthorities(entry, entries);
			if (!remoteAuthorities) {
				continue;
			}
			const address = this._entryAddress(entry);
			desiredAddresses.add(address);
			const authority = agentHostAuthority(address);
			const key = `${authority}\0${remoteAuthorities.primary}\0${remoteAuthorities.alternates.join('\0')}`;
			if (this._trustAuthorityMappingKeys.get(address) === key) {
				continue;
			}
			this._trustAuthorityMappingKeys.set(address, key);
			const authorities = [remoteAuthorities.primary, ...remoteAuthorities.alternates];
			this._trustRemoteAuthorities.set(address, authorities);
			this._entries.get(address)?.client?.setRemoteTrustAuthorities?.(authorities);
			this._trustAuthorityMappings.set(address, this._workspaceTrustManagementService.registerTrustAuthorityMapping({
				scheme: AGENT_HOST_SCHEME,
				authority,
				targetScheme: Schemas.vscodeRemote,
				targetAuthority: remoteAuthorities.primary,
				alternateTargetAuthorities: remoteAuthorities.alternates.length ? remoteAuthorities.alternates : undefined,
			}));
		}
		for (const address of [...this._trustAuthorityMappingKeys.keys()]) {
			if (!desiredAddresses.has(address)) {
				this._trustAuthorityMappingKeys.delete(address);
				this._trustRemoteAuthorities.delete(address);
				this._entries.get(address)?.client?.setRemoteTrustAuthorities?.([]);
				this._trustAuthorityMappings.deleteAndDispose(address);
			}
		}
	}

	getDisplayNameOverride(address: string): string | undefined {
		const owner = this._displayNameOwners.get(normalizeRemoteAgentHostAddress(address));
		if (owner) {
			return owner.name.get();
		}
		return this._storageService.get(`${DISPLAY_NAME_STORAGE_PREFIX}${normalizeRemoteAgentHostAddress(address)}`, StorageScope.APPLICATION);
	}

	setDisplayName(address: string, name: string | undefined): void {
		const owner = this._displayNameOwners.get(normalizeRemoteAgentHostAddress(address));
		if (owner) {
			owner.setName(name?.trim() || undefined);
			return;
		}
		const key = `${DISPLAY_NAME_STORAGE_PREFIX}${normalizeRemoteAgentHostAddress(address)}`;
		const displayName = name?.trim();
		if (displayName) {
			this._storageService.store(key, displayName, StorageScope.APPLICATION, StorageTarget.MACHINE);
		} else {
			this._storageService.remove(key, StorageScope.APPLICATION);
		}
	}

	registerDisplayName(address: string, name: IObservable<string | undefined>, setName: (name: string | undefined) => void): IDisposable {
		address = normalizeRemoteAgentHostAddress(address);
		if (this._displayNameOwners.has(address)) {
			throw new Error('A display-name owner is already registered for this host.');
		}
		const owner = { name, setName };
		this._displayNameOwners.set(address, owner);
		const update = () => {
			const defaultName = this._names.get(address);
			if (defaultName !== undefined) {
				this._updateHostLabelFormatter(address, defaultName);
			}
			this._onDidChangeDisplayName.fire(address);
		};
		const observer = autorun(reader => {
			name.read(reader);
			update();
		});
		return toDisposable(() => {
			observer.dispose();
			if (this._displayNameOwners.get(address) === owner) {
				this._displayNameOwners.delete(address);
				update();
			}
		});
	}

	private _entryAddress(entry: IRemoteAgentHostEntry): string {
		const config = getEntryTypeConfig(entry.connection.type);
		const address = config.address(entry.connection);
		return config.normalizedAddress ? normalizeRemoteAgentHostAddress(address) : address;
	}

	private _normalizeEntry(entry: IRemoteAgentHostEntry): IRemoteAgentHostEntry {
		const config = getEntryTypeConfig(entry.connection.type);
		// `hasKey` narrows the connection union for the spread below;
		// `normalizedAddress` is the actual policy (only tunnels opt out).
		if (!config.normalizedAddress || !hasKey(entry.connection, { address: true })) {
			return entry;
		}
		return { ...entry, connection: { ...entry.connection, address: normalizeRemoteAgentHostAddress(entry.connection.address) } };
	}

	get connections(): readonly IRemoteAgentHostConnectionInfo[] {
		const result: IRemoteAgentHostConnectionInfo[] = [];
		for (const [address, entry] of this._entries) {
			const pathStyle = this._pathStyles.get(address);
			result.push({
				address,
				name: this.getDisplayNameOverride(address) ?? this._names.get(address) ?? address,
				clientId: entry.client?.clientId,
				defaultDirectory: entry.client?.defaultDirectory,
				status: entry.status,
				...(entry.lastConnectionError ? { lastConnectionError: entry.lastConnectionError } : {}),
				...(pathStyle === undefined ? {} : { pathStyle }),
			});
		}
		return result;
	}

	get configuredEntries(): readonly IRemoteAgentHostEntry[] {
		return this._configuredEntries.get().map(entry => this._normalizeEntry(entry));
	}

	registerConnectionFactory(factory: IRemoteAgentHostConnectionFactory): IDisposable {
		if (this._connectionFactories.has(factory.kind)) {
			throw new Error(`A remote agent host connection factory is already registered for ${factory.kind}.`);
		}

		this._connectionFactories.set(factory.kind, factory);
		this._connectionFactoriesObservable.set([...this._connectionFactories.values()], undefined);
		return toDisposable(() => {
			if (this._connectionFactories.get(factory.kind) === factory) {
				this._connectionFactories.delete(factory.kind);
				this._connectionFactoriesObservable.set([...this._connectionFactories.values()], undefined);
			}
		});
	}

	registerAutoConnectExclusion(excludes: IObservable<(entry: IRemoteAgentHostEntry) => boolean>): IDisposable {
		this._autoConnectExclusions.set([...this._autoConnectExclusions.get(), excludes], undefined);
		return toDisposable(() => this._autoConnectExclusions.set(this._autoConnectExclusions.get().filter(candidate => candidate !== excludes), undefined));
	}

	getConnection(address: string): IAgentConnection | undefined {
		const normalized = normalizeRemoteAgentHostAddress(address);
		const entry = this._entries.get(normalized);
		return entry?.connected ? entry.client : undefined;
	}

	getConnectionByAuthority(authority: string): IAgentConnection | undefined {
		for (const [address, entry] of this._entries) {
			if (entry.connected && agentHostAuthority(address) === authority) {
				return entry.client;
			}
		}
		return undefined;
	}

	getEntryByAddress(address: string): IRemoteAgentHostEntry | undefined {
		const normalized = normalizeRemoteAgentHostAddress(address);
		return this.configuredEntries.find(
			entry => this._entryAddress(entry) === normalized
		);
	}

	async triggerServerUpgrade(address: string, method: string): Promise<IVscodeUpgradeResult> {
		const normalized = normalizeRemoteAgentHostAddress(address);
		const client = this._entries.get(normalized)?.client;
		if (!client) {
			throw new Error(`No usable remote agent host client found for ${address}.`);
		}
		// The protocol client may be in any state: it might have completed
		// the handshake (Connected) or it might be sitting on an
		// `incompatible` failure with the transport still open. Either way
		// we send the upgrade request as a raw JSON-RPC call using the
		// method name the host advertised in its `_meta` payload; the
		// server handler allows it pre-`initialize`.
		const result = await raceTimeout(
			client.triggerVscodeUpgrade(method),
			RemoteAgentHostService.UpgradeRequestTimeout,
		);
		if (result === undefined) {
			throw new Error(`Server upgrade request timed out after ${RemoteAgentHostService.UpgradeRequestTimeout}ms.`);
		}
		return result;
	}

	reconnect(address: string, userInitiated = true): void {
		if (this._store.isDisposed || !this._remoteAgentHostsEnabled.get()) {
			return;
		}
		const normalized = normalizeRemoteAgentHostAddress(address);
		// A dial already in flight is itself a fresh attempt, so neither a
		// retry nor a user request gains anything by tearing it down and
		// starting a second one — that is what produced concurrent remote
		// bootstraps. Join it instead. A user-initiated request still restores
		// the retry budget, so pressing reconnect while a slow bootstrap runs
		// is not silently useless if that bootstrap ultimately fails. Dial
		// numbering continues from the joined dial.
		const pending = this._pendingConnects.get(normalized);
		if (pending) {
			if (userInitiated) {
				pending.showError = true;
				pending.userJoined = true;
				this._failedReconnects.delete(normalized);
				this._cancelReconnect(normalized);
				this._reconnectAttempts.delete(normalized);
			}
			return;
		}
		this._failedReconnects.delete(normalized);

		const configuredEntry = this._configuredEntries.get().find(
			entry => this._entryAddress(entry) === normalized
		);
		if (!configuredEntry) {
			this._failedReconnects.set(normalized, new Error(`No remote agent host entry is staged for ${normalized}.`));
			return;
		}
		if (!this._connectionFactories.has(configuredEntry.connection.type)) {
			this._failedReconnects.set(normalized, new Error(`No connection factory is registered for ${configuredEntry.connection.type}.`));
			return;
		}

		const entryToReconnect = {
			...configuredEntry,
			connectionToken: this._tokens.get(normalized) ?? configuredEntry.connectionToken,
		};

		// Cancel any pending reconnect
		this._cancelReconnect(normalized);
		if (userInitiated) {
			// An automatic retry must not resurrect its own exhausted attempt budget.
			this._resetReconnectAttempts(normalized);
		}

		// Tear down existing connection if present
		const entry = this._entries.get(normalized);
		if (entry && (userInitiated || !entry.lastConnectionError)) {
			this._entries.delete(normalized);
			// An explicit redial can still belong to the pending connect/recovery.
			if (entry.connected) {
				entry.observer?.('disposed');
			}
			this._retainedReconnectEntries.set(normalized, entry);
			this._onDidChangeConnections.fire();
		}

		// Start fresh connection attempt
		void this._connectTo(entryToReconnect, { userInitiated });
	}

	/**
	 * Skips a protocol client's pending backoff, or starts a fresh user-initiated dial.
	 */
	reconnectNow(address: string): void {
		const normalized = normalizeRemoteAgentHostAddress(address);
		if (this._entries.get(normalized)?.client?.reconnectNow()) {
			return;
		}
		this.reconnect(normalized, true);
	}

	async waitForConnection(address: string): Promise<IRemoteAgentHostConnectionInfo> {
		if (this._store.isDisposed) {
			throw new Error('Remote agent host service is disposed.');
		}
		if (!this._remoteAgentHostsEnabled.get()) {
			throw new Error('Remote agent host connections are not enabled.');
		}

		const normalizedAddress = normalizeRemoteAgentHostAddress(address);
		const existingConnection = this._getConnectionInfo(normalizedAddress);
		if (existingConnection) {
			return existingConnection;
		}
		const entry = this._entries.get(normalizedAddress);
		if (entry && RemoteAgentHostConnectionStatus.isIncompatible(entry.status) && !this._pendingConnects.has(normalizedAddress)) {
			throw new Error(entry.status.message);
		}
		const reconnectFailure = this._failedReconnects.get(normalizedAddress);
		if (reconnectFailure) {
			throw reconnectFailure;
		}

		const wait = this._getOrCreateConnectionWait(normalizedAddress);

		// Follow an in-flight dial rather than a wall clock. Establishment cost
		// varies by kind — an SSH host may install the remote CLI first, taking
		// far longer than a WebSocket dial — and a timeout here would report
		// failure while that attempt keeps running and later succeeds. The
		// timeout only guards the case where nothing is in flight to follow.
		const pendingConnect = this._pendingConnects.get(normalizedAddress);
		if (pendingConnect) {
			await Promise.race([pendingConnect.promise, wait.p]);
			const connected = this._getConnectionInfo(normalizedAddress);
			if (connected) {
				return connected;
			}
			// The dial finished without producing a usable connection: surface
			// the reason it recorded rather than waiting out the timeout.
			return wait.p;
		}
		if (entry?.client && RemoteAgentHostConnectionStatus.isReconnecting(entry.status)) {
			return wait.p;
		}

		const connection = await raceTimeout(wait.p, RemoteAgentHostService.ConnectionWaitTimeout, () => {
			this._pendingConnectionWaits.delete(normalizedAddress);
		});
		if (!connection) {
			throw new Error(`Timed out connecting to ${normalizedAddress}`);
		}

		return connection;
	}

	async removeRemoteAgentHost(address: string): Promise<void> {
		const normalized = normalizeRemoteAgentHostAddress(address);
		// Eagerly clear in-memory state so the UI updates immediately
		// (the config change listener will reconcile, but this is instant).
		// A host that stays configured, such as a disconnected tunnel, keeps its
		// name, token, path style and label: only reconciliation sets them, so
		// reconnecting it would otherwise show its address instead of its name.
		if (!this._configuredEntries.get().some(entry => this._entryAddress(entry) === normalized)) {
			this._names.delete(normalized);
			this._tokens.delete(normalized);
			this._pathStyles.delete(normalized);
			this._clearHostLabelFormatter(normalized);
		}
		this._failedReconnects.delete(normalized);
		this._cancelReconnect(normalized);
		this._resetReconnectAttempts(normalized);
		this._removeConnection(normalized);
	}

	private _removeConnection(address: string): void {
		const pending = this._pendingConnects.get(address);
		if (pending) {
			this._pendingConnects.delete(address);
			pending.observer?.('disposed');
			this._rejectPendingConnectionWait(address, new CancellationError());
			this._onDidChangePendingConnections.fire();
		}
		const entry = this._entries.get(address);
		if (entry) {
			this._entries.delete(address);
			entry.observer?.('disposed');
			disposeEntry(entry);
			this._rejectPendingConnectionWait(address, new Error(`Connection closed: ${address}`));
			this._onDidChangeConnections.fire();
		}
		this._disposeRetainedReconnectEntry(address, true);
	}

	private _disposeRetainedReconnectEntry(address: string, disposeTransport: boolean): void {
		const entry = this._retainedReconnectEntries.get(address);
		if (!entry) {
			return;
		}
		this._retainedReconnectEntries.delete(address);
		entry.store.dispose();
		if (disposeTransport || !entry.reconnectTransfersTransportOwnership) {
			entry.transportDisposable?.dispose();
		}
	}

	notifyConnectionClosed(address: string): void {
		const normalized = normalizeRemoteAgentHostAddress(address);
		const entry = this._entries.get(normalized);
		if (entry?.client) {
			this._logService.info(`[RemoteAgentHost] notifyConnectionClosed: notifying protocol client for ${normalized}`);
			entry.client.notifyTransportClosed();
		} else {
			this._logService.info(`[RemoteAgentHost] notifyConnectionClosed: no active client found for ${normalized}`);
		}
	}

	private _reconcileConnections(): void {
		// Disposing a factory invalidates its `entries` observable, which can
		// re-enter this autorun while the service is tearing down. Reconciling
		// then would re-register state the dispose path has already cleared.
		if (this._store.isDisposed) {
			return;
		}
		if (this._pendingConnects.size) {
			this._onDidChangePendingConnections.fire();
		}

		if (!this._remoteAgentHostsEnabled.get()) {
			for (const address of this._pendingConnects.keys()) {
				this._cancelReconnect(address);
				this._removeConnection(address);
			}
			// Disconnect all when disabled
			for (const address of [...this._entries.keys()]) {
				this._cancelReconnect(address);
				this._removeConnection(address);
			}
			this._names.clear();
			this._tokens.clear();
			this._pathStyles.clear();
			this._reconnectAttempts.clear();
			this._dialAttempts.clear();
			// Drop label formatters for entries no longer represented by an active connection.
			for (const address of [...this._labelFormatters.keys()]) {
				this._clearHostLabelFormatter(address);
			}
			return;
		}

		const configuredEntries = this._configuredEntries.get();
		const entriesWithAddress = configuredEntries.map(entry => ({ entry, address: this._entryAddress(entry) }));
		const desired = new Set(entriesWithAddress.map(e => e.address));
		for (const address of this._pendingConnects.keys()) {
			if (!desired.has(address)) {
				this._cancelReconnect(address);
				this._resetReconnectAttempts(address);
				this._removeConnection(address);
			}
		}
		// An exclusion can start to match while its entry dials automatically, e.g. when it is registered after the entry's
		// factory. Dials the user started or joined continue.
		for (const [address, attempt] of [...this._pendingConnects]) {
			const entry = entriesWithAddress.find(candidate => candidate.address === address)?.entry;
			if (entry && !attempt.info.userInitiated && !attempt.userJoined && this._isAutoConnectExcluded(entry)) {
				this._cancelReconnect(address);
				this._resetReconnectAttempts(address);
				this._removeConnection(address);
			}
		}

		this._logService.info(`[RemoteAgentHost] Reconciling: desired=[${[...desired].join(', ')}], current=[${[...this._entries.keys()].map(a => `${a}(${this._entries.get(a)!.connected ? 'connected' : 'pending'})`).join(', ')}]`);

		// Update name map and detect name changes for existing connections
		let namesChanged = false;
		const oldNames = new Map(this._names);
		this._names.clear();
		this._tokens.clear();
		for (const { entry, address } of entriesWithAddress) {
			this._names.set(address, entry.name);
			this._tokens.set(address, entry.connectionToken);
			this._updateHostLabelFormatter(address, entry.name);
			if (this._entries.has(address) && oldNames.get(address) !== entry.name) {
				namesChanged = true;
			}
		}

		// Drop formatters for addresses that are no longer configured.
		for (const address of [...this._labelFormatters.keys()]) {
			if (!desired.has(address)) {
				this._pathStyles.delete(address);
				this._clearHostLabelFormatter(address);
			}
		}

		// Remove connections no longer exposed by a factory.
		for (const address of [...this._entries.keys()]) {
			if (!desired.has(address)) {
				this._logService.info(`[RemoteAgentHost] Disconnecting from ${address}`);
				this._cancelReconnect(address);
				this._resetReconnectAttempts(address);
				this._removeConnection(address);
			}
		}

		// Add entry-driven connection kinds.
		for (const { entry, address } of entriesWithAddress) {
			// This gate becomes redundant once every entry type has a registered factory.
			if (!this._entries.has(address) && !this._pendingConnects.has(address) && this._shouldAutoConnect(entry)) {
				void this._connectTo(entry, { userInitiated: false });
			}
		}

		// If only names changed (no add/remove), notify so the UI updates
		if (namesChanged) {
			this._onDidChangeConnections.fire();
		}
	}

	private _connectTo(entryToConnect: IRemoteAgentHostEntry, options: IRemoteAgentHostConnectOptions): Promise<void> {
		if (this._store.isDisposed) {
			return Promise.resolve();
		}
		const entryToCreate = this._normalizeEntry(entryToConnect);
		const address = this._entryAddress(entryToCreate);
		const existingPendingConnect = this._pendingConnects.get(address);
		if (existingPendingConnect) {
			return existingPendingConnect.promise;
		}

		const pendingConnect = new DeferredPromise<void>();
		const factory = this._connectionFactories.get(entryToCreate.connection.type);
		const userInitiated = factory?.getPendingConnectionInitiation?.(entryToCreate) ?? options.userInitiated;
		const observer = factory?.getConnectionObserver?.(entryToCreate);
		const previousError = !userInitiated ? this._entries.get(address)?.lastConnectionError : undefined;
		const attemptNumber = (this._dialAttempts.get(address) ?? 0) + 1;
		this._dialAttempts.set(address, attemptNumber);
		const attempt = { promise: pendingConnect.p, info: { address, startedAt: Date.now(), userInitiated }, attemptNumber, observer, previousError, showError: userInitiated || !!previousError, userJoined: false };
		this._pendingConnects.set(address, attempt);
		observer?.('connecting');
		this._onDidChangePendingConnections.fire();
		void (async () => {
			try {
				await this._createAndConnect(entryToCreate, address, options, attempt);
			} catch (err) {
				this._logService.error(`[RemoteAgentHost] Unexpected error connecting to ${address}`, err);
				observer?.(isCancellationError(err) ? 'disposed' : 'failed');
			} finally {
				if (this._pendingConnects.get(address) === attempt) {
					this._pendingConnects.delete(address);
					this._onDidChangePendingConnections.fire();
				}
				void pendingConnect.complete();
			}
		})();
		return pendingConnect.p;
	}

	private async _createAndConnect(entryToCreate: IRemoteAgentHostEntry, address: string, options: IRemoteAgentHostConnectOptions, attempt: IPendingConnectionAttempt): Promise<void> {
		if (this._pendingConnects.get(address) !== attempt) {
			return;
		}
		const observer = attempt.observer;
		if (this._store.isDisposed || !this._remoteAgentHostsEnabled.get()) {
			observer?.('disposed');
			return;
		}

		const factory = this._connectionFactories.get(entryToCreate.connection.type);
		if (!factory) {
			const error = new Error(`No connection factory is registered for ${entryToCreate.connection.type}.`);
			this._logService.error(`[RemoteAgentHost] ${error.message} at ${address}`);
			this._failedReconnects.set(address, error);
			this._rejectPendingConnectionWait(address, error);
			observer?.('failed');
			return;
		}

		// Automatic recovery and entry changes can still race a reconnect. An
		// explicit reconnect keeps its old entry in `_retainedReconnectEntries`
		// until this factory has acquired a replacement lease.
		const existingEntry = this._entries.get(address);
		if (existingEntry) {
			if (attempt.previousError) {
				existingEntry.status = RemoteAgentHostConnectionStatus.connecting;
			} else {
				this._entries.delete(address);
			}
			disposeEntry(existingEntry);
			if (attempt.previousError) {
				this._onDidChangeConnections.fire();
			}
		}

		let createdConnection: IRemoteAgentHostCreatedConnection;
		const attemptId = generateUuid();
		const onDiagnostic: ConnectionDiagnosticObserver = event => this._diagnostics.record(address, { ...event, attemptId });
		const diagnostic = new ConnectionDiagnosticOperation(onDiagnostic, `factory.${entryToCreate.connection.type}`, `userInitiated=${options.userInitiated}`);
		try {
			createdConnection = await factory.createConnection(entryToCreate, { ...options, hasUserJoined: () => attempt.userJoined, onDiagnostic });
			diagnostic.succeeded(`clientId=${createdConnection.connection.clientId}`);
		} catch (err) {
			diagnostic.failed(err);
			if (this._pendingConnects.get(address) !== attempt) {
				return;
			}
			this._disposeRetainedReconnectEntry(address, true);
			this._logService.error(formatConnectionFailure('create a connection to', address, entryToCreate), err);
			// A factory can fail before any client exists — a stopped WSL distro is
			// rejected by its precondition check, never reaching the handshake below.
			// Retain the entry so its status remains visible to consumers.
			const disconnectReason = err instanceof NonReconnectableTransportError ? err.reason : AgentHostTransportFailureReason.Unknown;
			this._entries.set(address, {
				store: new DisposableStore(),
				observer,
				connected: false,
				status: RemoteAgentHostConnectionStatus.disconnectedBecause(disconnectReason),
				lastConnectionError: attempt.showError && !isCancellationError(err) ? toErrorMessage(err) : undefined,
				reconnectTransfersTransportOwnership: false,
			});
			this._rejectPendingConnectionWait(address, err);
			// Clear the in-flight marker before notifying. A consumer may dial again
			// from this notification — an automatic start does — and `reconnect`
			// joins a pending dial rather than racing it. Leaving the marker set
			// would join *this* dial, which has already failed, so the new request
			// would never connect and its `waitForConnection` would never settle.
			// `_connectTo` clears by identity, so a fresh dial started here survives.
			this._pendingConnects.delete(address);
			this._onDidChangePendingConnections.fire();
			// Nothing else reports this failure: no entry was created, so consumers
			// only learn the address became unavailable from this notification.
			this._onDidChangeConnections.fire();
			const willRetry = !isTerminalConnectError(err) && !this._store.isDisposed && this._remoteAgentHostsEnabled.get() && this._scheduleReconnect(address, entryToCreate.connectionToken);
			this._reportConnectionAttempt(factory, entryToCreate, attempt, { error: err, duringHandshake: false, willRetry });
			if (!willRetry) {
				observer?.(isCancellationError(err) || this._store.isDisposed || !this._remoteAgentHostsEnabled.get() ? 'disposed' : 'failed');
			}
			return;
		}

		if (this._pendingConnects.get(address) !== attempt) {
			createdConnection.connection.dispose();
			createdConnection.transportDisposable?.dispose();
			return;
		}

		if (
			this._store.isDisposed
			|| !this._remoteAgentHostsEnabled.get()
			|| !this._configuredEntries.get().some(entry => this._entryAddress(entry) === address)
			|| this._entries.has(address) && !(attempt.previousError && this._entries.get(address) === existingEntry)
		) {
			observer?.('disposed');
			this._disposeRetainedReconnectEntry(address, true);
			createdConnection.connection.dispose();
			createdConnection.transportDisposable?.dispose();
			this._rejectPendingConnectionWait(address, new Error(`Connection attempt for ${address} was discarded because it is no longer active.`));
			return;
		}

		// The factory has acquired the replacement transport/lease. Releasing
		// the old protocol client now is safe: SSH and WSL still retain their
		// shared session/bootstrap through the new logical lease.
		this._disposeRetainedReconnectEntry(address, false);

		const store = new DisposableStore();
		const client = store.add(createdConnection.connection);
		const remoteTrustAuthorities = this._trustRemoteAuthorities.get(address);
		if (remoteTrustAuthorities?.length) {
			client.setRemoteTrustAuthorities?.(remoteTrustAuthorities);
		}
		store.add(client.onDidConnectionDiagnostic(event => this._diagnostics.record(address, event)));
		const entry: IConnectionEntry = {
			store,
			observer,
			client,
			transportDisposable: createdConnection.transportDisposable,
			reconnectTransfersTransportOwnership: createdConnection.reconnectTransfersTransportOwnership ?? false,
			connected: false,
			status: RemoteAgentHostConnectionStatus.connecting,
			lastConnectionError: attempt.previousError,
		};
		this._entries.set(address, entry);

		// Guard against stale callbacks: only act if the
		// current entry for this address is still the one we created.
		const isCurrentEntry = () => this._entries.get(address) === entry;

		store.add(client.onDidClose(reason => {
			if (!isCurrentEntry()) {
				return;
			}
			// Only the protocol client reports `reconnecting`, so this close ends its own recovery.
			const clientRecoveryEnded = RemoteAgentHostConnectionStatus.isReconnecting(entry.status);
			this._logService.warn(`[RemoteAgentHost] Connection closed: ${address} (reason: ${reason ?? AgentHostTransportFailureReason.Unknown})`);
			observer?.('reconnecting');
			entry.connected = false;
			entry.status = RemoteAgentHostConnectionStatus.disconnectedBecause(reason ?? AgentHostTransportFailureReason.Unknown);
			entry.lastConnectionError = isAuthenticationFailureReason(reason)
				? reason === AgentHostTransportFailureReason.SSHAuthenticationFailed
					? localize('remoteAgentHost.sshAuthenticationFailed', "SSH authentication failed. Check your username, key, or SSH agent, then reconnect.")
					: localize('remoteAgentHost.authenticationFailed', "Authentication failed. Reconnect to sign in again.")
				: undefined;
			entry.client = undefined;
			disposeEntry(entry);
			this._onDidChangeConnections.fire();
			// A client that was reconnecting owned this outage's retry budget and
			// re-establishes the transport as a rebuild would, so its close is
			// final: a rebuild would grant a new client a fresh budget, and the
			// host would never settle as disconnected. Only a close without
			// client recovery is rebuilt from scratch.
			if (createdConnection.reconnectManagedByClient || clientRecoveryEnded || isAuthenticationFailureReason(reason)) {
				if (clientRecoveryEnded) {
					this._logService.info(`[RemoteAgentHost] Not reconnecting to ${address}: the protocol client's reconnect attempts ended`);
				}
				this._rejectPendingConnectionWait(address, new Error(entry.lastConnectionError ?? localize('remoteAgentHost.recoveryClosed', "Connection to {0} closed before recovery completed.", address)));
				observer?.('failed');
			} else if (!this._scheduleReconnect(address, entryToCreate.connectionToken)) {
				observer?.('failed');
			}
		}));

		// Surface self-healing transport drops separately so outer reconnect
		// loops do not replace the protocol client while it restores itself.
		store.add(client.onDidScheduleReconnect(() => {
			// The client stays `reconnecting` across backoff rounds, so only this
			// event reports that the deadline moved.
			if (!isCurrentEntry() || entry.status.kind !== 'reconnecting') {
				return;
			}
			entry.status = RemoteAgentHostConnectionStatus.reconnectingUntil(client.nextReconnectAt);
			this._onDidChangeConnections.fire();
		}));
		store.add(client.onDidChangeConnectionState(state => {
			if (!isCurrentEntry()) {
				return;
			}
			switch (state) {
				case 'reconnecting':
					observer?.('reconnecting');
					entry.connected = false;
					entry.status = RemoteAgentHostConnectionStatus.reconnectingUntil(client.nextReconnectAt);
					this._onDidChangeConnections.fire();
					break;
				case 'connected':
					observer?.('connected');
					this._updateHostPathStyle(address, client);
					entry.connected = true;
					entry.status = RemoteAgentHostConnectionStatus.connected;
					entry.lastConnectionError = undefined;
					// A soft reconnect that restores the transport settles any
					// wait started before the drop, which would otherwise sit
					// until its timeout even though the host is reachable again.
					this._resetReconnectAttempts(address);
					this._resolvePendingConnectionWait(address);
					this._onDidChangeConnections.fire();
					break;
				case 'connecting':
				case 'closed':
					break;
				case 'incompatible': {
					const wasReconnecting = RemoteAgentHostConnectionStatus.isReconnecting(entry.status);
					const message = localize('remoteAgentHost.protocolIncompatible', "The remote agent host does not support this client's protocol versions.");
					observer?.('failed');
					entry.connected = false;
					entry.status = RemoteAgentHostConnectionStatus.fromConnectError(client.connectionError, getAgentHostSupportedProtocolVersions())
						?? RemoteAgentHostConnectionStatus.incompatible(message, getAgentHostSupportedProtocolVersions());
					entry.lastConnectionError = undefined;
					this._resetReconnectAttempts(address);
					if (wasReconnecting) {
						this._rejectPendingConnectionWait(address, client.connectionError ?? new Error(message));
					}
					this._onDidChangeConnections.fire();
					break;
				}
			}
		}));

		try {
			this._logService.info(`[RemoteAgentHost] Connecting to ${address}`);
			this._onDidChangeConnections.fire();
			await client.connect();
			if (store.isDisposed || !isCurrentEntry()) {
				if (!store.isDisposed) {
					disposeEntry(entry);
				}
				return; // removed before connect resolved
			}
			this._logService.info(`[RemoteAgentHost] Connected to ${address}`);
			observer?.('connected');
			this._updateHostPathStyle(address, client);
			entry.connected = true;
			entry.status = RemoteAgentHostConnectionStatus.connected;
			entry.lastConnectionError = undefined;
			this._resetReconnectAttempts(address);
			this._resolvePendingConnectionWait(address);
			this._onDidChangeConnections.fire();
			this._reportConnectionAttempt(factory, entryToCreate, attempt, undefined);
		} catch (err) {
			if (!isCurrentEntry()) {
				if (!store.isDisposed) {
					disposeEntry(entry);
				}
				return;
			}

			// Protocol version mismatch is a deterministic, user-visible
			// failure: the host explicitly told us it cannot speak our
			// version. Surface it as `incompatible` (so the workspace picker
			// can show the message) and keep the entry around — futile
			// reconnect attempts would just spin until the user upgrades
			// either side, so leave recovery to the manual `Reconnect`
			// action in the picker.
			const incompatible = RemoteAgentHostConnectionStatus.fromConnectError(err, getAgentHostSupportedProtocolVersions());
			if (incompatible) {
				observer?.('failed');
				this._logService.warn(`[RemoteAgentHost] Incompatible with ${address}: ${incompatible.kind === 'incompatible' ? incompatible.message : ''}`);
				entry.status = incompatible;
				entry.lastConnectionError = undefined;
				this._resetReconnectAttempts(address);
				this._rejectPendingConnectionWait(address, err);
				this._onDidChangeConnections.fire();
				this._reportConnectionAttempt(factory, entryToCreate, attempt, { error: err, duringHandshake: true, willRetry: false });
				return;
			}

			if (err instanceof AgentHostAuthenticationPendingError) {
				this._logService.info(`[RemoteAgentHost] Waiting for authentication providers for ${address}`);
			} else {
				this._logService.error(formatConnectionFailure('connect to', address, entryToCreate), err);
			}

			// A transport that dropped mid-handshake leaves the protocol client
			// in `reconnecting` with its own retry already scheduled, and only
			// then rejects this promise. Tearing the entry down here would
			// cancel that retry and lose the client's replay state, so let it
			// restore itself instead of rebuilding from scratch.
			if (RemoteAgentHostConnectionStatus.isReconnecting(entry.status)) {
				this._logService.info(`[RemoteAgentHost] Handshake with ${address} was interrupted; the protocol client is restoring the connection`);
				this._reportConnectionAttempt(factory, entryToCreate, attempt, { error: err, duringHandshake: true, willRetry: true });
				return;
			}

			const disconnectReason = err instanceof NonReconnectableTransportError ? err.reason : AgentHostTransportFailureReason.Unknown;
			entry.status = RemoteAgentHostConnectionStatus.disconnectedBecause(disconnectReason);
			if (!isAuthenticationFailureReason(disconnectReason)) {
				entry.lastConnectionError = attempt.showError && !isCancellationError(err) ? toErrorMessage(err) : undefined;
			}
			entry.client = undefined;
			// Clean up the failed client while retaining its entry and status.
			disposeEntry(entry);
			this._rejectPendingConnectionWait(address, err);
			this._onDidChangeConnections.fire();
			// Schedule reconnect if the address is still configured
			const willRetry = !isAuthenticationFailureReason(disconnectReason) && !createdConnection.reconnectManagedByClient && this._scheduleReconnect(address, entryToCreate.connectionToken);
			this._reportConnectionAttempt(factory, entryToCreate, attempt, { error: err, duringHandshake: true, willRetry });
			if (!willRetry) {
				observer?.('failed');
			}
		}
	}

	private _reportConnectionAttempt(factory: IRemoteAgentHostConnectionFactory, entry: IRemoteAgentHostEntry, attempt: IPendingConnectionAttempt, failure: IRemoteAgentHostConnectionAttempt['failure']): void {
		factory.reportConnectionAttempt?.(entry, {
			userInitiated: attempt.info.userInitiated,
			attempt: attempt.attemptNumber,
			durationMs: Date.now() - attempt.info.startedAt,
			failure,
		});
	}

	/**
	 * Schedule a reconnect attempt with exponential backoff.
	 * Only reconnects if the address remains exposed by a configuration or factory.
	 */
	private _scheduleReconnect(address: string, connectionToken?: string): boolean {
		// Don't reconnect if the address is no longer exposed.
		const configuredEntry = this._configuredEntries.get().find(entry => this._entryAddress(entry) === address);
		if (!configuredEntry) {
			this._logService.info(`[RemoteAgentHost] Not reconnecting to ${address}: no longer configured`);
			return false;
		}

		const reconnectPolicy = getEntryTypeConfig(configuredEntry.connection.type).reconnect;
		if (!reconnectPolicy.autoRestore) {
			this._logService.info(`[RemoteAgentHost] Not reconnecting to ${address}: automatic restore is disabled`);
			return false;
		}
		if (getEntryTypeConfig(configuredEntry.connection.type).dialedFromEntries && !this._shouldAutoConnect(configuredEntry)) {
			this._logService.info(`[RemoteAgentHost] Not reconnecting to ${address}: automatic connection is disabled`);
			return false;
		}

		// Check the recorded count before adding this attempt, so a policy of
		// `maxAttempts: n` actually performs n attempts rather than n - 1.
		const previousAttempts = this._reconnectAttempts.get(address) ?? 0;
		if (hasExhaustedReconnectAttempts(reconnectPolicy, previousAttempts)) {
			this._diagnostics.record(address, { operationId: generateUuid(), phase: 'factory.retry', outcome: 'info', timestamp: Date.now(), detail: `exhausted after ${previousAttempts} attempts` });
			this._logService.warn(`[RemoteAgentHost] Stopped reconnecting to ${address}: reached attempt limit (${previousAttempts})`);
			return false;
		}

		const attempt = previousAttempts + 1;
		this._reconnectAttempts.set(address, attempt);

		const delay = computeReconnectDelay(reconnectPolicy, attempt);
		this._diagnostics.record(address, { operationId: generateUuid(), phase: 'factory.retry', outcome: 'info', timestamp: Date.now(), detail: `attempt=${attempt}; delayMs=${delay}; nextAttemptAt=${new Date(Date.now() + delay).toISOString()}` });

		this._logService.info(`[RemoteAgentHost] Scheduling reconnect to ${address} in ${delay}ms (attempt ${attempt})`);

		this._cancelReconnect(address);
		const timeout = setTimeout(() => {
			this._reconnectTimeouts.delete(address);
			const currentEntry = this._configuredEntries.get().find(entry => this._entryAddress(entry) === address);
			if (currentEntry && (!getEntryTypeConfig(currentEntry.connection.type).dialedFromEntries || this._shouldAutoConnect(currentEntry))) {
				void this._connectTo({
					...currentEntry,
					connectionToken: connectionToken ?? this._tokens.get(address) ?? currentEntry.connectionToken,
				}, { userInitiated: false });
			}
		}, delay);
		this._reconnectTimeouts.set(address, timeout);
		return true;
	}

	private _shouldAutoConnect(entry: IRemoteAgentHostEntry): boolean {
		const config = getEntryTypeConfig(entry.connection.type);
		return config.dialedFromEntries
			&& (!config.autoConnectGated || this._remoteAgentHostsAutoConnect.get())
			&& !this._isAutoConnectExcluded(entry);
	}

	private _isAutoConnectExcluded(entry: IRemoteAgentHostEntry): boolean {
		return this._autoConnectExclusions.get().some(excludes => excludes.get()(entry));
	}

	/** Cancel a pending reconnect timeout for the given address. */
	private _cancelReconnect(address: string): void {
		const timeout = this._reconnectTimeouts.get(address);
		if (timeout !== undefined) {
			clearTimeout(timeout);
			this._reconnectTimeouts.delete(address);
		}
	}

	/** Starts a new retry cycle: restores the retry budget and restarts dial numbering. */
	private _resetReconnectAttempts(address: string): void {
		this._reconnectAttempts.delete(address);
		this._dialAttempts.delete(address);
	}

	private _getConnectionInfo(address: string): IRemoteAgentHostConnectionInfo | undefined {
		return this.connections.find(connection => connection.address === address && RemoteAgentHostConnectionStatus.isConnected(connection.status));
	}

	private _upsertEntry(entries: readonly IRemoteAgentHostEntry[], entry: IRemoteAgentHostEntry): IRemoteAgentHostEntry[] {
		const address = this._entryAddress(entry);
		const existingIndex = entries.findIndex(candidate => this._entryAddress(candidate) === address);
		return existingIndex === -1
			? [...entries, entry]
			: entries.map((candidate, index) => index === existingIndex ? entry : candidate);
	}

	private _getOrCreateConnectionWait(address: string): DeferredPromise<IRemoteAgentHostConnectionInfo> {
		let wait = this._pendingConnectionWaits.get(address);
		if (wait) {
			return wait;
		}

		// If the connection is already available (fast connect resolved before
		// the caller called us), return an immediately-completed wait.
		const existingConnection = this._getConnectionInfo(address);
		if (existingConnection) {
			const immediateWait = new DeferredPromise<IRemoteAgentHostConnectionInfo>();
			immediateWait.complete(existingConnection);
			return immediateWait;
		}

		wait = new DeferredPromise<IRemoteAgentHostConnectionInfo>();
		// Always-attached handler so a rejection with no awaiter (e.g. the
		// service being disposed while a background dial is in flight) is not
		// reported as an unhandled rejection. Real consumers await `wait.p`
		// and handle their own failures.
		wait.p.then(undefined, () => { /* swallow — each real consumer handles its own await */ });
		this._pendingConnectionWaits.set(address, wait);
		return wait;
	}

	private _resolvePendingConnectionWait(address: string): void {
		const wait = this._pendingConnectionWaits.get(address);
		const connection = this._getConnectionInfo(address);
		if (!wait || !connection) {
			return;
		}

		this._pendingConnectionWaits.delete(address);
		void wait.complete(connection);
	}

	private _rejectPendingConnectionWait(address: string, err: unknown): void {
		const wait = this._pendingConnectionWaits.get(address);
		if (!wait) {
			return;
		}

		this._pendingConnectionWaits.delete(address);
		void wait.error(err);
	}

	/**
	 * Register (or re-register) the {@link AGENT_HOST_SCHEME} label formatter
	 * for the given address so that {@link ILabelService.getHostLabel} resolves
	 * to the entry's human-readable name. Called when an entry is added or its
	 * name changes.
	 */
	private _updateHostLabelFormatter(address: string, name: string): void {
		name = this.getDisplayNameOverride(address) ?? name;
		const pathStyle = this._pathStyles.get(address);
		const existing = this._labelFormatters.get(address);
		if (existing?.name === name && existing.pathStyle === pathStyle) {
			return;
		}
		this._clearHostLabelFormatter(address);
		const authority = agentHostAuthority(address);
		const pathFormatting = pathStyle === undefined
			? AGENT_HOST_LABEL_FORMATTER.formatting
			: agentHostLabelFormatter(authority, pathStyle).formatting;
		const handle = this._labelService.registerFormatter({
			scheme: AGENT_HOST_SCHEME,
			authority,
			priority: true,
			formatting: {
				...pathFormatting,
				workspaceSuffix: name,
			},
		});
		this._labelFormatters.set(address, { name, pathStyle, disposable: handle });
	}

	private _updateHostPathStyle(address: string, connection: IAgentConnection): void {
		const pathStyle = getAgentHostPathStyle(connection);
		if (pathStyle === undefined) {
			this._pathStyles.delete(address);
		} else {
			this._pathStyles.set(address, pathStyle);
		}
		this._updateHostLabelFormatter(address, this._names.get(address) ?? address);
	}

	private _clearHostLabelFormatter(address: string): void {
		const existing = this._labelFormatters.get(address);
		if (existing) {
			existing.disposable.dispose();
			this._labelFormatters.delete(address);
		}
	}

	override dispose(): void {
		for (const timeout of this._reconnectTimeouts.values()) {
			clearTimeout(timeout);
		}
		this._reconnectTimeouts.clear();
		this._reconnectAttempts.clear();
		this._dialAttempts.clear();
		for (const pending of this._pendingConnects.values()) {
			pending.observer?.('disposed');
		}
		this._pendingConnects.clear();
		this._onDidChangePendingConnections.fire();
		for (const [address, wait] of this._pendingConnectionWaits) {
			void wait.error(new Error(`Remote agent host service disposed before connecting to ${address}`));
		}
		this._pendingConnectionWaits.clear();
		for (const entry of this._entries.values()) {
			entry.observer?.('disposed');
			disposeEntry(entry);
		}
		this._entries.clear();
		for (const entry of this._retainedReconnectEntries.values()) {
			entry.observer?.('disposed');
			disposeEntry(entry);
		}
		this._retainedReconnectEntries.clear();
		this._pathStyles.clear();
		for (const handle of this._labelFormatters.values()) {
			handle.disposable.dispose();
		}
		this._labelFormatters.clear();
		this._trustAuthorityMappingKeys.clear();
		this._trustRemoteAuthorities.clear();
		super.dispose();
	}
}

export class EditorWindowRemoteAgentHostService extends RemoteAgentHostService {

	/** Editor windows dial the WebSocket hosts their workspace lists; the user's belong to the Agents window. */
	protected override get webSocketEntriesSettingId(): string {
		return WorkspaceRemoteAgentHostsSettingId;
	}

	/** Disconnects are recorded for the user's hosts, so the hosts a workspace lists are dialed regardless. */
	protected override get skipsDisconnectedWebSocketHosts(): boolean {
		return false;
	}
}

export class AgentsWindowRemoteAgentHostService extends RemoteAgentHostService {

	protected override get clientInfo() {
		return agentsWindowAgentHostClientInfo;
	}
}
