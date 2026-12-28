/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../base/browser/window.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { derived, runOnChange } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { AgentSession } from '../../../../../platform/agentHost/common/agent.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { cloudSandboxAddress, cloudSandboxTaskResource } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ICachedTunnel, ITunnelAgentHostService, TUNNEL_ADDRESS_PREFIX } from '../../../../../platform/agentHost/common/tunnelAgentHost.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IAgentHostFilterService } from '../../../../../workbench/contrib/sessions/common/agentHostFilter.js';
import { isAgentHostProvider } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { AgentsWebLinkTarget, parseAgentsWebLink } from '../../../../../workbench/contrib/sessions/common/agentsWebLink.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { CLOUD_SANDBOX_HOST_GROUP_ID } from '../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/cloudSandboxAgentHostContribution.js';

/** The services that follow an Agents web link. */
export interface IAgentsWebLinkServices {
	readonly sessionsManagementService: ISessionsManagementService;
	readonly sessionsService: ISessionsService;
	readonly sessionsProvidersService: ISessionsProvidersService;
	readonly agentHostFilterService: IAgentHostFilterService;
	readonly agentHostConnectionsService: IAgentHostConnectionsService;
	readonly remoteAgentHostService: IRemoteAgentHostService;
	readonly tunnelAgentHostService: ITunnelAgentHostService;
	readonly logService: ILogService;
}

/**
 * Opens the session `find` returns as soon as it is listed, also when it is archived, unless the user navigates first.
 * `lookUp` asks the providers for a session that they don't list yet. Returns what waits for the session to be listed.
 */
function openWhenListed(find: () => URI | undefined, lookUp: (() => Promise<unknown>) | undefined, sessionsManagementService: ISessionsManagementService, sessionsService: ISessionsService): IDisposable {
	// The user may have navigated before this ran.
	if (sessionsService.navigationRequest.get()) {
		return Disposable.None;
	}
	const tryOpen = () => {
		const resource = find();
		if (!resource) {
			return false;
		}
		sessionsService.openSession(resource, { source: 'link' }).catch(onUnexpectedError);
		return true;
	};
	if (tryOpen()) {
		return Disposable.None;
	}
	const pending = new DisposableStore();
	// Providers list archived sessions only on request.
	pending.add(sessionsManagementService.acquireArchivedSessionItems());
	if (lookUp) {
		// Providers list only their newest sessions, and look up others as they are opened: now, and again once they
		// listed those of the account, such as after signing in.
		const lookUpAndOpen = () => lookUp().then(() => {
			if (!pending.isDisposed && tryOpen()) {
				pending.dispose();
			}
		}, onUnexpectedError);
		void lookUpAndOpen();
		const listed = derived(reader => sessionsManagementService.archivedSessionItems.read(reader).state === 'loaded');
		pending.add(runOnChange(listed, isListed => {
			if (isListed) {
				void lookUpAndOpen();
			}
		}));
	}
	pending.add(sessionsManagementService.onDidChangeSessions(() => {
		if (tryOpen()) {
			pending.dispose();
		}
	}));
	pending.add(runOnChange(sessionsService.navigationRequest, () => pending.dispose()));
	return pending;
}

/**
 * Opens the session with the given resource as soon as its provider lists it, also when it is archived or older than
 * the sessions providers list, unless the user navigates first. Returns what waits for the session to be listed.
 */
export function openSessionWhenListed(resource: URI, sessionsManagementService: ISessionsManagementService, sessionsService: ISessionsService): IDisposable {
	return openWhenListed(
		() => sessionsManagementService.getSession(resource) ? resource : undefined,
		() => sessionsManagementService.resolveSessionResource(resource, 'open'),
		sessionsManagementService,
		sessionsService,
	);
}

/**
 * The address of the agent host a link names: the GitHub environment with the given ID, or the tunnel with the given
 * ID or, failing that, the given name, ignoring case as Dev Tunnels does.
 */
function getLinkedHostAddress(target: AgentsWebLinkTarget & { readonly kind: 'env' | 'tunnel' }, tunnels: readonly ICachedTunnel[]): string | undefined {
	if (target.kind === 'env') {
		return cloudSandboxAddress(target.environmentId);
	}
	const tunnel = target.tunnel.toLowerCase();
	const tunnelId = (tunnels.find(cached => cached.tunnelId.toLowerCase() === tunnel) ?? tunnels.find(cached => cached.name.toLowerCase() === tunnel))?.tunnelId;
	return tunnelId !== undefined ? `${TUNNEL_ADDRESS_PREFIX}${tunnelId}` : undefined;
}

/**
 * Follows an Agents web link: once the place it names is available, scopes the Agents web app to it, connects to its
 * agent host, and opens the session it names once that is listed, unless the user navigates or picks another place
 * first. Tunnels and environments become available as they are discovered, and environments only while they are online.
 */
