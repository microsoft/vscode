/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, observableSignalFromEvent } from '../../../../base/common/observable.js';
import { isWeb } from '../../../../base/common/platform.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { getEntryAddress, IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostsEnabledSettingId } from '../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { isAgentHostProvider, IAgentHostGroup, IAgentHostSessionsProvider } from '../common/agentHostSessionsProvider.js';
import { ISessionsProvidersService } from './sessionsProvidersService.js';
import { AgentHostFilterConnectionStatus, IAgentHostFilterEntry, IAgentHostFilterService } from '../common/agentHostFilter.js';

const STORAGE_KEY = 'sessions.agentHostFilter.selectedProviderId';

function mapStatus(s: RemoteAgentHostConnectionStatus): AgentHostFilterConnectionStatus {
	switch (s.kind) {
		case 'connected': return AgentHostFilterConnectionStatus.Connected;
		case 'connecting': return AgentHostFilterConnectionStatus.Connecting;
		case 'reconnecting': return AgentHostFilterConnectionStatus.Connecting;
		case 'disconnected':
		case 'incompatible':
		default: return AgentHostFilterConnectionStatus.Disconnected;
	}
}

/**
 * Status of a grouped entry: the most "alive" state among its members, so a
 * group with one connected sandbox reads as connected rather than averaging
 * out to disconnected.
 */
function rollupStatus(statuses: readonly AgentHostFilterConnectionStatus[]): AgentHostFilterConnectionStatus {
	if (statuses.includes(AgentHostFilterConnectionStatus.Connected)) {
		return AgentHostFilterConnectionStatus.Connected;
	}
	if (statuses.includes(AgentHostFilterConnectionStatus.Connecting)) {
		return AgentHostFilterConnectionStatus.Connecting;
	}
	return AgentHostFilterConnectionStatus.Disconnected;
}

/**
 * Returns `true` if the given provider is a remote agent host provider that
 * exposes a connection status and a remote address — i.e. the providers that
 * the host filter combo is responsible for surfacing.
 */
function isRemoteAgentHostProvider(provider: unknown): provider is IAgentHostSessionsProvider & { readonly remoteAddress: string } {
	if (!provider || typeof provider !== 'object' || !('id' in provider)) {
		return false;
	}
	const p = provider as IAgentHostSessionsProvider;
	return isAgentHostProvider(p) && p.connectionStatus !== undefined && typeof p.remoteAddress === 'string';
}

