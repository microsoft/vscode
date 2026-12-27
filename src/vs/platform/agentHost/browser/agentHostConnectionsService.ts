/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { IPath, posix, win32 } from '../../../base/common/path.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { InstantiationType, registerSingleton } from '../../instantiation/common/extensions.js';
import { ILabelService } from '../../label/common/label.js';
import { IPathService } from '../../path/common/pathService.js';
import { AgentSession } from '../common/agent.js';
import { IAgentConnection, IAgentHostService } from '../common/agentService.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionInfo, IAgentHostConnectionsService, IAgentHostSessionIdentity, IAgentHostSessionResolution, IAgentHostSessionResolutionPolicy, LOCAL_AGENT_HOST_SCHEME_PREFIX } from '../common/agentHostConnectionsService.js';
import { findRemoteAgentHostSessionTypeAuthority, isRemoteAgentHostSessionType, remoteAgentHostSessionTypeAuthorityPrefix } from '../common/agentHostSessionType.js';
import { AGENT_HOST_SCHEME, agentHostAuthority, agentHostLabelFormatter } from '../common/agentHostUri.js';
import { IRemoteAgentHostService } from '../common/remoteAgentHostService.js';
import { getAgentHostPathStyle } from '../common/agentHostPathStyle.js';
import { ResourceMap } from '../../../base/common/map.js';
import { extUri, isEqual } from '../../../base/common/resources.js';
import { getAgentHostSessionResource } from '../common/agentHostSessionIdentity.js';
import { PathStyle } from '../common/state/protocol/common/commands.js';

/**
 * Default {@link IAgentHostConnectionsService} that composes the ambient
 * `IAgentHostService` with the `IRemoteAgentHostService` registry. Works in
 * every entry point: where the remote registry is the `NullRemoteAgentHostService`
 * (e.g. web workbench) it simply surfaces the ambient connection only.
 */