export function followAgentsWebLink(target: AgentsWebLinkTarget, services: IAgentsWebLinkServices): IDisposable {
	const { sessionsManagementService, sessionsService, sessionsProvidersService, agentHostFilterService, agentHostConnectionsService, remoteAgentHostService, tunnelAgentHostService, logService } = services;
	if (sessionsService.navigationRequest.get()) {
		return Disposable.None;
	}
	const store = new DisposableStore();
	// The user may pick another place than the link's, before or after the link selects its own.
	let linkedHostId = target.kind === 'cloud' ? CLOUD_SANDBOX_HOST_GROUP_ID : undefined;
	store.add(agentHostFilterService.onDidSelectHost(hostId => {
		if (hostId !== linkedHostId) {
			store.dispose();
		}
	}));
	const waiting = store.add(new DisposableStore());
	// The user may go elsewhere before the linked place is available.
	waiting.add(runOnChange(sessionsService.navigationRequest, () => waiting.dispose()));

	/** Runs `follow` once `find` returns the linked place, waiting while it is not available. */
	const whenAvailable = <T>(find: () => T | undefined, follow: (found: T) => void) => {
		const tryFollow = () => {
			const found = find();
			if (found === undefined) {
				return false;
			}
			waiting.dispose();
			follow(found);
			return true;
		};
		if (!tryFollow()) {
			waiting.add(Event.any(sessionsProvidersService.onDidChangeProviders, agentHostFilterService.onDidChange, tunnelAgentHostService.onDidChangeTunnels)(() => tryFollow()));
		}
	};

	if (target.kind === 'cloud') {
		whenAvailable(() => agentHostFilterService.hosts.find(host => host.id === CLOUD_SANDBOX_HOST_GROUP_ID), host => agentHostFilterService.setSelectedHostId(host.id));
		if (target.taskId !== undefined) {
			store.add(openSessionWhenListed(cloudSandboxTaskResource(target.taskId), sessionsManagementService, sessionsService));
		}
		return store;
	}

	whenAvailable(() => {
		const address = getLinkedHostAddress(target, tunnelAgentHostService.getCachedTunnels());
		const provider = address !== undefined ? sessionsProvidersService.getProviders({ includeSessionBackends: true }).filter(isAgentHostProvider).find(provider => provider.remoteAddress === address) : undefined;
		// The place picker lists the host while it can be used.
		const host = provider && agentHostFilterService.hosts.find(host => host.providerIds.includes(provider.id));
		return address !== undefined && provider && host ? { address, provider, host } : undefined;
	}, ({ address, provider, host }) => {
		linkedHostId = host.id;
		agentHostFilterService.setSelectedHostId(host.id);
		const status = remoteAgentHostService.connections.find(connection => connection.address === address)?.status;
		// Connecting again would tear down a connection that is being established.
		if ((status === undefined || RemoteAgentHostConnectionStatus.isDisconnected(status))
			&& !remoteAgentHostService.pendingConnections.some(connection => connection.address === address)) {
			provider.connect?.().catch(error => logService.warn(`[AgentsWebLink] Connecting to ${provider.label} failed`, error));
		}
		const sessionId = target.sessionId;
		if (sessionId !== undefined) {
			store.add(openWhenListed(() => {
				const matches = sessionsManagementService.getSessions({ includeHidden: true }).filter(session => {
					if (session.providerId !== provider.id) {
						return false;
					}
					const identity = agentHostConnectionsService.resolveSessionResourceIdentity(session.resource);
					return identity !== undefined && AgentSession.id(identity.backendSession) === sessionId;
				});
				// Retained sessions of different agents may share a raw ID; open none rather than guess.
				return matches.length === 1 ? matches[0].resource : undefined;
			}, undefined, sessionsManagementService, sessionsService));
		}
	});
	return store;
}

/**
 * Follows the Agents web link the page was opened with, such as from Continue on > Web in a desktop window.
 */
export class AgentsWebLinkContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.agentsWebLink';

	private readonly _pending = this._register(new MutableDisposable());

	constructor(
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
		@ISessionsService sessionsService: ISessionsService,
		@ISessionsProvidersService sessionsProvidersService: ISessionsProvidersService,
		@IAgentHostFilterService agentHostFilterService: IAgentHostFilterService,
		@IAgentHostConnectionsService agentHostConnectionsService: IAgentHostConnectionsService,
		@IRemoteAgentHostService remoteAgentHostService: IRemoteAgentHostService,
		@ITunnelAgentHostService tunnelAgentHostService: ITunnelAgentHostService,
		@ILogService logService: ILogService,
	) {
		super();
		const target = parseAgentsWebLink(mainWindow.location.pathname);
		if (target) {
			this._pending.value = followAgentsWebLink(target, { sessionsManagementService, sessionsService, sessionsProvidersService, agentHostFilterService, agentHostConnectionsService, remoteAgentHostService, tunnelAgentHostService, logService });
		}
	}
}

registerWorkbenchContribution2(AgentsWebLinkContribution.ID, AgentsWebLinkContribution, WorkbenchPhase.AfterRestored);