export class AgentHostFilterService extends Disposable implements IAgentHostFilterService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private readonly _onDidSelectHost = this._register(new Emitter<string>());
	readonly onDidSelectHost: Event<string> = this._onDidSelectHost.event;

	private readonly _onDidChangeDiscovering = this._register(new Emitter<void>());
	readonly onDidChangeDiscovering: Event<void> = this._onDidChangeDiscovering.event;

	private _selectedHostId: string | undefined;
	/** Last explicit choice, retained while its host has not been discovered yet. */
	private _preferredHostId: string | undefined;
	/**
	 * `true` while {@link _selectedHostId} comes from the fallback rather than
	 * from the user. An automatic choice is provisional and can be replaced.
	 */
	private _selectionIsAutomatic = false;
	private _hosts: readonly IAgentHostFilterEntry[] = [];
	private _pickerHosts: readonly IAgentHostFilterEntry[] = [];

	/**
	 * Discovery handlers contributed by host providers (e.g. dev tunnels).
	 * {@link rediscover} fans out to every handler and waits for them to
	 * settle.
	 */
	private readonly _discoveryHandlers = new Set<(reason: 'automatic' | 'manual') => Promise<void>>();
	/**
	 * Number of in-flight {@link rediscover} calls. {@link isDiscovering}
	 * is `true` while this is non-zero. Tracked as a counter so concurrent
	 * calls don't race a flag back to `false`.
	 */
	private _discoveringCount = 0;

	/**
	 * Groups declared via {@link registerHostGroup}. Each always yields an
	 * entry, whether or not any member provider exists yet.
	 */
	private readonly _declaredGroups = new Map<string, IAgentHostGroup>();

	/**
	 * Subscriptions to the `connectionStatus` observable of every currently
	 * registered remote provider. Rebuilt whenever the set of providers
	 * changes so we always observe the live set.
	 */
	private readonly _providerWatchers = this._register(new DisposableStore());

	constructor(
		@ISessionsProvidersService private readonly _sessionsProvidersService: ISessionsProvidersService,
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@IStorageService private readonly _storageService: IStorageService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
	) {
		super();

		this._preferredHostId = this._storageService.get(STORAGE_KEY, StorageScope.PROFILE, undefined);
		this._selectedHostId = this._preferredHostId;

		this._rewatchProviders();
		this._register(this._sessionsProvidersService.onDidChangeProviders(() => this._rewatchProviders()));
		this._register(this._remoteAgentHostService.onDidChangeConfiguredEntries(() => this._rewatchProviders()));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(RemoteAgentHostsEnabledSettingId)) {
				this._rewatchProviders();
			}
		}));
	}

	get selectedHostId(): string | undefined {
		return this._selectedHostId;
	}

	get selectedHost(): IAgentHostFilterEntry | undefined {
		if (this._selectedHostId === undefined) {
			return undefined;
		}
		return this._hosts.find(h => h.id === this._selectedHostId);
	}

	get hosts(): readonly IAgentHostFilterEntry[] {
		return this._pickerHosts;
	}

	get isDiscovering(): boolean {
		return this._discoveringCount > 0;
	}

	async rediscover(reason: 'automatic' | 'manual' = 'manual'): Promise<boolean> {
		if (this._discoveryHandlers.size === 0) {
			return true;
		}
		this._discoveringCount++;
		if (this._discoveringCount === 1) {
			this._onDidChangeDiscovering.fire();
		}
		try {
			const results = await Promise.allSettled([...this._discoveryHandlers].map(handler => handler(reason)));
			return results.every(result => result.status === 'fulfilled');
		} finally {
			this._discoveringCount--;
			if (this._discoveringCount === 0) {
				this._onDidChangeDiscovering.fire();
			}
		}
	}

	registerDiscoveryHandler(handler: (reason: 'automatic' | 'manual') => Promise<void>): IDisposable {
		this._discoveryHandlers.add(handler);
		return toDisposable(() => this._discoveryHandlers.delete(handler));
	}

	registerHostGroup(group: IAgentHostGroup): IDisposable {
		this._declaredGroups.set(group.id, group);
		this._rewatchProviders();
		return toDisposable(() => {
			if (this._declaredGroups.delete(group.id) && !this._providerWatchers.isDisposed) {
				this._rewatchProviders();
			}
		});
	}

	setSelectedHostId(hostId: string): void {
		if (!this._pickerHosts.some(h => h.id === hostId)) {
			return;
		}
		// Picking the entry the fallback already landed on still makes it the
		// user's choice, so run through even when the id is unchanged.
		const changed = hostId !== this._selectedHostId;
		this._selectedHostId = hostId;
		this._preferredHostId = hostId;
		this._selectionIsAutomatic = false;
		this._persist(hostId);
		if (changed) {
			this._onDidChange.fire();
		}
		this._onDidSelectHost.fire(hostId);
	}

	async reconnect(hostId: string): Promise<void> {
		const host = this._hosts.find(h => h.id === hostId);
		if (!host) {
			return;
		}
		await Promise.all(host.providerIds.map(async providerId => {
			const provider = this._sessionsProvidersService.getProvider(providerId);
			if (provider && isAgentHostProvider(provider) && provider.connect) {
				await provider.connect();
				return;
			}
			// Members always carry an address; only the collapsed entry lacks one.
			const address = provider && isAgentHostProvider(provider) ? provider.remoteAddress : host.address;
			if (address) {
				this._remoteAgentHostService.reconnect(address);
			}
		}));
	}

	async disconnect(hostId: string): Promise<void> {
		const host = this._hosts.find(h => h.id === hostId);
		if (!host) {
			return;
		}
		await Promise.all(host.providerIds.map(async providerId => {
			const provider = this._sessionsProvidersService.getProvider(providerId);
			if (provider && isAgentHostProvider(provider) && provider.disconnect) {
				await provider.disconnect();
			}
		}));
	}

	/** Replace automatic selections only when a better-ranked entry appears; preserve explicit choices. */
	private _validate(hostId: string | undefined): { readonly id: string | undefined; readonly automatic: boolean } {
		const preferred = this._hosts.find(h => h.id === this._preferredHostId);
		if (preferred) {
			return { id: preferred.id, automatic: false };
		}
		if (this._hosts.length === 0) {
			return { id: undefined, automatic: false };
		}
		const current = hostId === undefined ? undefined : this._hosts.find(h => h.id === hostId);
		if (current && !this._selectionIsAutomatic) {
			return { id: current.id, automatic: false };
		}
		const bestRank = Math.min(...this._pickerHosts.map(host => this.automaticSelectionRank(host)));
		if (current && this.automaticSelectionRank(current) <= bestRank) {
			return { id: current.id, automatic: true };
		}
		const fallback = this._pickerHosts.find(host => this.automaticSelectionRank(host) === bestRank) ?? current;
		return { id: fallback?.id, automatic: fallback !== undefined };
	}

	/** Entries may customize automatic preference without changing explicit selection or persistence. */
	protected automaticSelectionRank(entry: IAgentHostFilterEntry): number {
		return entry.connectable ? 0 : 1;
	}

	/**
	 * Subscribe to the current set of remote providers so that host list
	 * updates (registration/unregistration and status changes) are surfaced
	 * via {@link onDidChange}. One `autorun` reads every provider's
	 * `connectionStatus` observable and recomputes the entry list, folding
	 * providers that declare an {@link IAgentHostGroup} into a single entry.
	 */
	private _rewatchProviders(): void {
		this._providerWatchers.clear();

		const providers = this._sessionsProvidersService.getProviders({ includeSessionBackends: true }).filter(isRemoteAgentHostProvider);
		const providerLabelsChanged = observableSignalFromEvent(this, Event.any(...providers.map(provider => provider.onDidChangeSessionTypes ?? Event.None)));

		this._providerWatchers.add(autorun(reader => {
			providerLabelsChanged.read(reader);
			interface IMutableEntry {
				id: string;
				providerIds: string[];
				label: string;
				description?: string;
				grouped: boolean;
				address: string | undefined;
				icon: ThemeIcon;
				status: AgentHostFilterConnectionStatus;
				connectable: boolean;
				sessionCreationProviderId?: string;
				order: number;
			}

			const grouped = new Map<string, IMutableEntry>();
			const entries: IMutableEntry[] = [];

			const groupEntry = (group: IAgentHostGroup): IMutableEntry => {
				let entry = grouped.get(group.id);
				if (!entry) {
					// Members roll their status in below; Disconnected is the
					// identity of that rollup, so an empty group reads as such.
					entry = {
						id: group.id,
						providerIds: [
							...(group.sessionCreationProviderId && this._sessionsProvidersService.getProvider(group.sessionCreationProviderId) ? [group.sessionCreationProviderId] : []),
							...(group.sessionProviderIds ?? []).filter(id => this._sessionsProvidersService.getProvider(id) !== undefined),
						],
						label: group.label,
						grouped: true,
						address: undefined,
						icon: group.icon ?? Codicon.remote,
						status: AgentHostFilterConnectionStatus.Disconnected,
						connectable: group.connectable !== false,
						sessionCreationProviderId: group.sessionCreationProviderId,
						order: group.order ?? 0,
					};
					grouped.set(group.id, entry);
					entries.push(entry);
				}
				return entry;
			};

			// A declared group is a place the user can scope to whether or not
			// it currently holds anything, so it gets an entry up front.
			for (const group of this._declaredGroups.values()) {
				groupEntry(group);
			}

			const hiddenProviderIds = new Set<string>();
			for (const provider of providers) {
				if (provider.isVisibleInEnvironmentPicker?.read(reader) === false) {
					hiddenProviderIds.add(provider.id);
				}
				const status = mapStatus(provider.connectionStatus!.read(reader));
				const group = provider.hostGroup;
				if (!group) {
					entries.push({
						id: provider.id,
						providerIds: [provider.id],
						label: provider.label,
						description: provider.hostDescription?.read(reader),
						grouped: false,
						address: provider.remoteAddress,
						icon: provider.icon,
						status,
						connectable: true,
						order: 0,
					});
					continue;
				}
				const entry = groupEntry(group);
				entry.providerIds.push(provider.id);
				entry.status = rollupStatus([entry.status, status]);
			}

			const selectedHost = this.selectedHost;
			if (isWeb && selectedHost?.address
				&& this._configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId)
				&& selectedHost.id === this._preferredHostId
				&& !entries.some(entry => entry.id === selectedHost.id)
				&& this._remoteAgentHostService.configuredEntries.some(entry => getEntryAddress(entry) === selectedHost.address)) {
				// A missing provider does not mean that its configured host was removed.
				entries.push({
					...selectedHost,
					providerIds: [...selectedHost.providerIds],
					status: AgentHostFilterConnectionStatus.Disconnected,
					order: 0,
				});
			}

			entries.sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));

			this._applyHosts(entries.map(({ order, ...entry }) => entry), hiddenProviderIds);
		}));
	}

	private _applyHosts(hosts: readonly IAgentHostFilterEntry[], hiddenProviderIds: ReadonlySet<string>): void {
		const pickerHosts = hosts.filter(host => !hiddenProviderIds.has(host.id));
		const changed = pickerHosts.length !== this._pickerHosts.length
			|| pickerHosts.some((host, i) => host.id !== this._pickerHosts[i].id)
			|| hosts.length !== this._hosts.length
			|| hosts.some((h, i) => h.id !== this._hosts[i].id
				|| h.label !== this._hosts[i].label
				|| h.description !== this._hosts[i].description
				|| h.address !== this._hosts[i].address
				|| h.status !== this._hosts[i].status
				|| h.sessionCreationProviderId !== this._hosts[i].sessionCreationProviderId
				|| h.providerIds.length !== this._hosts[i].providerIds.length
				|| h.providerIds.some((p, j) => p !== this._hosts[i].providerIds[j]));

		this._hosts = hosts;
		this._pickerHosts = pickerHosts;

		const validated = isWeb ? this._validate(this._selectedHostId) : { id: undefined, automatic: false };
		const selectionChanged = validated.id !== this._selectedHostId;
		if (selectionChanged) {
			this._selectedHostId = validated.id;
		}
		this._selectionIsAutomatic = validated.automatic;

		if (changed || selectionChanged) {
			this._onDidChange.fire();
		}
	}

	/**
	 * Store an explicit user choice. Automatic selections are deliberately not
	 * stored, so a restart re-runs the fallback against the hosts of the day.
	 */
	private _persist(hostId: string): void {
		this._storageService.store(STORAGE_KEY, hostId, StorageScope.PROFILE, StorageTarget.USER);
	}
}
