/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, IReference } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { hasKey } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentHostConnectionsService } from '../../../../../platform/agentHost/browser/agentHostConnectionsService.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { identityAgentHostResourceUriMapper } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IAgentConnection, IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { buildExternalOpenSessionLinkUri, buildOpenSessionLinkUri } from '../../../../../platform/agentHost/common/openSessionLink.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { AgentSubscriptionManager, IAgentSubscription } from '../../../../../platform/agentHost/common/state/agentSubscription.js';
import { chatTurnStarted } from '../../../../../platform/agentHost/test/common/chatActionBuilders.js';
import { IStateSnapshot } from '../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { buildChatUri, buildDefaultChatUri, ChatInteractivity, ChatOriginKind, ChatState, ComponentToState, createChatState, createSessionState, MessageKind, ResponsePartKind, SessionLifecycle, SessionState, SessionStatus, StateComponents, TurnState } from '../../../../../platform/agentHost/common/state/sessionState.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { TestPathService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { IAgentHostSessionsProvider } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { GetRemoteSessionTool } from '../../browser/getRemoteSessionTool.js';
import { RemoteSessionToolsEnabledSettingId } from '../../common/remoteSessions.js';
import { DevContainerHandoffEnabledSettingId } from '../../../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { RemoteSessionInspector } from '../../browser/remoteSessionInspector.js';
import { readRemoteSessionState, resolveRemoteSessionReference } from '../../browser/remoteSessionSource.js';

const backendSession = URI.parse('ahp-session:/same-id');
const defaultChat = buildDefaultChatUri(backendSession);
const peerChat = buildChatUri(backendSession, 'peer');

class InspectionConnection extends mock<IAgentHostService>() {
	override readonly clientId = 'window-client';
	override readonly onAgentHostStart = Event.None;
	override readonly onAgentHostExit = Event.None;
	override readonly resourceUris = identityAgentHostResourceUriMapper;
	readonly manager: AgentSubscriptionManager;
	readonly snapshots = new Map<string, IStateSnapshot | Promise<IStateSnapshot>>();
	readonly subscribed: string[] = [];
	readonly unsubscribed: string[] = [];
	readonly didSubscribe = new DeferredPromise<void>();
	readonly didSubscribeToDefaultChat = new DeferredPromise<void>();
	dispatches = 0;
	private clientSeq = 0;

	constructor(store: Pick<DisposableStore, 'add'>, label: string) {
		super();
		const summary = {
			resource: backendSession.toString(), provider: 'copilotcli', title: label, status: SessionStatus.Idle,
			createdAt: '2026-01-01T00:00:00.000Z', modifiedAt: '2026-01-01T00:00:00.000Z',
		};
		const chats = [defaultChat, peerChat].map(resource => ({
			resource, title: `${label} ${resource === defaultChat ? 'default' : 'peer'}`,
			status: SessionStatus.Idle, modifiedAt: summary.modifiedAt,
		}));
		this.setState(backendSession.toString(), {
			...createSessionState(summary), lifecycle: SessionLifecycle.Ready, defaultChat, chats,
		});
		for (const chat of chats) {
			this.setState(chat.resource, {
				...createChatState(chat),
				turns: [{
					id: 'turn-1', message: { text: 'Task', origin: { kind: MessageKind.Agent } },
					responseParts: [{ kind: ResponsePartKind.Markdown, id: 'reply', content: chat.title }],
					state: TurnState.Complete, usage: undefined,
				}],
			});
		}
		this.manager = store.add(new AgentSubscriptionManager(this.clientId, () => ++this.clientSeq, () => { }, async resource => {
			this.subscribed.push(resource.toString());
			void this.didSubscribe.complete();
			if (resource.toString() === defaultChat) {
				void this.didSubscribeToDefaultChat.complete();
			}
			const snapshot = this.snapshots.get(resource.toString());
			if (!snapshot) {
				throw new Error('Session not found');
			}
			return snapshot;
		}, resource => this.unsubscribed.push(resource.toString())));
		this.manager.handleRootSnapshot({ agents: [] }, 0);
	}

	setState(resource: string, state: SessionState | ChatState): void {
		this.snapshots.set(resource, { resource, state, fromSeq: 0 });
	}

	override get rootState() { return this.manager.rootState; }

	override getSubscriptionUnmanaged<T extends StateComponents>(_kind: T, resource: URI): IAgentSubscription<ComponentToState[T]> | undefined {
		return this.manager.getSubscriptionUnmanaged(resource);
	}

	override getSubscription<T extends StateComponents>(kind: T, resource: URI, owner: string): IReference<IAgentSubscription<ComponentToState[T]>> {
		return this.manager.getSubscription(kind, resource, owner);
	}

	override dispatch(): void {
		this.dispatches++;
		throw new Error('Inspection must not dispatch');
	}
}

suite('RemoteSessionInspector', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const resource = URI.parse('remote-first-copilotcli:/same-id');

	function setup(catalogOnly = false, productUrlProtocol = 'vscode-insiders') {
		const local = new InspectionConnection(store, 'Local');
		const first = new InspectionConnection(store, 'First');
		const second = new InspectionConnection(store, 'Second');
		const hosts = new Map([['first', first], ['second', second]]);
		const changed = store.add(new Emitter<void>());
		const providers = ['first', 'second'].map(address => upcastPartial<IAgentHostSessionsProvider>({
			id: `agenthost-${address}`, label: address, remoteAddress: address,
			connectionStatus: observableValue<RemoteAgentHostConnectionStatus>('status', { kind: 'connected' }),
			sessionListVersion: observableValue('sessionListVersion', 1),
		}));
		const remoteService = new class extends mock<IRemoteAgentHostService>() {
			override readonly onDidChangeConnections = changed.event;
			override get connections() {
				return providers.filter(provider => provider.remoteAddress !== undefined).map(provider => ({
					address: provider.remoteAddress!, name: provider.label, clientId: provider.id,
					status: provider.connectionStatus!.get().kind === 'connected' ? RemoteAgentHostConnectionStatus.connected : RemoteAgentHostConnectionStatus.disconnected,
				}));
			}
			override getConnection(address: string): IAgentConnection | undefined {
				return providers.find(provider => provider.remoteAddress === address)?.connectionStatus?.get().kind === 'connected'
					? hosts.get(address) : undefined;
			}
			override getConnectionByAuthority(authority: string) { return this.getConnection(authority); }
		}();
		const connections = store.add(new AgentHostConnectionsService(local, remoteService, new TestPathService(), upcastPartial<ILabelService>({ registerFormatter: () => Disposable.None })));
		let sessionResources = [
			connections.registerSessionResource(backendSession, 'first', 'copilotcli'),
		];
		let hiddenSessionResources: URI[] = [];
		const sessionsManagementService = new class extends mock<ISessionsManagementService>() {
			override getSessions(options?: { readonly includeHidden?: boolean }) {
				return [...sessionResources, ...(options?.includeHidden ? hiddenSessionResources : [])]
					.map(resource => upcastPartial<ISession>({ resource }));
			}
		}();
		const providersService = new class extends mock<ISessionsProvidersService>() {
			override getProviders() {
				return catalogOnly ? [upcastPartial<ISessionsProvider>({
					id: 'agenthost-cloud-tasks',
					getSessions: () => [upcastPartial<ISession>({ sessionId: 'catalog-session', resource: URI.parse('cloud-sandbox-task:/task') })],
					getSessionProvider: id => id === 'catalog-session' ? providers[0] : undefined,
				})] : providers;
			}
		}();
		const configuration = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true, [RemoteSessionToolsEnabledSettingId]: true });
		store.add(configuration.onDidChangeConfigurationEmitter);
		const warnings: string[] = [];
		const logService = new class extends NullLogService {
			override warn(message: string): void { warnings.push(message); }
		}();
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IAgentHostConnectionsService, connections);
		instantiationService.stub(ISessionsManagementService, sessionsManagementService);
		instantiationService.stub(ISessionsProvidersService, providersService);
		instantiationService.stub(IConfigurationService, configuration);
		instantiationService.stub(ILogService, logService);
		instantiationService.stub(IProductService, upcastPartial<IProductService>({ urlProtocol: productUrlProtocol }));
		const inspector = instantiationService.createInstance(RemoteSessionInspector);
		const tool = instantiationService.createInstance(GetRemoteSessionTool);
		const inspect = (reference = resource.toString(), token = CancellationToken.None) => inspector.inspect(reference, token);
		const setSessionResources = (...resources: URI[]) => { sessionResources = resources; };
		const setHiddenSessionResources = (...resources: URI[]) => { hiddenSessionResources = resources; };
		return { inspect, tool, first, second, local, providers, hosts, changed, configuration, warnings, connections, setSessionResources, setHiddenSessionResources };
	}

	test('inspects an acquired Cloud runtime through its public catalog without connecting or registering that runtime', async () => {
		const { inspect, connections, first, second, local } = setup(true);
		const resource = URI.parse('cloud-sandbox-task:/task');
		store.add(connections.registerSessionResourceAlias(resource, backendSession, 'first', 'copilotcli'));
		const result = await inspect(resource.toString());
		assert.deepStrictEqual({
			title: result.status === 'unavailable' ? result.reason : result.title,
			host: result.host, session: result.session,
			otherHosts: [...second.subscribed, ...local.subscribed],
			dispatches: first.dispatches,
		}, { title: 'First default', host: { id: 'agenthost-first', label: 'first' }, session: resource.toString(), otherHosts: [], dispatches: 0 });
	});

	test('inspects exact session, peer-chat and open-link references without a workbench chat model', async () => {
		const { inspect, first, second, local } = setup();
		const result = await inspect();
		const peer = await inspect(resource.with({ fragment: 'peer' }).toString());
		const link = await inspect(buildOpenSessionLinkUri(resource, 'peer'));
		assert.deepStrictEqual({
			result, peerMatchesLink: peer, peerResponse: peer.status !== 'unavailable' && peer.latestTurn?.response,
			subscriptions: first.manager.getActiveSubscriptions(), dispatches: first.dispatches,
			otherHosts: [...second.subscribed, ...local.subscribed],
		}, {
			result: {
				session: resource.toString(), chat: resource.toString(),
				openLink: buildOpenSessionLinkUri(backendSession, undefined, undefined, 'first'), host: { id: 'agenthost-first', label: 'first' },
				chats: [
					{ title: 'First default', openLink: buildOpenSessionLinkUri(backendSession, undefined, undefined, 'first'), main: true },
					{ title: 'First peer', openLink: buildOpenSessionLinkUri(backendSession, 'peer', undefined, 'first') },
				],
				status: 'completed', title: 'First default', queuedMessages: 0, hasSteeringMessage: false,
				latestTurn: { id: 'turn-1', status: 'completed', response: 'First default', error: null, truncated: false },
			},
			peerMatchesLink: link,
			peerResponse: 'First peer',
			subscriptions: [], dispatches: 0, otherHosts: [],
		});
	});

	test('a copied host-free product link resolves to its unique remote session and preserves its chat', async () => {
		const { inspect, second, local, setSessionResources } = setup();
		setSessionResources(resource);
		const link = buildExternalOpenSessionLinkUri('vscode-insiders', backendSession, 'peer');
		const result = await inspect(link);
		assert.deepStrictEqual({
			session: result.session,
			chat: result.chat,
			openLink: result.openLink,
			host: result.host,
			status: result.status,
			response: result.status === 'unavailable' ? undefined : result.latestTurn?.response,
			otherHosts: [...second.subscribed, ...local.subscribed],
		}, {
			session: resource.toString(),
			chat: resource.with({ fragment: 'peer' }).toString(),
			openLink: buildOpenSessionLinkUri(backendSession, 'peer', undefined, 'first'),
			host: { id: 'agenthost-first', label: 'first' },
			status: 'completed',
			response: 'First peer',
			otherHosts: [],
		});
	});

	test('copied Stable, Insiders and Code OSS URLs resolve across product channels', async () => {
		const protocols = ['vscode', 'vscode-insiders', 'code-oss'];
		for (const productUrlProtocol of protocols) {
			const { inspect, setSessionResources } = setup(false, productUrlProtocol);
			setSessionResources(resource);
			const expected = await inspect();

			assert.deepStrictEqual(
				await Promise.all(protocols.map(protocol => inspect(buildExternalOpenSessionLinkUri(protocol, backendSession)))),
				protocols.map(() => expected),
			);
			await assert.rejects(inspect(buildExternalOpenSessionLinkUri('unrelated', backendSession)), /host-qualified/);
		}
	});

	test('a product URL copied from a frontend session link resolves like the original link', async () => {
		const { inspect, setSessionResources } = setup();
		setSessionResources(resource);
		const link = buildOpenSessionLinkUri(resource, 'peer');
		const copiedLink = buildExternalOpenSessionLinkUri('vscode-insiders', resource, 'peer');

		assert.deepStrictEqual(await inspect(copiedLink), await inspect(link));
	});

	test('a copied catalog-alias URL resolves through its owning host without false ambiguity', async () => {
		const { inspect, connections, setSessionResources } = setup(true);
		const alias = URI.parse('cloud-sandbox-task:/task');
		store.add(connections.registerSessionResourceAlias(alias, backendSession, 'first', 'copilotcli'));
		setSessionResources(alias, resource);
		const copiedLink = buildExternalOpenSessionLinkUri('vscode-insiders', alias);

		assert.deepStrictEqual(await inspect(copiedLink), await inspect(alias.toString()));
	});

	test('a copied frontend URL resolves when only its catalog alias is listed', async () => {
		const { inspect, connections, setSessionResources } = setup(true);
		const alias = URI.parse('cloud-sandbox-task:/task');
		store.add(connections.registerSessionResourceAlias(alias, backendSession, 'first', 'copilotcli'));
		connections.registerSessionResource(backendSession, 'second', 'copilotcli');
		setSessionResources(alias, resource.with({ scheme: 'remote-second-copilotcli' }));
		const copiedLink = buildExternalOpenSessionLinkUri('vscode-insiders', resource, 'peer');

		assert.deepStrictEqual(await inspect(copiedLink), await inspect(alias.with({ fragment: 'peer' }).toString()));
	});

	test('a copied frontend URL keeps its registered owner when only another host alias is listed', async () => {
		const { inspect, connections, second, local, setSessionResources } = setup();
		const alias = URI.parse('cloud-sandbox-task:/task');
		store.add(connections.registerSessionResourceAlias(alias, backendSession, 'second', 'copilotcli'));
		setSessionResources(alias);
		const expected = await inspect();
		const result = await inspect(buildExternalOpenSessionLinkUri('vscode-insiders', resource));

		assert.deepStrictEqual({
			result, otherHosts: [...second.subscribed, ...local.subscribed],
		}, { result: expected, otherHosts: [] });
	});

	test('a copied backend URL rejects a registered remote identity omitted from session models', async () => {
		const { inspect, connections, first, second, local, setSessionResources } = setup();
		const secondResource = connections.registerSessionResource(backendSession, 'second', 'copilotcli');
		setSessionResources(resource);
		const qualified = await inspect(secondResource.toString());

		await assert.rejects(inspect(buildExternalOpenSessionLinkUri('vscode-insiders', backendSession)), /more than one host/);
		assert.deepStrictEqual({
			qualifiedResponse: qualified.status === 'unavailable' ? undefined : qualified.latestTurn?.response,
			subscriptions: [first, second, local].map(connection => connection.subscribed),
		}, { qualifiedResponse: 'Second default', subscriptions: [[], [backendSession.toString(), defaultChat.toString()], []] });
	});

	test('copied URLs inspect registered identities without listed session models', async () => {
		const { inspect, second, local, setSessionResources } = setup();
		setSessionResources();
		const expected = await inspect(resource.with({ fragment: 'peer' }).toString());
		const results = await Promise.all([backendSession, resource].map(session =>
			inspect(buildExternalOpenSessionLinkUri('vscode-insiders', session, 'peer'))));

		assert.deepStrictEqual({ results, otherHosts: [...second.subscribed, ...local.subscribed] }, {
			results: [expected, expected], otherHosts: [],
		});
	});

	test('a copied backend URL rejects incomplete initial discovery before checking uniqueness', async () => {
		const { inspect, connections, providers, first, second, setSessionResources } = setup();
		const version = observableValue('sessionListVersion', 0);
		providers[1] = { ...providers[1], sessionListVersion: version };
		setSessionResources(resource);
		const copiedLink = buildExternalOpenSessionLinkUri('vscode-insiders', backendSession);

		await assert.rejects(inspect(copiedLink), /session discovery is still in progress/i);
		connections.registerSessionResource(backendSession, 'second', 'copilotcli');
		setSessionResources(resource, resource.with({ scheme: 'remote-second-copilotcli' }));
		version.set(1, undefined);
		await assert.rejects(inspect(copiedLink), /more than one host/);
		assert.deepStrictEqual([first.subscribed, second.subscribed], [[], []]);
	});

	test('known-host links and offline hosts do not require unrelated initial discovery', async () => {
		const { inspect, providers, setSessionResources } = setup();
		providers[1] = { ...providers[1], sessionListVersion: observableValue('sessionListVersion', 0) };
		setSessionResources(resource);
		const expected = await inspect(resource.with({ fragment: 'peer' }).toString());
		const qualified = await inspect(buildExternalOpenSessionLinkUri('vscode-insiders', backendSession, 'peer', undefined, 'first'));
		const frontend = await inspect(buildExternalOpenSessionLinkUri('vscode-insiders', resource, 'peer'));
		providers[1] = { ...providers[1], connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.disconnected) };
		const backend = await inspect(buildExternalOpenSessionLinkUri('vscode-insiders', backendSession, 'peer'));

		assert.deepStrictEqual([qualified, frontend, backend], [expected, expected, expected]);
	});

	test('initial discovery on a live local host prevents remote fallback but an inactive local host does not', async () => {
		const { inspect, providers, setSessionResources } = setup();
		const localProvider = upcastPartial<IAgentHostSessionsProvider>({
			id: 'local-agent-host',
			sessionListVersion: observableValue('sessionListVersion', 0),
			getRootState: () => ({ agents: [] }),
		});
		providers.push(localProvider);
		setSessionResources(resource);
		const copiedLink = buildExternalOpenSessionLinkUri('vscode-insiders', backendSession);

		await assert.rejects(inspect(copiedLink), /session discovery is still in progress/i);
		providers[2] = { ...localProvider, getRootState: () => undefined };
		assert.deepStrictEqual(await inspect(copiedLink), await inspect());
	});

	test('a copied URL with no known session reports that it cannot identify the target', async () => {
		const { inspect, first, second, local, setSessionResources } = setup();
		setSessionResources();

		await assert.rejects(inspect(buildExternalOpenSessionLinkUri('vscode-insiders', URI.parse('ahp-session:/missing'))), /does not match any known session/);
		assert.deepStrictEqual([first, second, local].map(connection => connection.subscribed), [[], [], []]);
	});

	test('a copied host-free product link rejects matching sessions hidden by the current listing scope', async () => {
		const { inspect, connections, first, second, setSessionResources, setHiddenSessionResources } = setup();
		connections.registerSessionResource(backendSession, 'second', 'copilotcli');
		setSessionResources(resource);
		setHiddenSessionResources(URI.parse('remote-second-copilotcli:/same-id'));
		const link = buildExternalOpenSessionLinkUri('vscode-insiders', backendSession);

		await assert.rejects(inspect(link), /more than one host/);
		assert.deepStrictEqual([first.subscribed, second.subscribed], [[], []]);
	});

	test('a copied backend URL rejects a hidden registered local identity without a listed local model', async () => {
		const { inspect, connections, first, second, local, setSessionResources } = setup();
		setSessionResources(resource);
		connections.registerSessionResource(backendSession, undefined, 'claude');

		await assert.rejects(inspect(buildExternalOpenSessionLinkUri('vscode-insiders', backendSession)), /more than one host/);
		assert.deepStrictEqual([first, second, local].map(connection => connection.subscribed), [[], [], []]);
	});

	test('copied known-host references stay remote when the backend also has a hidden local identity', async () => {
		const { inspect, connections, second, local, setSessionResources } = setup();
		setSessionResources(resource);
		connections.registerSessionResource(backendSession, undefined, 'claude');
		const expected = await inspect(resource.with({ fragment: 'peer' }).toString());
		const results = await Promise.all([
			inspect(buildExternalOpenSessionLinkUri('vscode-insiders', backendSession, 'peer', undefined, 'first')),
			inspect(buildExternalOpenSessionLinkUri('vscode-insiders', resource, 'peer')),
		]);

		assert.deepStrictEqual({ results, otherHosts: [...second.subscribed, ...local.subscribed] }, {
			results: [expected, expected], otherHosts: [],
		});
	});

	test('a copied host-qualified product link stays on its named host and never falls back', async () => {
		const { inspect, first, second, connections, setSessionResources } = setup();
		setSessionResources(resource);
		connections.registerSessionResource(backendSession, 'second', 'copilotcli');
		const qualifiedLink = buildExternalOpenSessionLinkUri('vscode-insiders', backendSession, undefined, undefined, 'second');
		const result = await inspect(qualifiedLink);
		assert.strictEqual(result.status === 'unavailable' ? result.reason : result.latestTurn?.response, 'Second default');

		const unavailableHostLink = buildExternalOpenSessionLinkUri('vscode-insiders', backendSession, undefined, undefined, 'unavailable-host');
		await assert.rejects(inspect(unavailableHostLink), /host-qualified/);
		assert.deepStrictEqual({ first: first.subscribed, second: second.subscribed }, {
			first: [],
			second: [backendSession.toString(), defaultChat.toString()],
		});
	});

	test('external links are not enabled for remote message routing', async () => {
		const { connections } = setup();
		const externalLink = buildExternalOpenSessionLinkUri('vscode-insiders', backendSession);
		await assert.rejects(resolveRemoteSessionReference(externalLink, connections), /host-qualified/);
	});

	test('default-chat references normalize without selecting a peer', async () => {
		const { inspect } = setup();
		assert.deepStrictEqual(await inspect(`${buildOpenSessionLinkUri(resource)}?chat=default`), await inspect(resource.with({ fragment: 'default' }).toString()));
	});

	test('identical backend IDs on different hosts stay distinct', async () => {
		const { inspect, connections, first, second } = setup();
		connections.registerSessionResource(backendSession, 'second', 'copilotcli');
		const results = await Promise.all([
			inspect(resource.toString()), inspect(resource.with({ scheme: 'remote-second-copilotcli' }).toString()),
		]);
		assert.deepStrictEqual({
			responses: results.map(result => result.status !== 'unavailable' && result.latestTurn?.response),
			links: results.map(result => result.openLink),
			references: [first, second].map(connection => connection.manager.getActiveSubscriptions()),
		}, {
			responses: ['First default', 'Second default'],
			links: [
				buildOpenSessionLinkUri(backendSession, undefined, undefined, 'first'),
				buildOpenSessionLinkUri(backendSession, undefined, undefined, 'second'),
			],
			references: [[], []],
		});
	});

	test('lists host-qualified links for visible peer chats, excluding tool and hidden chats', async () => {
		const { inspect, first } = setup();
		const toolChat = buildChatUri(backendSession, 'worker');
		const hiddenChat = buildChatUri(backendSession, 'hidden');
		const sessionState: SessionState = {
			...createSessionState({
				resource: backendSession.toString(), provider: 'copilotcli', title: 'First', status: SessionStatus.Idle,
				createdAt: '', modifiedAt: '',
			}),
			lifecycle: SessionLifecycle.Ready,
			defaultChat,
			chats: [
				{ resource: peerChat, title: 'First peer', status: SessionStatus.Idle, modifiedAt: '' },
				{ resource: defaultChat, title: 'First default', status: SessionStatus.Idle, modifiedAt: '' },
				{
					resource: toolChat, title: 'Worker', status: SessionStatus.Idle, modifiedAt: '',
					origin: { kind: ChatOriginKind.Tool, chat: defaultChat, toolCallId: 'tool-call' },
				},
				{ resource: hiddenChat, title: 'Private chat', status: SessionStatus.Idle, modifiedAt: '', interactivity: ChatInteractivity.Hidden },
			],
		};
		first.setState(backendSession.toString(), sessionState);

		const result = await inspect();
		first.setState(backendSession.toString(), { ...sessionState, chats: sessionState.chats.filter(chat => chat.resource !== peerChat) });
		const withoutPeers = await inspect();
		assert.deepStrictEqual({ chats: result.chats, withoutPeers: withoutPeers.chats }, {
			chats: [
				{ title: 'First peer', openLink: buildOpenSessionLinkUri(backendSession, 'peer', undefined, 'first') },
				{ title: 'First default', openLink: buildOpenSessionLinkUri(backendSession, undefined, undefined, 'first'), main: true },
			],
			withoutPeers: undefined,
		});
	});

	test('discovered links inspect the intended chats when advertised resources share a short id', async () => {
		const { inspect, first, connections } = setup();
		connections.registerSessionResource(backendSession, 'first', 'copilotcli');
		const peers = ['first', 'second'].map(name => ({
			resource: buildChatUri(`copilot:/${name}`, 'peer'), title: `${name} peer`,
			status: SessionStatus.Idle, modifiedAt: '',
		}));
		first.setState(backendSession.toString(), {
			...createSessionState({ resource: backendSession.toString(), provider: 'copilotcli', title: 'First', status: SessionStatus.Idle, createdAt: '', modifiedAt: '' }),
			lifecycle: SessionLifecycle.Ready,
			defaultChat,
			chats: [{ resource: defaultChat, title: 'First default', status: SessionStatus.Idle, modifiedAt: '' }, ...peers],
		});
		for (const peer of peers) {
			first.setState(peer.resource, createChatState(peer));
		}

		const result = await inspect();
		const resolved = await Promise.all((result.chats ?? []).map(async chat => {
			const target = await inspect(chat.openLink);
			return { title: target.status === 'unavailable' ? target.reason : target.title, status: target.status };
		}));
		assert.deepStrictEqual(resolved, [
			{ title: 'First default', status: 'completed' },
			{ title: 'first peer', status: 'idle' },
			{ title: 'second peer', status: 'idle' },
		]);
	});

	test('links to an opaque peer chat advertised with a non-AHP URI', async () => {
		const { inspect, first, connections } = setup();
		connections.registerSessionResource(backendSession, 'first', 'copilotcli');
		const opaqueDefault = URI.parse('other-chat://example/default').toString();
		const opaqueChat = URI.parse('other-chat://example/peer?scope=one&view=two#thread').toString();
		const defaultSummary = { resource: opaqueDefault, title: 'Opaque default', status: SessionStatus.Idle, modifiedAt: '' };
		const opaqueSummary = { resource: opaqueChat, title: 'Opaque peer', status: SessionStatus.Idle, modifiedAt: '' };
		first.setState(backendSession.toString(), {
			...createSessionState({ resource: backendSession.toString(), provider: 'copilotcli', title: 'First', status: SessionStatus.Idle, createdAt: '', modifiedAt: '' }),
			lifecycle: SessionLifecycle.Ready,
			defaultChat: opaqueDefault,
			chats: [defaultSummary, opaqueSummary],
		});
		first.setState(opaqueDefault, createChatState(defaultSummary));
		first.setState(opaqueChat, createChatState(opaqueSummary));

		const result = await inspect();
		const peerLink = result.chats?.find(chat => chat.title === 'Opaque peer')?.openLink;
		const peer = peerLink ? await inspect(peerLink) : undefined;
		assert.deepStrictEqual({
			chats: result.chats, chat: peer?.chat, status: peer?.status,
			title: peer?.status !== 'unavailable' ? peer?.title : undefined,
		}, {
			chats: [
				{ title: 'Opaque default', openLink: buildOpenSessionLinkUri(backendSession, undefined, undefined, 'first'), main: true },
				{ title: 'Opaque peer', openLink: buildOpenSessionLinkUri(backendSession, opaqueChat, undefined, 'first') },
			],
			chat: resource.with({ fragment: opaqueChat }).toString(), status: 'idle', title: 'Opaque peer',
		});
	});

	test('rejects unqualified, local and ambiguous references instead of guessing a target', async () => {
		const { inspect, first, second, local, connections, setSessionResources } = setup();
		for (const reference of [
			'origin', 'same-id', backendSession.toString(), 'agent-host-copilotcli:/same-id',
			'file:///same-id', 'remote-first-copilotcli:/', 'remote-first-copilotcli://wrong/same-id',
			`${resource.toString()}?chat=peer`,
			`${buildOpenSessionLinkUri(resource)}?chat=`,
			`${buildOpenSessionLinkUri(resource)}?chat=%E0`,
			`${buildOpenSessionLinkUri(resource)}?chat=peer&chat=other`,
			`${buildOpenSessionLinkUri(resource)}?chatId=peer`,
		]) {
			await assert.rejects(inspect(reference), Error, reference);
		}
		connections.registerSessionResource(backendSession, 'second', 'copilotcli');
		await assert.rejects(inspect(buildExternalOpenSessionLinkUri('vscode-insiders', backendSession)), /more than one host/);

		const localBackend = URI.parse('ahp-session:/local-only');
		setSessionResources(connections.registerSessionResource(localBackend, undefined, 'copilotcli'));
		await assert.rejects(inspect(buildExternalOpenSessionLinkUri('vscode-insiders', localBackend)), /remote agent host registered/);
		assert.deepStrictEqual([first, second, local].map(connection => connection.subscribed), [[], [], []]);
	});

	test('a missing peer chat is unavailable, never replaced by the default chat', async () => {
		const { inspect, first, warnings } = setup();
		const result = await inspect(resource.with({ fragment: 'missing' }).toString());
		assert.deepStrictEqual({
			status: result.status, reason: result.status === 'unavailable' && result.reason.includes('exact target chat'),
			subscriptions: first.subscribed, remaining: first.manager.getActiveSubscriptions(), warnings: warnings.length,
		}, { status: 'unavailable', reason: true, subscriptions: [backendSession.toString()], remaining: [], warnings: 1 });
	});

	test('reads the peer its backend session advertises whatever session its URI encodes', async () => {
		const { inspect, first } = setup();
		first.setState(backendSession.toString(), {
			...createSessionState({ resource: backendSession.toString(), provider: 'copilotcli', title: 'Test', status: SessionStatus.Idle, createdAt: '', modifiedAt: '' }),
			chats: [{ resource: buildChatUri('copilotcli:/other', 'peer'), title: 'Other', status: SessionStatus.Idle, modifiedAt: '' }],
		});
		const result = await inspect(resource.with({ fragment: 'peer' }).toString());
		// The fixture has no state for the advertised chat, so inspection stops after subscribing to it.
		assert.deepStrictEqual({ status: result.status, subscriptions: first.subscribed }, {
			status: 'unavailable', subscriptions: [backendSession.toString(), buildChatUri('copilotcli:/other', 'peer')],
		});
	});

	test('rejects a mismatched chat snapshot instead of returning another chat', async () => {
		const { inspect, first } = setup();
		first.setState(defaultChat, createChatState({ resource: peerChat, title: 'Wrong chat', status: SessionStatus.Idle, modifiedAt: '' }));
		const result = await inspect();
		assert.deepStrictEqual({
			status: result.status, reason: result.status === 'unavailable' && result.reason.includes('identity changed'),
			remaining: first.manager.getActiveSubscriptions(),
		}, { status: 'unavailable', reason: true, remaining: [] });
	});

	test('reports disconnected hosts without returning stale state or reconnecting', async () => {
		const { inspect, first, providers } = setup();
		providers[0] = { ...providers[0], connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.disconnected) };
		const result = await inspect();
		assert.deepStrictEqual({
			status: result.status, reason: result.status === 'unavailable' && result.reason.includes('disconnected'),
			subscriptions: first.subscribed, dispatches: first.dispatches, hasResponse: hasKey(result, { latestTurn: true }),
		}, { status: 'unavailable', reason: true, subscriptions: [], dispatches: 0, hasResponse: false });
	});

	test('reads server-confirmed state and preserves existing subscription owners', async () => {
		const { inspect, first } = setup();
		const session = store.add(first.getSubscription(StateComponents.Session, backendSession, 'existing-owner'));
		const chat = store.add(first.getSubscription(StateComponents.Chat, URI.parse(defaultChat), 'existing-owner'));
		await readRemoteSessionState(session.object, CancellationToken.None);
		const original = await readRemoteSessionState(chat.object, CancellationToken.None);
		first.manager.dispatchOptimistic(defaultChat, chatTurnStarted('unconfirmed', 'Not acknowledged yet', '2026-01-01T00:01:00.000Z'));
		const before = first.manager.getActiveSubscriptions();
		const result = await inspect();
		assert.deepStrictEqual({
			response: result.status !== 'unavailable' && result.latestTurn?.response,
			verifiedUnchanged: chat.object.verifiedValue === original,
			owners: first.manager.getActiveSubscriptions(), unsubscribed: first.unsubscribed, dispatches: first.dispatches,
		}, { response: 'First default', verifiedUnchanged: true, owners: before, unsubscribed: [], dispatches: 0 });
	});

	test('subscription errors produce explicit unavailable results and release references', async () => {
		const { inspect, first, warnings } = setup();
		first.snapshots.delete(defaultChat);
		const result = await inspect();
		assert.deepStrictEqual({
			status: result.status, reason: result.status === 'unavailable' && result.reason,
			remaining: first.manager.getActiveSubscriptions(), warnings: warnings.length,
		}, { status: 'unavailable', reason: 'Session not found', remaining: [], warnings: 1 });
	});

	test('disconnect during hydration does not read a replacement connection', async () => {
		const { inspect, first, second, hosts, changed } = setup();
		const pending = new DeferredPromise<IStateSnapshot>();
		first.snapshots.set(backendSession.toString(), pending.p);
		const operation = inspect();
		await first.didSubscribe.p;
		hosts.set('first', second);
		changed.fire();
		const result = await operation;
		assert.deepStrictEqual({
			status: result.status, reason: result.status === 'unavailable' && result.reason.includes('connection changed'),
			remaining: first.manager.getActiveSubscriptions(), replacementReads: second.subscribed,
		}, { status: 'unavailable', reason: true, remaining: [], replacementReads: [] });
	});

	test('disconnect after reading the catalog does not return stale chat links', async () => {
		const { inspect, first, second, hosts, changed } = setup();
		first.snapshots.set(defaultChat, new DeferredPromise<IStateSnapshot>().p);
		const operation = inspect();
		await first.didSubscribeToDefaultChat.p;
		hosts.set('first', second);
		changed.fire();
		const result = await operation;
		assert.deepStrictEqual({
			status: result.status, reason: result.status === 'unavailable' && result.reason.includes('connection changed'),
			hasChats: hasKey(result, { chats: true }), remaining: first.manager.getActiveSubscriptions(),
		}, { status: 'unavailable', reason: true, hasChats: false, remaining: [] });
	});

	test('times out an unhydrated subscription without retaining it', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { inspect, first } = setup();
		first.snapshots.set(backendSession.toString(), new DeferredPromise<IStateSnapshot>().p);
		const result = await inspect();
		assert.deepStrictEqual({
			status: result.status, reason: result.status === 'unavailable' && result.reason.includes('Timed out'),
			remaining: first.manager.getActiveSubscriptions(),
		}, { status: 'unavailable', reason: true, remaining: [] });
	}));

	test('caller cancellation is not converted into unavailable and releases the subscription', async () => {
		const { inspect, first, warnings } = setup();
		first.snapshots.set(backendSession.toString(), new DeferredPromise<IStateSnapshot>().p);
		const cancellation = store.add(new CancellationTokenSource());
		const operation = inspect(resource.toString(), cancellation.token);
		await first.didSubscribe.p;
		cancellation.cancel();
		await assert.rejects(operation, /Canceled/);
		assert.deepStrictEqual({ remaining: first.manager.getActiveSubscriptions(), warnings }, { remaining: [], warnings: [] });
	});

	for (const enabled of [undefined, false]) {
		test(`remote tools require opt-in to inspect sessions: ${enabled}`, async () => {
			const { inspect, first, configuration } = setup();
			await configuration.setUserConfiguration(RemoteSessionToolsEnabledSettingId, enabled);
			await assert.rejects(inspect(), /disabled/);
			assert.deepStrictEqual(first.subscribed, []);
		});
	}

	test('disabled remote hosts, disabled AI and pre-cancelled calls never subscribe', async () => {
		const { inspect, first, configuration } = setup();
		await configuration.setUserConfiguration(RemoteAgentHostsEnabledSettingId, false);
		await assert.rejects(inspect(), /disabled/);
		await configuration.setUserConfiguration(RemoteAgentHostsEnabledSettingId, true);
		await configuration.setUserConfiguration('chat.disableAIFeatures', true);
		await assert.rejects(inspect(), /disabled/);
		await configuration.setUserConfiguration('chat.disableAIFeatures', false);
		const cancellation = store.add(new CancellationTokenSource());
		cancellation.cancel();
		await assert.rejects(inspect(resource.toString(), cancellation.token), /Canceled/);
		assert.deepStrictEqual(first.subscribed, []);
	});

	for (const setting of [RemoteAgentHostsEnabledSettingId, RemoteSessionToolsEnabledSettingId]) {
		test(`disabling ${setting} during a read prevents returning remote content`, async () => {
			const { inspect, first, configuration } = setup();
			const snapshot = first.snapshots.get(backendSession.toString());
			assert.ok(snapshot);
			const pending = new DeferredPromise<IStateSnapshot>();
			first.snapshots.set(backendSession.toString(), pending.p);
			const operation = inspect();
			await first.didSubscribe.p;
			await configuration.setUserConfiguration(setting, false);
			await pending.complete(await snapshot);
			await assert.rejects(operation, /disabled/);
			assert.deepStrictEqual({
				subscriptions: first.subscribed, remaining: first.manager.getActiveSubscriptions(),
			}, { subscriptions: [backendSession.toString()], remaining: [] });
		});
	}

	test('tool advertises read-only scoped inspection and does not read during preparation', async () => {
		const { tool, first } = setup();
		const data = tool.getToolData();
		const prepared = await tool.prepareToolInvocation({ parameters: { session: resource.toString() }, toolCallId: 'inspect', chatSessionResource: undefined }, CancellationToken.None);
		assert.deepStrictEqual({
			name: data.toolReferenceName, runsInWorkspace: data.runsInWorkspace,
			keys: [...new Set(data.when?.keys())].sort(), confirmation: prepared.confirmationMessages, subscriptions: first.subscribed,
			noPolling: data.modelDescription.includes('do not sleep or poll'),
			readOnly: data.modelDescription.includes('Read-only'),
			noReasoning: data.modelDescription.includes('Excludes reasoning'),
			exactReference: data.modelDescription.includes('exact host-qualified references or copied VS Code session URLs that uniquely match a known host, not bare IDs or "origin"'),
			listsChats: data.modelDescription.includes('includes them in `chats` with host-qualified open links'),
		}, {
			name: 'get_remote_session', runsInWorkspace: false,
			keys: [ChatContextKeys.enabled.key, `config.${RemoteAgentHostsEnabledSettingId}`, `config.${RemoteSessionToolsEnabledSettingId}`, `config.${DevContainerHandoffEnabledSettingId}`].sort(),
			confirmation: undefined, subscriptions: [], noPolling: true, readOnly: true, noReasoning: true, exactReference: true, listsChats: true,
		});
	});

	test('tool returns JSON and an untrusted open link, and flags unavailable reads as errors', async () => {
		const { inspect, tool, providers } = setup();
		const expected = await inspect();
		const invocation = { callId: 'inspect', toolId: tool.getToolData().id, parameters: { session: resource.toString() }, context: undefined };
		const result = await tool.invoke(invocation, async () => 0, { report: () => { } }, CancellationToken.None);
		const message = result.toolResultMessage;
		assert.ok(message && typeof message !== 'string');
		providers[0] = { ...providers[0], connectionStatus: observableValue('status', RemoteAgentHostConnectionStatus.disconnected) };
		const unavailable = await tool.invoke(invocation, async () => 0, { report: () => { } }, CancellationToken.None);
		assert.deepStrictEqual({
			content: result.content,
			link: message.value.includes(buildOpenSessionLinkUri(backendSession, undefined, undefined, 'first')), trusted: message.isTrusted,
			failedRead: typeof unavailable.toolResultError === 'string' && unavailable.toolResultError.includes('disconnected'),
		}, {
			content: [{ kind: 'text', value: JSON.stringify(expected) }],
			link: true, trusted: false, failedRead: true,
		});
	});
});
