/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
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
import { ILoggerService, NullLoggerService, NullLogService } from '../../../../../platform/log/common/log.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { IOutputService } from '../../../../services/output/common/output.js';
import { IAgentHostActiveClientService } from '../../../chat/browser/agentSessions/agentHost/agentHostActiveClientService.js';
import { IAgentHostSessionsProvider } from '../../common/agentHostSessionsProvider.js';
import { AgentHostCustomizationService } from '../../browser/agentHostCustomizationService.js';
import { IChat, ISession } from '../../../../services/sessions/common/session.js';
import { ISessionChange, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISessionsProvidersService } from '../../browser/sessionsProvidersService.js';
import { focusedSessionHostServiceOf, TestShown } from './sessionHostTestUtils.js';
import { ISessionsProvider } from '../../common/sessionsProvider.js';
import { assertCodexSkillItems, createCodexSkillCustomizations } from '../../../chat/test/browser/agentSessions/agentHostSkillDiscoveryTestUtils.js';

suite('AgentHostCustomizationService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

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
				override readonly onDidChangeSession = Event.None;
				override readonly onDidDiscardNewSession = Event.None;
				override readonly onDidReplaceNewDraftSession = Event.None;
				override readonly automationSession = constObservable<ISession | undefined>(undefined);
				override getSession(): ISession { return session; }
			}(),
			focusedSessionHostServiceOf(observableValue<TestShown | undefined>('activeSession', { session, chat: undefined })),
			new class extends mock<ISessionsProvidersService>() {
				constructor(private readonly _provider: ISessionsProvider) { super(); }
				override getProvider<T extends ISessionsProvider>(): T { return this._provider as T; }
			}(provider),
			instantiationService,
			new NullLogService(),
			new class extends mock<IAgentHostActiveClientService>() { }(),
			new TestNotificationService(),
		));

		await assertCodexSkillItems(service, sessionResource, store);
	});

	function createSut(provider: IAgentHostSessionsProvider, activeClientService?: IAgentHostActiveClientService, automationDraft = false) {
		const sessionResource = URI.parse('agent-host-copilot:///session-1');
		const session = new class extends mock<ISession>() {
			override readonly resource = sessionResource;
			override readonly providerId = provider.id;
			override readonly sessionId = `${provider.id}:session-1`;
			override readonly mode = constObservable(undefined);
		};
		const onDidChangeSession = store.add(new Emitter<readonly ISessionChange[]>());
		const onDidDiscardNewSession = store.add(new Emitter<ISession>());
		const onDidReplaceNewDraftSession = store.add(new Emitter<{ from: ISession; to: ISession }>());
		const sessionsManagementService = new class extends mock<ISessionsManagementService>() {
			override readonly onDidChangeSessions = Event.None;
			override readonly onDidChangeSession = onDidChangeSession.event;
			override readonly onDidDiscardNewSession = onDidDiscardNewSession.event;
			override readonly onDidReplaceNewDraftSession = onDidReplaceNewDraftSession.event;
			override readonly automationSession = constObservable<ISession | undefined>(automationDraft ? session : undefined);
			override getSession(resource: URI): ISession | undefined {
				return !automationDraft && resource.toString() === sessionResource.toString() ? session : undefined;
			}
		};
		const focusedSessionHostService = focusedSessionHostServiceOf(constObservable(undefined));
		const sessionsProvidersService = new class extends mock<ISessionsProvidersService>() {
			constructor(private readonly _provider: ISessionsProvider) {
				super();
			}
			override getProvider<T extends ISessionsProvider>(): T | undefined {
				return this._provider as T;
			}
		}(provider);
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ILoggerService, store.add(new NullLoggerService()));
		instantiationService.stub(IOutputService, {
			getChannel: () => undefined,
			getChannelDescriptor: () => undefined,
			showChannel: async () => { },
		});
		const service = store.add(new AgentHostCustomizationService(
			sessionsManagementService,
			focusedSessionHostService,
			sessionsProvidersService,
			instantiationService,
			new NullLogService(),
			activeClientService ?? new class extends mock<IAgentHostActiveClientService>() {
				override isBundledMcpServer(): boolean { return false; }
			}(),
			new TestNotificationService(),
		));
		return { service, sessionResource, session, onDidChangeSession, onDidDiscardNewSession, onDidReplaceNewDraftSession };
	}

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
				override readonly onDidChangeSession = Event.None;
				override readonly onDidDiscardNewSession = Event.None;
				override readonly onDidReplaceNewDraftSession = Event.None;
				override readonly automationSession = constObservable<ISession | undefined>(undefined);
				override getSession(resource: URI): ISession | undefined {
					return isEqual(resource, sessionResource) ? session : undefined;
				}
				override getSessionForChatResource(): { session: ISession; chat: IChat } {
					return { session, chat: mainChat };
				}
			}(),
			focusedSessionHostServiceOf(constObservable<TestShown | undefined>({ session, chat: activeChat })),
			new class extends mock<ISessionsProvidersService>() {
				override getProvider<T extends ISessionsProvider>(): T {
					return provider as unknown as T;
				}
			}(),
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
				override readonly onDidChangeSession = Event.None;
				override readonly onDidDiscardNewSession = Event.None;
				override readonly onDidReplaceNewDraftSession = Event.None;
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
			new class extends mock<ISessionsProvidersService>() {
				override getProvider<T extends ISessionsProvider>(): T {
					return provider as unknown as T;
				}
			}(),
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

	for (const end of ['service disposal', 'removal outside the listing scope', 'draft discard', 'draft replacement'] as const) {
		test(`releases Agent Host MCP diagnostics on ${end}`, async () => {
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
			const provider = new class extends mock<IAgentHostSessionsProvider>() {
				override readonly id = 'agenthost-test';
				override readonly onDidChangeCustomAgents = Event.None;
				override readonly onDidChangeCustomizations = Event.None;
				override getBackendSessionResource(): URI { return URI.parse('other-agent://tenant/conversations/opaque-session'); }
				override getCustomizations(): Customization[] { return [server]; }
				override getWorkingDirectory(): string | undefined { return undefined; }
				override getWorkingDirectories(): readonly string[] { return []; }
				override mapAgentHostResource(resource: URI): URI { return resource; }
				override getRootConfig() { return undefined; }
				override getAgentConnection() { return connection; }
			};
			const { service, sessionResource, session, onDidChangeSession, onDidDiscardNewSession, onDidReplaceNewDraftSession } = createSut(provider);

			await service.showMcpServerLog(sessionResource, service.getMcpServers(sessionResource)[0].id);
			switch (end) {
				case 'service disposal':
					service.dispose();
					break;
				case 'removal outside the listing scope':
					onDidChangeSession.fire([{ kind: 'removed', session }]);
					break;
				case 'draft discard':
					onDidDiscardNewSession.fire(session);
					break;
				case 'draft replacement': {
					const replacement = new class extends mock<ISession>() {
						override readonly resource = URI.parse('agent-host-copilot:///replacement');
					}();
					onDidReplaceNewDraftSession.fire({ from: session, to: replacement });
					break;
				}
			}

			assert.deepStrictEqual(operations, [
				'subscribe:other-logs://tenant/server/info',
				'unsubscribe:other-logs://tenant/server/info',
			]);
		});
	}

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
