/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
/* eslint-disable local/code-import-patterns -- This Node-enabled Electron integration test owns an isolated server profile. */
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
/* eslint-enable local/code-import-patterns */
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { join } from '../../../../../base/common/path.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { hasKey } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentHostConnectionsService } from '../../../../../platform/agentHost/browser/agentHostConnectionsService.js';
import { AgentHostProtocolClient } from '../../../../../platform/agentHost/browser/agentHostProtocolClient.js';
import { WebSocketClientTransport } from '../../../../../platform/agentHost/browser/webSocketClientTransport.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IAgentHostResourceService } from '../../../../../platform/agentHost/common/agentHostResourceService.js';
import { agentHostAuthority, identityAgentHostResourceUriMapper } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { buildExternalOpenSessionLinkUri, buildOpenSessionLinkUri } from '../../../../../platform/agentHost/common/openSessionLink.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ActionType } from '../../../../../platform/agentHost/common/state/sessionActions.js';
import { ChatState, SessionState, StateComponents } from '../../../../../platform/agentHost/common/state/sessionState.js';
import { ProtocolMessage } from '../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { chatTurnStarted } from '../../../../../platform/agentHost/test/common/chatActionBuilders.js';
// eslint-disable-next-line local/code-import-patterns, local/code-layering -- Exercise the browser client against the existing real-server test harness.
import { getAgentHostE2ETestTimeout, IServerHandle, startServer, stopServer } from '../../../../../platform/agentHost/test/node/serverIntegrationTestHelpers.js';
import { IAssignmentService } from '../../../../../platform/assignment/common/assignment.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IAgentHostSessionsProvider } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { TestPathService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { GetRemoteSessionTool } from '../../browser/getRemoteSessionTool.js';
import { readRemoteSessionState } from '../../browser/remoteSessionSource.js';
import { RemoteSessionToolsEnabledSettingId } from '../../common/remoteSessions.js';

class RecordingWebSocketClientTransport extends WebSocketClientTransport {
	readonly sent: ProtocolMessage[] = [];

	override send(message: ProtocolMessage): boolean {
		this.sent.push(message);
		return super.send(message);
	}
}

