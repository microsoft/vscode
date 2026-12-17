/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { createAgentHostResourceUriMapper } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { MCP_SERVER_LOGS_META_KEY } from '../../../../../platform/agentHost/common/otlp/mcpServerLogsChannel.js';
import type { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { CustomizationType, McpServerStatus, type AgentCustomization, type Customization, type McpServerCustomization, type PluginCustomization } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { AbstractMessageLogger, ILoggerResource, ILoggerService, LogLevel, NullLoggerService, NullLogService } from '../../../../../platform/log/common/log.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { IOutputService } from '../../../../services/output/common/output.js';
import { IAgentHostActiveClientService } from '../../../chat/browser/agentSessions/agentHost/agentHostActiveClientService.js';
import { IAgentHostSessionsProvider, LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import { AgentHostCustomizationService } from '../../browser/agentHostCustomizationService.js';
import { IChat, ISession } from '../../../../services/sessions/common/session.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISessionsProvidersService } from '../../browser/sessionsProvidersService.js';
import { focusedSessionHostServiceOf, TestShown } from './sessionHostTestUtils.js';
import { ISessionsProvider } from '../../common/sessionsProvider.js';
import { assertCodexSkillItems, createCodexSkillCustomizations } from '../../../chat/test/browser/agentSessions/agentHostSkillDiscoveryTestUtils.js';

suite('AgentHostCustomizationService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function providersService(provider: ISessionsProvider): ISessionsProvidersService {
		return new class extends mock<ISessionsProvidersService>() {
			override readonly onDidChangeProviders = Event.None;
			override getProviders() { return [provider]; }
			override getProvider<T extends ISessionsProvider>(): T { return provider as T; }
		};
	}

	test('agents window exposes Codex workspace skills and validation failures from session discovery', async () => {
		const sessionResource = URI.parse('agent-host-codex:///session-1');
		const session = new class extends mock<ISession>() {
			override readonly resource = sessionResource;
			override readonly providerId = 'agenthost-test';
			override readonly sessionId = 'agenthost-test:session-1';
		}();
		const provider = new class extends mock<IAgentHostSessionsProvider>() {
			override readonly id = 'agenthost-test';
			override readonly onDidChangeCustomAgents = Event.None;
			override readonly onDidChangeCustomizations = Event.None;
			override readonly onDidDeleteNewSession = Event.None;
			override getBackendSessionResource(): URI { return URI.parse('other-agent://tenant/conversations/opaque-session'); }
			override getCustomizations(): Customization[] { return createCodexSkillCustomizations(); }
			override getWorkingDirectory(): string { return 'file:///workspace'; }
			override getWorkingDirectories(): readonly string[] { return ['file:///workspace']; }
			override getRootConfig() { return undefined; }
		}();
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ILoggerService, store.add(new NullLoggerService()));
		instantiationService.stub(IOutputService, {
			getChannel: () => undefined,
			getChannelDescriptor: () => undefined,
			showChannel: async () => { },
		});
		const service = store.add(new AgentHostCustomizationService(
			new class extends mock<ISessionsManagementService>() {
				override readonly onDidChangeSessions = Event.None;
				override readonly automationSession = constObservable<ISession | undefined>(undefined);
				override getSession(): ISession { return session; }
			}(),
			focusedSessionHostServiceOf(observableValue<TestShown | undefined>('activeSession', { session, chat: undefined })),
			providersService(provider),
			instantiationService,
			new NullLogService(),
			new class extends mock<IAgentHostActiveClientService>() { }(),
			new TestNotificationService(),
		));

		await assertCodexSkillItems(service, sessionResource, store);
	});

	function createSut(provider: IAgentHostSessionsProvider, activeClientService?: IAgentHostActiveClientService, automationDraft = false, loggerService = store.add(new NullLoggerService())) {
		const sessionResource = URI.parse('agent-host-copilot:///session-1');
		const session = new class extends mock<ISession>() {
			override readonly resource = sessionResource;
			override readonly providerId = provider.id;
			override readonly sessionId = `${provider.id}:session-1`;
			override readonly mode = constObservable(undefined);
		};
		const otherSessionResource = URI.parse('agent-host-copilot:///session-2');
		const otherSession = new class extends mock<ISession>() {
			override readonly resource = otherSessionResource;
			override readonly providerId = provider.id;
			override readonly sessionId = `${provider.id}:session-2`;
			override readonly mode = constObservable(undefined);
		};
		const onDidChangeSessions = store.add(new Emitter<ISessionsChangeEvent>());
		const sessionsManagementService = new class extends mock<ISessionsManagementService>() {
			override readonly onDidChangeSessions = onDidChangeSessions.event;
			override readonly automationSession = constObservable<ISession | undefined>(automationDraft ? session : undefined);
			override getSession(resource: URI): ISession | undefined {
				if (isEqual(resource, otherSessionResource)) {
					return otherSession;
				}
				return !automationDraft && resource.toString() === sessionResource.toString() ? session : undefined;
			}
			override getSessionForChatResource(resource: URI) {
				return isEqual(resource, sessionResource.with({ fragment: 'side' })) ? { session, chat: new class extends mock<IChat>() { override readonly resource = resource; } } : undefined;
			}
		};
		const focusedSessionHostService = focusedSessionHostServiceOf(constObservable(undefined));
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ILoggerService, loggerService);
		const shown: string[] = [];
		instantiationService.stub(IOutputService, {
			getChannel: () => undefined,
			getChannelDescriptor: () => undefined,
			showChannel: async id => { shown.push(id); },
		});
		const service = store.add(new AgentHostCustomizationService(
			sessionsManagementService,
			focusedSessionHostService,
			providersService(provider),
			instantiationService,
			new NullLogService(),
			activeClientService ?? new class extends mock<IAgentHostActiveClientService>() {
				override isBundledMcpServer(): boolean { return false; }
			}(),
			new TestNotificationService(),
		));
		return { service, sessionResource, session, otherSession, shown, onDidChangeSessions };
	}

	test('customization readiness waits for the Agents provider snapshot and honors cancellation and failure', async () => {
		const snapshot = observableValue<boolean | undefined>('snapshot', undefined);
		const provider = new class extends mock<IAgentHostSessionsProvider>() {
			override readonly id = 'agenthost-test';
			override readonly onDidChangeCustomAgents = Event.None;
			override readonly onDidChangeCustomizations = Event.None;
			override readonly onDidDeleteNewSession = Event.None;
			override observeCustomizationSnapshot() { return snapshot; }
		}();
		const { service, sessionResource } = createSut(provider);
		const abandoned = store.add(new CancellationTokenSource());
		const abandonedWait = service.whenCustomizationsReady(sessionResource, abandoned.token);
		let loaded: boolean | undefined;
		const activeWait = service.whenCustomizationsReady(sessionResource).then(ready => { loaded = ready; });
		abandoned.cancel();
		const canceled = await abandonedWait;
		const beforeSnapshot = loaded;
		snapshot.set(true, undefined);
		await activeWait;
		snapshot.set(undefined, undefined);
		const failedWait = service.whenCustomizationsReady(sessionResource);
		snapshot.set(false, undefined);
		assert.deepStrictEqual({ canceled, beforeSnapshot, loaded, failed: await failedWait }, {
			canceled: false, beforeSnapshot: undefined, loaded: true, failed: false,
		});
	});

	test('resolves custom agents from a hidden Automation draft', () => {
		const agent: AgentCustomization = {
			type: CustomizationType.Agent,
			id: 'file:///workspace/.github/agents/reviewer.agent.md',
			uri: 'file:///workspace/.github/agents/reviewer.agent.md',
			name: 'Reviewer',
		};
		const provider = new class extends mock<IAgentHostSessionsProvider>() {
			override readonly id = 'agenthost-test';
			override readonly onDidChangeCustomAgents = Event.None;
			override readonly onDidChangeCustomizations = Event.None;
			override readonly onDidDeleteNewSession = Event.None;
			override getCustomAgents(): readonly AgentCustomization[] {
				return [agent];
			}
		}();
		const { service, sessionResource } = createSut(provider, undefined, true);

		assert.deepStrictEqual(service.getCustomAgents(sessionResource), [agent]);
	});

	test('resolves the selected Agents chat through the provider advertised backend URI', () => {
		const sessionResource = URI.parse('agent-host-copilot:///session-1');
		const mainChat = new class extends mock<IChat>() {
			override readonly resource = sessionResource;
		}();
		const activeChat = new class extends mock<IChat>() {
			override readonly resource = sessionResource.with({ fragment: 'peer' });
		}();
		const session = new class extends mock<ISession>() {
			override readonly resource = sessionResource;
			override readonly providerId = 'agenthost-test';
			override readonly sessionId = 'agenthost-test:session-1';
			override readonly mainChat = constObservable<IChat>(mainChat);
		}();
		const backendChat = URI.parse('vendor-chat://opaque.example/threads/peer');
		const provider = new class extends mock<IAgentHostSessionsProvider>() {
			override readonly id = session.providerId;
			override readonly onDidChangeCustomAgents = Event.None;
			override readonly onDidChangeCustomizations = Event.None;
			override readonly onDidDeleteNewSession = Event.None;
			override getBackendChatResource(chatResource: URI): URI | undefined {
				return isEqual(chatResource, activeChat.resource) ? backendChat : undefined;
			}
		}();
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ILoggerService, store.add(new NullLoggerService()));
		instantiationService.stub(IOutputService, {
			getChannel: () => undefined,
			getChannelDescriptor: () => undefined,
			showChannel: async () => { },
		});
		const service = store.add(new AgentHostCustomizationService(
			new class extends mock<ISessionsManagementService>() {
				override readonly onDidChangeSessions = Event.None;
				override readonly automationSession = constObservable<ISession | undefined>(undefined);
				override getSession(resource: URI): ISession | undefined {
					return isEqual(resource, sessionResource) ? session : undefined;
				}
				override getSessionForChatResource(): { session: ISession; chat: IChat } {
					return { session, chat: mainChat };
				}
			}(),
			focusedSessionHostServiceOf(constObservable<TestShown | undefined>({ session, chat: activeChat })),
			providersService(provider),
			instantiationService,
			new NullLogService(),
			new class extends mock<IAgentHostActiveClientService>() { }(),
			new TestNotificationService(),
		));

		assert.strictEqual(service.getBackendChatResource(sessionResource)?.toString(), backendChat.toString());
	});

	test('synthesizes the agent of the mode of the chat the caller names, not of the focused host or the session, when the provider discovers none', () => {
		const sessionResource = URI.parse('agent-host-copilot:///session-1');
		const chatOf = (resource: URI, mode: string) => new class extends mock<IChat>() {
			override readonly resource = resource;
			override readonly mode = constObservable({ id: `file:///agents/${mode}.agent.md`, kind: 'agent' });
		}();
		const chatA = chatOf(sessionResource, 'a');
		const chatB = chatOf(sessionResource.with({ fragment: 'b' }), 'b');
		const chatC = chatOf(sessionResource.with({ fragment: 'c' }), 'c');
		// The provider's session, whose own mode is its main chat's. The focused window shows chat C; another window shows B.
		const session = new class extends mock<ISession>() {
			override readonly resource = sessionResource;
			override readonly providerId = 'agenthost-test';
			override readonly sessionId = 'agenthost-test:session-1';
			override readonly mainChat = constObservable<IChat>(chatA);
			override readonly chats = constObservable<readonly IChat[]>([chatA, chatB, chatC]);
			override readonly mode = chatA.mode;
		}();
		const provider = new class extends mock<IAgentHostSessionsProvider>() {
			override readonly id = session.providerId;
			override readonly onDidChangeCustomAgents = Event.None;
			override readonly onDidChangeCustomizations = Event.None;
			override readonly onDidDeleteNewSession = Event.None;
			override getCustomAgents(): readonly AgentCustomization[] {
				return [];
			}
		}();
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ILoggerService, store.add(new NullLoggerService()));
		instantiationService.stub(IOutputService, {
			getChannel: () => undefined,
			getChannelDescriptor: () => undefined,
			showChannel: async () => { },
		});
		const service = store.add(new AgentHostCustomizationService(
			new class extends mock<ISessionsManagementService>() {
				override readonly onDidChangeSessions = Event.None;
				override readonly automationSession = constObservable<ISession | undefined>(undefined);
				override getSession(resource: URI): ISession | undefined {
					return isEqual(resource, sessionResource) ? session : undefined;
				}
				override getSessionForChatResource(resource: URI): { session: ISession; chat: IChat } | undefined {
					const chat = [chatA, chatB, chatC].find(candidate => isEqual(candidate.resource, resource));
					return chat && { session, chat };
				}
			}(),
			focusedSessionHostServiceOf(constObservable<TestShown | undefined>({ session, chat: chatC })),
			providersService(provider),
			instantiationService,
			new NullLogService(),
			new class extends mock<IAgentHostActiveClientService>() { }(),
			new TestNotificationService(),
		));

		assert.deepStrictEqual([chatB, chatC, chatA].map(chat => service.getCustomAgents(chat.resource).map(agent => agent.uri)), [
			['file:///agents/b.agent.md'],
			['file:///agents/c.agent.md'],
			['file:///agents/a.agent.md'],
		]);
	});

	test('reports client-bundled MCP servers from the active client', () => {
		const server: McpServerCustomization = {
			type: CustomizationType.McpServer,
			id: 'context7',
			uri: 'file:///plugin/.mcp.json',
			name: 'context7',
			state: { kind: McpServerStatus.Stopped },
		};
		const plugin: PluginCustomization = {
			type: CustomizationType.Plugin,
			id: 'plugin',
			uri: URI.parse('vscode-synced-customization:///plugin').toString(),
			name: 'Plugin',
			clientId: 'vscode',
			children: [server],
		};
		const provider = new class extends mock<IAgentHostSessionsProvider>() {
			override readonly id = 'agenthost-test';
			override getClientId(): string { return 'vscode'; }
			override readonly onDidChangeCustomAgents = Event.None;
			override readonly onDidChangeCustomizations = Event.None;
			override readonly onDidDeleteNewSession = Event.None;
			override getBackendSessionResource(): URI { return URI.parse('other-agent://tenant/conversations/opaque-session'); }
			override getCustomizations(): Customization[] {
				return [plugin];
			}
			override getWorkingDirectory(): string | undefined {
				return undefined;
			}
			override getWorkingDirectories(): readonly string[] {
				return [];
			}
			override mapAgentHostResource(resource: URI): URI {
				return resource;
			}
			override getRootConfig() {
				return undefined;
			}
			override getMcpServers() {
				return [];
			}
			override authenticate() {
				return Promise.resolve({ authenticated: false });
			}
			override setCustomizationEnablement(): void {
				// no-op
			}
		};
		const activeClientService = new class extends mock<IAgentHostActiveClientService>() {
			override isBundledMcpServer(pluginUri: string, serverName: string): boolean {
				return pluginUri === plugin.uri && serverName === server.name;
			}
		};
		const { service, sessionResource } = createSut(provider, activeClientService);

		const [mcpServer] = service.getMcpServers(sessionResource);

		assert.deepStrictEqual({ isClientBundled: mcpServer.isClientBundled }, { isClientBundled: true });
	});

	for (const end of ['service disposal', 'session removal', 'draft deletion'] as const) {
		test(`releases revealed MCP server diagnostics on ${end}, and keeps them released`, async () => {
			const operations: string[] = [];
			const connection = new class extends mock<IAgentConnection>() {
				override readonly onDidReceiveOtlpLogs = Event.None;
				override async subscribeStateless(resource: URI): Promise<void> {
					operations.push(`subscribe:${resource.toString()}`);
				}
				override unsubscribe(resource: URI): void {
					operations.push(`unsubscribe:${resource.toString()}`);
				}
			}();
			const server: McpServerCustomization = {
				type: CustomizationType.McpServer,
				id: 'server',
				uri: 'file:///workspace/.mcp.json',
				name: 'Server',
				state: { kind: McpServerStatus.Ready },
				_meta: { [MCP_SERVER_LOGS_META_KEY]: 'other-logs://tenant/server/{level}' },
			};
			const customizationsChanged = store.add(new Emitter<ISession | void>());
			const draftDeleted = store.add(new Emitter<ISession>());
			const provider = new class extends mock<IAgentHostSessionsProvider>() {
				override readonly id = 'agenthost-test';
				override readonly onDidChangeCustomAgents = Event.None;
				override readonly onDidChangeCustomizations = customizationsChanged.event;
				override readonly onDidDeleteNewSession = draftDeleted.event;
				override getBackendSessionResource(): URI { return URI.parse('other-agent://tenant/conversations/opaque-session'); }
				override getCustomizations(): Customization[] { return [server]; }
				override getWorkingDirectory(): string | undefined { return undefined; }
				override getWorkingDirectories(): readonly string[] { return []; }
				override mapAgentHostResource(resource: URI): URI { return resource; }
				override getRootConfig() { return undefined; }
				override getAgentConnection() { return connection; }
			};
			const loggers: string[] = [];
			const loggerService = store.add(new class extends NullLoggerService {
				override registerLogger(resource: ILoggerResource): void {
					loggers.push(`register:${resource.id}`);
					super.registerLogger(resource);
				}
				override deregisterLogger(idOrResource: URI | string): void {
					loggers.push(`deregister:${idOrResource.toString()}`);
					super.deregisterLogger(idOrResource);
				}
			});
			const { service, sessionResource, session, otherSession, onDidChangeSessions } = createSut(provider, undefined, false, loggerService);
			const [listed] = service.getMcpServers(sessionResource);
			await service.showMcpServerLog(sessionResource, listed.id);
			// Another session with the same server, which only service disposal releases too.
			const [otherListed] = service.getMcpServers(otherSession.resource);
			await service.showMcpServerLog(otherSession.resource, otherListed.id);
			switch (end) {
				case 'service disposal':
					service.dispose();
					break;
				case 'session removal':
					onDidChangeSessions.fire({ added: [], removed: [session], changed: [] });
					break;
				case 'draft deletion':
					draftDeleted.fire(session);
					break;
			}
			// A later change of the customizations of every session does not track the released session again.
			customizationsChanged.fire();

			const disposed = end === 'service disposal';
			assert.deepStrictEqual({ operations, loggers }, {
				// The sessions share the server's log channel subscription, which ends with the last of them.
				operations: [
					'subscribe:other-logs://tenant/server/info',
					...(disposed ? ['unsubscribe:other-logs://tenant/server/info'] : []),
				],
				loggers: [
					`register:${listed.logOutputChannelId}`,
					`register:${otherListed.logOutputChannelId}`,
					`deregister:${listed.logOutputChannelId}`,
					...(disposed ? [`deregister:${otherListed.logOutputChannelId}`] : []),
				],
			});
		});
	}

	test('side chat shows the owning session log including a denial before MCP servers were listed', async () => {
		const changed = store.add(new Emitter<ISession | void>());
		const messages: string[] = [];
		const loggerService = store.add(new class extends NullLoggerService {
			protected override doCreateLogger() {
				return new class extends AbstractMessageLogger {
					protected override log(_level: LogLevel, message: string) { messages.push(message); }
				};
			}
		});
		const server: McpServerCustomization = { type: CustomizationType.McpServer, id: 'opaque/server', uri: 'custom://source', name: 'context7', state: { kind: McpServerStatus.Ready } };
		let snapshot = server;
		const provider = new class extends mock<IAgentHostSessionsProvider>() {
			override readonly id = LOCAL_AGENT_HOST_PROVIDER_ID;
			override readonly onDidChangeCustomAgents = Event.None;
			override readonly onDidChangeCustomizations = changed.event;
			override readonly onDidDeleteNewSession = Event.None;
			override getBackendSessionResource() { return URI.parse('other-agent://tenant/session'); }
			override getCustomizations() { return [snapshot]; }
			override mapAgentHostResource(resource: URI) { return resource; }
			override getWorkingDirectory() { return undefined; }
			override getWorkingDirectories() { return []; }
			override getRootConfig() { return undefined; }
		};
		const { service, session, shown } = createSut(provider, undefined, false, loggerService);
		changed.fire(session);
		const message = 'sandbox network host rules deny host mcp.context7.com';
		snapshot = { ...server, state: { kind: McpServerStatus.Error, error: { errorType: 'mcp-server-failed', message } } };
		changed.fire(session);
		snapshot = server;
		changed.fire(session);
		const [listed] = service.getMcpServers(session.resource);
		await service.showMcpServerLog(session.resource.with({ fragment: 'side' }), listed.id);
		assert.deepStrictEqual({ messages, shown }, {
			messages: [`Server 'context7' failed: ${message}`, `Server 'context7' is running`],
			shown: [listed.logOutputChannelId],
		});
	});

	for (const authority of ['local', 'remote-test']) {
		test(`maps ${authority} roots and MCP sources without a feedback channel`, () => {
			const roots = [URI.file('/workspace'), URI.file('/second workspace')];
			const resourceUris = createAgentHostResourceUriMapper(authority);
			const server: McpServerCustomization = {
				type: CustomizationType.McpServer,
				id: 'server',
				uri: URI.joinPath(roots[0], '.mcp.json').toString(),
				name: 'Server',
				state: { kind: McpServerStatus.Stopped },
			};
			let feedbackChannelReads = 0;
			const provider = new class extends mock<IAgentHostSessionsProvider>() {
				override readonly id = authority === 'local' ? 'local-agent-host' : 'agenthost-remote-test';
				override readonly onDidChangeCustomAgents = Event.None;
				override readonly onDidChangeCustomizations = Event.None;
				override readonly onDidDeleteNewSession = Event.None;
				override getBackendSessionResource(): URI { return URI.parse('other-agent://tenant/conversations/opaque-session'); }
				override getCustomizations(): Customization[] { return [server]; }
				override getWorkingDirectory(): string { return roots[0].toString(); }
				override getWorkingDirectories(): readonly string[] { return roots.map(root => root.toString()); }
				override mapAgentHostResource(resource: URI): URI { return resourceUris.fromAgentHost(resource); }
				override getRootConfig() { return undefined; }
				override getFeedbackAnnotationsChannel() {
					feedbackChannelReads++;
					return undefined;
				}
			};
			const { service, sessionResource } = createSut(provider);

			assert.deepStrictEqual({
				primaryRoot: service.getWorkingDirectory(sessionResource),
				hostRoots: service.getWorkingDirectories(sessionResource),
				clientRoots: service.getClientWorkingDirectoryUris(sessionResource).map(root => root.toString()),
				mcpSource: service.getMcpServers(sessionResource)[0].sourceUri?.toString(),
				missingSessionRoots: service.getClientWorkingDirectoryUris(URI.parse('agent-host-copilot:///missing')),
				feedbackChannelReads,
			}, {
				primaryRoot: roots[0].toString(),
				hostRoots: roots.map(root => root.toString()),
				clientRoots: roots.map(root => resourceUris.fromAgentHost(root).toString()),
				mcpSource: resourceUris.fromAgentHost(URI.parse(server.uri)).toString(),
				missingSessionRoots: [],
				feedbackChannelReads: 0,
			});
		});
	}
});
