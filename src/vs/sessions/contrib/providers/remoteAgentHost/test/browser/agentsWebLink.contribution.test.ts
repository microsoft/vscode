/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { cloudSandboxTaskResource } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ICachedTunnel, ITunnelAgentHostService } from '../../../../../../platform/agentHost/common/tunnelAgentHost.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { ISessionsProvidersChangeEvent, ISessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionNavigationRequest, ISessionsService } from '../../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IAgentHostFilterEntry, IAgentHostFilterService } from '../../../../../../workbench/contrib/sessions/common/agentHostFilter.js';
import { IAgentHostSessionsProvider } from '../../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { parseAgentsWebLink } from '../../../../../../workbench/contrib/sessions/common/agentsWebLink.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { CLOUD_SANDBOX_HOST_GROUP_ID } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/cloudSandboxAgentHostContribution.js';
import { ISession } from '../../../../../../workbench/services/sessions/common/session.js';
import { followAgentsWebLink, openSessionWhenListed } from '../../browser/agentsWebLink.contribution.js';

suite('Agents web links', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/**
	 * Runs a scenario and returns what happens, in order. The linked session is listed `now`, `later` as a provider
	 * lists it, as it is looked up (`onLookUp`), such as an older task, or as it is looked up again once the providers
	 * listed the account's sessions (`afterSignIn`).
	 */
	async function run(scenario: { listed: 'now' | 'later' | 'onLookUp' | 'afterSignIn'; navigatedBefore?: boolean; navigatesWhileWaiting?: boolean }): Promise<string[]> {
		const store = disposables.add(new DisposableStore());
		const resource = cloudSandboxTaskResource('task-1');
		const log: string[] = [];
		let listed = scenario.listed === 'now';
		let lookUps = 0;
		const onDidChangeSessions = store.add(new Emitter<ISessionsChangeEvent>());
		const archivedSessionItems = observableValue<ReturnType<ISessionsManagementService['archivedSessionItems']['get']>>('archivedSessionItems', { available: true, state: 'idle' });
		const sessionsManagementService = upcastPartial<ISessionsManagementService>({
			getSession: candidate => listed && isEqual(candidate, resource) ? upcastPartial<ISession>({ resource }) : undefined,
			resolveSessionResource: async candidate => {
				log.push('look up');
				lookUps++;
				listed ||= scenario.listed === 'onLookUp' || scenario.listed === 'afterSignIn' && lookUps === 2;
				return candidate;
			},
			acquireArchivedSessionItems: () => {
				log.push('request archived sessions');
				return toDisposable(() => log.push('release archived sessions'));
			},
			archivedSessionItems,
			onDidChangeSessions: onDidChangeSessions.event,
		});
		const navigationRequest = observableValue<ISessionNavigationRequest | undefined>('navigationRequest', scenario.navigatedBefore ? { token: CancellationToken.None } : undefined);
		const navigate = (to: string) => {
			log.push(`open ${to}`);
			navigationRequest.set({ token: CancellationToken.None }, undefined);
		};
		const sessionsService = upcastPartial<ISessionsService>({
			navigationRequest,
			openSession: async opened => navigate(opened.toString()),
		});

		store.add(openSessionWhenListed(resource, sessionsManagementService, sessionsService));
		await timeout(0);
		if (scenario.navigatesWhileWaiting) {
			navigate('another session');
		}
		if (scenario.listed === 'later') {
			listed = true;
			onDidChangeSessions.fire({ added: [], removed: [], changed: [] });
		}
		archivedSessionItems.set({ available: true, state: 'loaded' }, undefined);
		await timeout(0);
		return log;
	}

	test('opens the linked session once it is listed, also when archived or older, unless the user navigates first', async () => {
		const task = 'open cloud-sandbox-task:/task-1';
		assert.deepStrictEqual({
			listed: await run({ listed: 'now' }),
			listedLater: await run({ listed: 'later' }),
			olderTask: await run({ listed: 'onLookUp' }),
			afterSignIn: await run({ listed: 'afterSignIn' }),
			navigatedBefore: await run({ listed: 'later', navigatedBefore: true }),
			navigatesWhileWaiting: await run({ listed: 'later', navigatesWhileWaiting: true }),
		}, {
			listed: [task],
			listedLater: ['request archived sessions', 'look up', task, 'release archived sessions'],
			olderTask: ['request archived sessions', 'look up', task, 'release archived sessions'],
			afterSignIn: ['request archived sessions', 'look up', 'look up', task, 'release archived sessions'],
			navigatedBefore: [],
			navigatesWhileWaiting: ['request archived sessions', 'look up', 'open another session', 'release archived sessions'],
		});
	});

	/**
	 * Follows a link while discovery finds two tunnels and a GitHub environment, then their sessions are listed, and
	 * returns what happens, in order. The user may pick another place first, or while the linked session is loading.
	 */
	async function follow(link: string, options: { readonly connected?: string; readonly navigatesFirst?: boolean; readonly picksPlace?: 'first' | 'whileLoading'; readonly sameIdTwice?: boolean } = {}): Promise<string[]> {
		const store = disposables.add(new DisposableStore());
		const log: string[] = [];
		const target = parseAgentsWebLink(link);
		assert.ok(target, link);
		const providersChanged = store.add(new Emitter<ISessionsProvidersChangeEvent>());
		const hostsChanged = store.add(new Emitter<void>());
		const hostSelected = store.add(new Emitter<string>());
		const tunnelsChanged = store.add(new Emitter<void>());
		const sessionsChanged = store.add(new Emitter<ISessionsChangeEvent>());
		let tunnels: ICachedTunnel[] = [];
		const providers: IAgentHostSessionsProvider[] = [];
		const hosts: IAgentHostFilterEntry[] = [];
		const sessions: ISession[] = [];
		const navigationRequest = observableValue<ISessionNavigationRequest | undefined>('navigationRequest', undefined);
		const navigate = (to: string) => {
			log.push(`open ${to}`);
			navigationRequest.set({ token: CancellationToken.None }, undefined);
		};
		const pickAnotherPlace = () => {
			log.push('pick another place');
			hostSelected.fire('another place');
		};

		store.add(followAgentsWebLink(target, {
			sessionsManagementService: upcastPartial<ISessionsManagementService>({
				getSessions: () => sessions,
				getSession: resource => sessions.find(session => isEqual(session.resource, resource)),
				resolveSessionResource: async resource => resource,
				acquireArchivedSessionItems: () => Disposable.None,
				archivedSessionItems: observableValue('archivedSessionItems', { available: true, state: 'idle' }),
				onDidChangeSessions: sessionsChanged.event,
			}),
			sessionsService: upcastPartial<ISessionsService>({ navigationRequest, openSession: async resource => navigate(resource.toString()) }),
			sessionsProvidersService: upcastPartial<ISessionsProvidersService>({ getProviders: () => providers, onDidChangeProviders: providersChanged.event }),
			agentHostFilterService: upcastPartial<IAgentHostFilterService>({
				hosts,
				onDidChange: hostsChanged.event,
				onDidSelectHost: hostSelected.event,
				setSelectedHostId: id => {
					log.push(`select ${id}`);
					hostSelected.fire(id);
				},
			}),
			// Hosts mint their sessions' resources from the IDs they share with other clients.
			agentHostConnectionsService: upcastPartial<IAgentHostConnectionsService>({ resolveSessionResourceIdentity: resource => ({ connectionAuthority: resource.scheme, backendSession: URI.from({ scheme: 'ahp-session', path: resource.path }) }) }),
			remoteAgentHostService: upcastPartial<IRemoteAgentHostService>({
				connections: options.connected ? [upcastPartial<IRemoteAgentHostConnectionInfo>({ address: options.connected, status: RemoteAgentHostConnectionStatus.connected })] : [],
				pendingConnections: [],
			}),
			tunnelAgentHostService: upcastPartial<ITunnelAgentHostService>({ getCachedTunnels: () => tunnels, onDidChangeTunnels: tunnelsChanged.event }),
			logService: new NullLogService(),
		}));
		if (options.navigatesFirst) {
			navigate('another session');
		}
		if (options.picksPlace === 'first') {
			pickAnotherPlace();
		}

		// Discovery finds the places, which the sessions providers and the place picker then list.
		tunnels = [{ tunnelId: 'tunnel-1', clusterId: 'cluster', name: 'My-Desktop' }, { tunnelId: 'tunnel-2', clusterId: 'cluster', name: 'laptop' }];
		tunnelsChanged.fire();
		const listed: ISession[] = [];
		for (const [address, label] of [['tunnel:tunnel-1', 'My-Desktop'], ['tunnel:tunnel-2', 'laptop'], ['cloudsandbox:env-1', 'Workstation']]) {
			const id = `agenthost-${address.replace(':', '__')}`;
			providers.push(upcastPartial<IAgentHostSessionsProvider>({ id, label, remoteAddress: address, connect: async () => { log.push(`connect ${label}`); } }));
			hosts.push(upcastPartial<IAgentHostFilterEntry>({ id, providerIds: [id] }));
			// Each host has a session with the same ID.
			listed.push(upcastPartial<ISession>({ providerId: id, resource: URI.parse(`remote-${address.replace(':', '__')}-copilotcli:/session-1`) }));
		}
		if (options.sameIdTwice) {
			// Retained sessions of different agents on one host may share a raw ID.
			listed.push(upcastPartial<ISession>({ providerId: 'agenthost-tunnel__tunnel-1', resource: URI.parse('remote-tunnel__tunnel-1-claude:/session-1') }));
		}
		hosts.push(upcastPartial<IAgentHostFilterEntry>({ id: CLOUD_SANDBOX_HOST_GROUP_ID, providerIds: [] }));
		listed.push(upcastPartial<ISession>({ providerId: 'agenthost-cloud-tasks', resource: cloudSandboxTaskResource('task-1') }));
		providersChanged.fire({ added: providers, removed: [] });
		hostsChanged.fire();
		if (options.picksPlace === 'whileLoading') {
			pickAnotherPlace();
		}
		sessions.push(...listed);
		sessionsChanged.fire({ added: sessions, removed: [], changed: [] });
		await timeout(0);
		return log;
	}

	test('scopes to the place a link names once it is available, connects to it, and opens the session it names', async () => {
		assert.deepStrictEqual({
			tunnelByName: await follow('/agents/tunnel/my-desktop/session-1'),
			tunnelByIdAtRoot: await follow('/tunnel/TUNNEL-2'),
			connectedEnvironment: await follow('/agents/env/env-1/session-1', { connected: 'cloudsandbox:env-1' }),
			cloudTask: await follow('/agents/cloud/task-1'),
			unknownTunnel: await follow('/agents/tunnel/other/session-1'),
			sameIdTwice: await follow('/agents/tunnel/my-desktop/session-1', { sameIdTwice: true }),
			navigatesFirst: await follow('/agents/tunnel/my-desktop/session-1', { navigatesFirst: true }),
			picksPlaceFirst: await follow('/agents/tunnel/my-desktop/session-1', { picksPlace: 'first' }),
			picksPlaceWhileLoading: await follow('/agents/tunnel/my-desktop/session-1', { picksPlace: 'whileLoading' }),
			picksPlaceWhileLoadingTask: await follow('/agents/cloud/task-1', { picksPlace: 'whileLoading' }),
		}, {
			tunnelByName: ['select agenthost-tunnel__tunnel-1', 'connect My-Desktop', 'open remote-tunnel__tunnel-1-copilotcli:/session-1'],
			tunnelByIdAtRoot: ['select agenthost-tunnel__tunnel-2', 'connect laptop'],
			connectedEnvironment: ['select agenthost-cloudsandbox__env-1', 'open remote-cloudsandbox__env-1-copilotcli:/session-1'],
			cloudTask: ['select githubsandbox', 'open cloud-sandbox-task:/task-1'],
			unknownTunnel: [],
			sameIdTwice: ['select agenthost-tunnel__tunnel-1', 'connect My-Desktop'],
			navigatesFirst: ['open another session'],
			picksPlaceFirst: ['pick another place'],
			picksPlaceWhileLoading: ['select agenthost-tunnel__tunnel-1', 'connect My-Desktop', 'pick another place'],
			picksPlaceWhileLoadingTask: ['select githubsandbox', 'pick another place'],
		});
	});
});