suite('RemoteSessionInspector integration', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a copied Insiders URL reads the latest reply through a real host in another product channel', async function () {
		this.timeout(getAgentHostE2ETestTimeout(30_000, 90_000));
		const userDataDir = await mkdtemp(join(tmpdir(), 'vscode-remote-inspection-'));
		const resources = store.add(new DisposableStore());
		let server: IServerHandle | undefined;
		try {
			server = await startServer({ userDataDir, env: { HOME: userDataDir, USERPROFILE: userDataDir } });
			const address = `ws://127.0.0.1:${server.port}`;
			const authority = agentHostAuthority(address);
			const configuration = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true, [RemoteSessionToolsEnabledSettingId]: true });
			resources.add(configuration.onDidChangeConfigurationEmitter);
			const instantiation = resources.add(new TestInstantiationService());
			const transport = resources.add(new RecordingWebSocketClientTransport(address, undefined, undefined, instantiation));
			const connection = resources.add(new AgentHostProtocolClient(
				address, transport, undefined, new NullLogService(),
				upcastPartial<IAgentHostResourceService>({ connectionClosed: () => { } }),
				configuration, NullTelemetryService,
				upcastPartial<IWorkspaceTrustEnablementService>({ isWorkspaceTrustEnabled: () => false }),
				upcastPartial<IWorkspaceTrustManagementService>({ onDidChangeTrust: Event.None, onDidChangeTrustedFolders: Event.None, getTrustedUris: () => [] }),
				upcastPartial<IWorkspaceTrustRequestService>({}),
				upcastPartial<IAssignmentService>({ onDidRefetchAssignments: Event.None, getCurrentExperiments: async () => undefined }),
			));
			await connection.connect();
			const backendSession = await connection.createSession({ provider: 'mock', session: URI.parse('ahp-session:/6ab20ae6-d147-4aad-b62c-cd3a6cd15990') });
			const session = resources.add(connection.getSubscription<SessionState>(StateComponents.Session, backendSession, 'test'));
			const sessionState = await readRemoteSessionState(session.object, CancellationToken.None);
			assert.ok(sessionState.defaultChat, 'The host must advertise the default chat.');
			const chatResource = URI.parse(sessionState.defaultChat);
			const chat = resources.add(connection.getSubscription<ChatState>(StateComponents.Chat, chatResource, 'test'));
			await readRemoteSessionState(chat.object, CancellationToken.None);
			for (const [turnId, prompt] of [['earlier', 'hello'], ['latest', 'use-tool']]) {
				const completed = Event.toPromise(Event.filter(connection.onDidAction, envelope => envelope.action.type === ActionType.ChatTurnComplete && envelope.action.turnId === turnId), resources);
				connection.dispatch(chatResource.toString(), chatTurnStarted(turnId, prompt));
				await completed;
			}
			const catalog = await connection.listSessions();
			assert.ok(catalog.some(entry => isEqual(entry.session, backendSession)), 'The session must be discovered over the connection.');

			const local = upcastPartial<IAgentHostService>({
				onAgentHostStart: Event.None, onAgentHostExit: Event.None,
				rootState: upcastPartial<IAgentHostService['rootState']>({ value: undefined }),
				resourceUris: identityAgentHostResourceUriMapper,
			});
			const remote = new class extends mock<IRemoteAgentHostService>() {
				override readonly onDidChangeConnections = Event.None;
				override readonly connections = [{ address, name: 'Disposable host', clientId: connection.clientId, status: RemoteAgentHostConnectionStatus.connected }];
				override getConnection(target: string) { return target === address ? connection : undefined; }
				override getConnectionByAuthority(target: string) { return target === authority ? connection : undefined; }
			}();
			const connections = resources.add(new AgentHostConnectionsService(local, remote, new TestPathService(), upcastPartial<ILabelService>({ registerFormatter: () => Disposable.None })));
			for (const entry of catalog) {
				connections.registerSessionResource(entry.session, authority, entry.provider);
			}
			const resource = connections.findSessionResource(backendSession, authority);
			assert.ok(resource);
			const provider = upcastPartial<IAgentHostSessionsProvider>({
				id: `agenthost-${authority}`, label: 'Disposable host', remoteAddress: address,
				connectionStatus: constObservable(RemoteAgentHostConnectionStatus.connected),
				sessionListVersion: constObservable(1),
			});
			instantiation.stub(IAgentHostConnectionsService, connections);
			instantiation.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({ getSessions: () => [] }));
			instantiation.stub(ISessionsProvidersService, upcastPartial<ISessionsProvidersService>({ getProviders: () => [provider] }));
			instantiation.stub(IConfigurationService, configuration);
			instantiation.stub(ILogService, new NullLogService());
			instantiation.stub(IProductService, upcastPartial<IProductService>({ urlProtocol: 'code-oss' }));
			const tool = instantiation.createInstance(GetRemoteSessionTool);
			session.dispose();
			chat.dispose();
			const beforeInspection = transport.sent.length;
			const result = await tool.invoke({
				callId: 'inspect', toolId: tool.getToolData().id,
				parameters: { session: buildExternalOpenSessionLinkUri('vscode-insiders', backendSession) },
				context: undefined,
			}, async () => 0, { report: () => { } }, CancellationToken.None);
			assert.deepStrictEqual({
				content: result.content,
				error: result.toolResultError,
				nonReadMessages: transport.sent.slice(beforeInspection).filter(message => hasKey(message, { method: true }) && !['subscribe', 'unsubscribe', 'channel/credit', 'ping'].includes(message.method)),
				subscriptions: connection.getActiveSubscriptions(),
			}, {
				content: [{
					kind: 'text',
					value: JSON.stringify({
						session: resource.toString(), chat: resource.toString(),
						openLink: buildOpenSessionLinkUri(backendSession, undefined, undefined, authority),
						host: { id: provider.id, label: provider.label },
						status: 'completed', title: '', queuedMessages: 0, hasSteeringMessage: false,
						latestTurn: { id: 'latest', status: 'completed', response: 'Tool done.', error: null, truncated: false },
					}),
				}],
				error: undefined, nonReadMessages: [], subscriptions: [],
			});
		} finally {
			resources.dispose();
			await stopServer(server);
			await rm(userDataDir, { recursive: true, force: true });
		}
	});
});