export class AgentHostConnectionsService extends Disposable implements IAgentHostConnectionsService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeConnections = this._register(new Emitter<void>());
	readonly onDidChangeConnections: Event<void> = this._onDidChangeConnections.event;
	private readonly _onDidChangeSessionResolution = this._register(new Emitter<void>());
	readonly onDidChangeSessionResolution: Event<void> = this._onDidChangeSessionResolution.event;
	private readonly _sessionResolutionPolicies = new Map<string, IAgentHostSessionResolutionPolicy>();
	private readonly _backendSessions = new ResourceMap<{ readonly backend: URI; readonly authority: string; readonly provider: string; readonly isAlias?: true }>();
	private readonly _frontendByBackend = new Map<string, URI>();
	private readonly _pendingSessionRemovals = new Set<string>();
	private _resolutionBatchDepth = 0;
	private _resolutionBatchDirty = false;
	private readonly _connectionListeners = this._register(new DisposableMap<IAgentConnection, DisposableStore>());
	private readonly _ambientLabelFormatter = this._register(new MutableDisposable());

	constructor(
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@IPathService pathService: IPathService,
		@ILabelService private readonly _labelService: ILabelService,
	) {
		super();

		this._register(pathService.registerPathProvider(AGENT_HOST_SCHEME, {
			getPath: resource => this._getPath(resource),
		}));
		this._register(this._remoteAgentHostService.onDidChangeConnections(() => this._fireConnectionsChanged()));
		// Ambient (re)start/exit changes whether the ambient connection is ready.
		this._register(this._agentHostService.onAgentHostStart(() => {
			this._updateAmbientLabelFormatter();
			this._fireConnectionsChanged();
		}));
		this._register(this._agentHostService.onAgentHostExit(() => this._fireConnectionsChanged()));
		this._updateAmbientLabelFormatter();
		this._watchConnections();
	}

	private _updateAmbientLabelFormatter(): void {
		const pathStyle = getAgentHostPathStyle(this._agentHostService);
		this._ambientLabelFormatter.value = pathStyle === undefined
			? undefined
			: this._labelService.registerFormatter(agentHostLabelFormatter(AMBIENT_AGENT_HOST_AUTHORITY, pathStyle));
	}

	private _fireConnectionsChanged(): void {
		this._watchConnections();
		this._onDidChangeConnections.fire();
		this._fireSessionResolutionChanged();
	}

	private _fireSessionResolutionChanged(): void {
		if (this._resolutionBatchDepth > 0) {
			this._resolutionBatchDirty = true;
		} else {
			this._onDidChangeSessionResolution.fire();
		}
	}

	batchSessionResolutionChanges<T>(fn: () => T): T {
		this._resolutionBatchDepth++;
		try {
			return fn();
		} finally {
			if (--this._resolutionBatchDepth === 0 && this._resolutionBatchDirty) {
				this._resolutionBatchDirty = false;
				this._onDidChangeSessionResolution.fire();
			}
		}
	}

	private _watchConnections(): void {
		const connections = new Set<IAgentConnection>();
		for (const info of this.connections) {
			const connection = info.connection;
			if (!connection) {
				continue;
			}
			connections.add(connection);
			if (!this._connectionListeners.has(connection)) {
				const store = new DisposableStore();
				this._connectionListeners.set(connection, store);
				if (connection.onDidNotification) {
					store.add(connection.onDidNotification(notification => {
						if (notification.type === 'root/sessionAdded') {
							this.registerSessionResource(URI.parse(notification.summary.resource), info.authority, notification.summary.provider);
						} else if (notification.type === 'root/sessionRemoved') {
							this._removeSessionResource(URI.parse(notification.session), info.authority);
						}
					}));
				}
			}
		}
		for (const connection of this._connectionListeners.keys()) {
			if (!connections.has(connection)) {
				this._connectionListeners.deleteAndDispose(connection);
			}
		}
	}

	get ambientConnection(): IAgentConnection {
		return this._agentHostService;
	}

	get connections(): readonly IAgentHostConnectionInfo[] {
		const result: IAgentHostConnectionInfo[] = [{
			authority: AMBIENT_AGENT_HOST_AUTHORITY,
			address: undefined,
			name: localize('agentHost.connection.ambient', "Local"),
			isAmbient: true,
			connection: this._agentHostService,
		}];

		for (const info of this._remoteAgentHostService.connections) {
			result.push({
				authority: agentHostAuthority(info.address),
				address: info.address,
				name: info.name,
				isAmbient: false,
				connection: this._remoteAgentHostService.getConnection(info.address),
			});
		}

		return result;
	}

	getConnectionByAuthority(authority: string): IAgentConnection | undefined {
		if (authority === AMBIENT_AGENT_HOST_AUTHORITY || authority === this._agentHostService.resourceUris.connectionAuthority) {
			return this._agentHostService;
		}
		return this._remoteAgentHostService.getConnectionByAuthority(authority);
	}

	private async _getPath(resource: URI): Promise<IPath | undefined> {
		const remote = this._remoteAgentHostService.connections.find(info => agentHostAuthority(info.address) === resource.authority);
		const connection = this.getConnectionByAuthority(resource.authority);
		const pathStyle = remote?.pathStyle ?? (connection ? getAgentHostPathStyle(connection) : undefined);
		return pathStyle === PathStyle.Windows ? win32 : pathStyle === PathStyle.Posix ? posix : undefined;
	}

	getConnectionByAddress(address: string): IAgentConnection | undefined {
		return this._remoteAgentHostService.getConnection(address);
	}

	registerSessionResolutionPolicy(authority: string, policy: IAgentHostSessionResolutionPolicy): IDisposable {
		if (this._sessionResolutionPolicies.has(authority)) {
			throw new Error(`Agent Host session resolution policy already registered for '${authority}'`);
		}
		this._sessionResolutionPolicies.set(authority, policy);
		this._fireSessionResolutionChanged();
		return toDisposable(() => {
			if (this._sessionResolutionPolicies.get(authority) === policy) {
				this._sessionResolutionPolicies.delete(authority);
				this._fireSessionResolutionChanged();
			}
		});
	}

	resolveSessionResource(sessionResource: URI): IAgentHostSessionResolution | undefined {
		const identity = this.resolveSessionResourceIdentity(sessionResource);
		if (!identity) {
			return undefined;
		}
		const connection = this.getConnectionByAuthority(identity.connectionAuthority);
		return connection ? { ...identity, connection } : undefined;
	}

	registerSessionResource(backendSession: URI, authority = AMBIENT_AGENT_HOST_AUTHORITY, advertisedProvider?: string): URI {
		const identityKey = this._backendIdentityKey(backendSession, authority);
		const prefix = authority === AMBIENT_AGENT_HOST_AUTHORITY ? LOCAL_AGENT_HOST_SCHEME_PREFIX : remoteAgentHostSessionTypeAuthorityPrefix(authority);
		if (!advertisedProvider) {
			const known = this.findSessionResource(backendSession, authority);
			if (known) {
				this._pendingSessionRemovals.delete(identityKey);
				return known;
			}
		}
		const backend = advertisedProvider ?? AgentSession.provider(backendSession);
		const alias = this._sessionResolutionPolicies.get(authority)?.sessionSchemeAlias;
		const provider = advertisedProvider ?? (alias && alias.backend === backendSession.scheme ? alias.ui : backend);
		if (!provider) {
			throw new Error(`Session has no advertised provider: ${backendSession.toString()}`);
		}
		const resource = backendSession.with({ scheme: `${prefix}${provider}` });
		const previous = this._backendSessions.get(resource.with({ fragment: '' }));
		if (previous && !isEqual(previous.backend, backendSession)) {
			throw new Error(`Conflicting backend identities for ${resource.toString()}`);
		}
		this._backendSessions.set(resource.with({ fragment: '' }), { backend: backendSession, authority, provider });
		this._pendingSessionRemovals.delete(identityKey);
		if (!previous) {
			// The first frontend resource registered for an identity wins, as with an insertion-ordered scan.
			if (!this._frontendByBackend.has(identityKey)) {
				this._frontendByBackend.set(identityKey, resource.with({ fragment: '' }));
			}
			this._fireSessionResolutionChanged();
		}
		return resource;
	}

	registerSessionResourceAlias(resource: URI, backendSession: URI, authority: string, provider: string): IDisposable {
		const alias = resource.with({ fragment: '' });
		const entry = { backend: backendSession, authority, provider, isAlias: true as const };
		const previous = this._backendSessions.get(alias);
		if (previous) {
			throw new Error(`Catalog resource already has an execution: ${alias.toString()}`);
		}
		this.registerSessionResource(backendSession, authority, provider);
		this._backendSessions.set(alias, entry);
		const key = this._backendIdentityKey(backendSession, authority);
		const original = this._frontendByBackend.get(key);
		this._frontendByBackend.set(key, alias);
		this._fireSessionResolutionChanged();
		return toDisposable(() => {
			if (this._backendSessions.get(alias) === entry) {
				this._backendSessions.delete(alias);
				if (this._frontendByBackend.get(key) === alias) {
					if (original && this._backendSessions.has(original)) {
						this._frontendByBackend.set(key, original);
					} else {
						this._frontendByBackend.delete(key);
						for (const [resource, remaining] of this._backendSessions) {
							if (remaining.authority === authority && isEqual(remaining.backend, backendSession)) {
								this._frontendByBackend.set(key, resource);
								break;
							}
						}
					}
				}
				this._fireSessionResolutionChanged();
			}
		});
	}

	findSessionResource(backendSession: URI, authority = AMBIENT_AGENT_HOST_AUTHORITY): URI | undefined {
		return this._frontendByBackend.get(this._backendIdentityKey(backendSession, authority));
	}

	unregisterSessionResource(backendSession: URI, authority = AMBIENT_AGENT_HOST_AUTHORITY): void {
		this._removeSessionResource(backendSession, authority);
	}

	private _removeSessionResource(backendSession: URI, authority: string): void {
		const key = this._backendIdentityKey(backendSession, authority);
		if (!this._frontendByBackend.has(key) || this._pendingSessionRemovals.has(key)) {
			return;
		}
		this._pendingSessionRemovals.add(key);
		// Notification consumers still need the advertised identity to project their removal deltas.
		queueMicrotask(() => {
			if (!this._pendingSessionRemovals.delete(key) || this._store.isDisposed) {
				return;
			}
			let hasAlias = false;
			let changed = false;
			for (const [resource, entry] of this._backendSessions) {
				if (entry.authority === authority && isEqual(entry.backend, backendSession)) {
					if (entry.isAlias) {
						hasAlias = true;
					} else {
						changed = this._backendSessions.delete(resource) || changed;
					}
				}
			}
			if (!hasAlias) {
				changed = this._frontendByBackend.delete(key) || changed;
			}
			if (changed) {
				this._fireSessionResolutionChanged();
			}
		});
	}

	private _backendIdentityKey(backendSession: URI, authority: string): string {
		return `${authority}\n${extUri.getComparisonKey(backendSession)}`;
	}

	getSessionResource(backendSession: URI, authority = AMBIENT_AGENT_HOST_AUTHORITY): URI | undefined {
		const known = this.findSessionResource(backendSession, authority);
		if (known) {
			return known;
		}
		if (backendSession.authority || backendSession.query || backendSession.fragment) {
			return undefined;
		}
		const backend = AgentSession.provider(backendSession);
		const alias = this._sessionResolutionPolicies.get(authority)?.sessionSchemeAlias;
		const provider = alias && alias.backend === backendSession.scheme ? alias.ui : backend;
		if (!provider) {
			return undefined;
		}
		const prefix = authority === AMBIENT_AGENT_HOST_AUTHORITY ? LOCAL_AGENT_HOST_SCHEME_PREFIX : remoteAgentHostSessionTypeAuthorityPrefix(authority);
		const resource = backendSession.with({ scheme: `${prefix}${provider}` });
		// UI fragments select peer chats. Keep the existing owner-resolution
		// contract and decline addresses it cannot represent without identity loss.
		return isEqual(this.resolveSessionResourceIdentity(resource)?.backendSession, backendSession) ? resource : undefined;
	}

	private _normalizeSessionResource(sessionResource: URI): URI {
		const withoutFragment = sessionResource.with({ fragment: '' });
		return this._backendSessions.has(withoutFragment) ? withoutFragment : getAgentHostSessionResource(sessionResource);
	}

	resolveSessionResourceIdentity(sessionResource: URI): IAgentHostSessionIdentity | undefined {
		const normalized = this._normalizeSessionResource(sessionResource);
		const known = this._backendSessions.get(normalized);
		if (known) {
			return this._createSessionIdentity(known.authority, known.provider, normalized);
		}
		const scheme = normalized.scheme;

		if (scheme.startsWith(LOCAL_AGENT_HOST_SCHEME_PREFIX)) {
			const provider = scheme.substring(LOCAL_AGENT_HOST_SCHEME_PREFIX.length);
			return provider
				? this._createSessionIdentity(AMBIENT_AGENT_HOST_AUTHORITY, provider, normalized)
				: undefined;
		}

		if (isRemoteAgentHostSessionType(scheme)) {
			// `remote-<authority>-<provider>`: both segments may contain dashes,
			// so resolve the authority against the known connection/policy set (longest
			// match wins) rather than splitting the string blindly.
			const authorities = new Set([
				...this.connections.filter(c => !c.isAmbient).map(c => c.authority),
				...this._sessionResolutionPolicies.keys(),
			]);
			const authority = findRemoteAgentHostSessionTypeAuthority(scheme, authorities);
			if (authority) {
				const provider = scheme.substring(remoteAgentHostSessionTypeAuthorityPrefix(authority).length);
				if (provider) {
					return this._createSessionIdentity(authority, provider, normalized);
				}
			}
		}

		return undefined;
	}

	private _createSessionIdentity(authority: string, provider: string, sessionResource: URI): IAgentHostSessionIdentity {
		const policy = this._sessionResolutionPolicies.get(authority);
		const alias = policy?.sessionSchemeAlias;
		const backendProvider = alias?.ui === provider ? alias.backend : provider;
		return {
			connectionAuthority: authority,
			...(policy?.connectionAddress !== undefined ? { connectionAddress: policy.connectionAddress } : {}),
			backendSession: this._backendSessions.get(sessionResource)?.backend
				?? sessionResource.with({ scheme: backendProvider, fragment: '' }),
			...(this._backendSessions.has(sessionResource) ? { backendSessionIsAdvertised: true as const } : {}),
			defaultChangesetKind: policy?.defaultChangesetKind,
		};
	}
}

registerSingleton(IAgentHostConnectionsService, AgentHostConnectionsService, InstantiationType.Delayed);
