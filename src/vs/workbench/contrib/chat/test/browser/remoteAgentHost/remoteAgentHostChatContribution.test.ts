/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AgentSession, IAgentConnection, type AuthenticateParams, type IAgentSessionMetadata } from '../../../../../../platform/agentHost/common/agentService.js';
import { IAgentHostAdvertisedAuthenticationResolver } from '../../../../../../platform/agentHost/common/agentHostAdvertisedAuthentication.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IAgentHostMcpAuthenticationRequest } from '../../../../../../platform/agentHost/common/agentHostExtensionProtocol.js';
import { remoteAgentHostSessionTypeId } from '../../../../../../platform/agentHost/common/agentHostSessionType.js';
import { agentHostAuthority, createAgentHostResourceUriMapper, toAgentHostUri } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { cloudSandboxAddress, ICloudSandboxAgentHostService } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IRemoteAgentHostConnectionInfo, type IRemoteAgentHostEntry, IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { AuthenticateTargetKind } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { McpAuthRequiredReason } from '../../../../../../platform/agentHost/common/state/protocol/channels-session/state.js';
import type { InitializeResult } from '../../../../../../platform/agentHost/common/state/protocol/common/commands.js';
import { type AgentInfo, withSessionMultiRootMetadata } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { AuthRequiredReason, type INotification } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { getSingletonServiceDescriptors } from '../../../../../../platform/instantiation/common/extensions.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IProgressService, type IProgressStep } from '../../../../../../platform/progress/common/progress.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkspaceContextService, IWorkspaceFoldersChangeEvent, toWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { Workspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';
import { IAgentHostFileSystemService } from '../../../../../services/agentHost/common/agentHostFileSystemService.js';
import { IAuthenticationMcpAccessService } from '../../../../../services/authentication/browser/authenticationMcpAccessService.js';
import { IAuthenticationMcpService } from '../../../../../services/authentication/browser/authenticationMcpService.js';
import { IAuthenticationMcpUsageService } from '../../../../../services/authentication/browser/authenticationMcpUsageService.js';
import { IAuthenticationService } from '../../../../../services/authentication/common/authentication.js';
import { IDynamicAuthenticationProviderStorageService } from '../../../../../services/authentication/common/dynamicAuthenticationProviderStorage.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IEditorGroupsService } from '../../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IAgentHostTerminalService } from '../../../../terminal/browser/agentHostTerminalService.js';
import { IAgentHostActiveClientService, type IAgentCustomizationScope } from '../../../browser/agentSessions/agentHost/agentHostActiveClientService.js';
import { IAgentHostClientCustomizationsService } from '../../../browser/agentSessions/agentHost/agentHostClientCustomizationsService.js';
import { AgentCustomizationItemProvider } from '../../../browser/agentSessions/agentHost/agentCustomizationItemProvider.js';
import { AgentHostCustomizationMarketplaceInstallProvider } from '../../../browser/agentSessions/agentHost/agentHostCustomizationMarketplaceInstallProvider.js';
import { IAgentHostImportConversationStore } from '../../../browser/agentSessions/agentHost/agentHostImportConversationStore.js';
import { IAgentHostNewSessionFolderService } from '../../../browser/agentSessions/agentHost/agentHostNewSessionFolderService.js';
import { AgentHostSessionHandler, type IAgentHostSessionHandlerConfig } from '../../../browser/agentSessions/agentHost/agentHostSessionHandler.js';
import { IAgentHostSessionWorkingDirectoryResolver } from '../../../browser/agentSessions/agentHost/agentHostSessionWorkingDirectoryResolver.js';
import { IAgentHostUntitledProvisionalSessionService } from '../../../browser/agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { createCloudSandboxConnectionCustomization } from '../../../browser/remoteAgentHost/cloudSandboxConnectionCustomization.js';
import { IGitHubEnvironmentWorkspaceService } from '../../../browser/remoteAgentHost/gitHubEnvironmentWorkspaceConnector.js';
import { RemoteAgentHostAuthenticationService, IRemoteAgentHostAuthenticationService } from '../../../browser/remoteAgentHost/remoteAgentHostAuthentication.js';
import { RemoteAgentHostContribution } from '../../../browser/remoteAgentHost/remoteAgentHostChatContribution.js';
import { IRemoteAgentHostConnectionCustomization, IRemoteAgentHostConnectionCustomizationService } from '../../../browser/remoteAgentHost/remoteAgentHostConnectionCustomization.js';
import { RemoteAgentHostLogForwarder } from '../../../browser/remoteAgentHost/remoteAgentHostLogForwarder.js';
import { IChatService } from '../../../common/chatService/chatService.js';
import { IChatSessionsService, type IChatSessionItemController, type IChatSessionsExtensionPoint } from '../../../common/chatSessionsService.js';
import { ICustomizationHarnessService, type IHarnessDescriptor } from '../../../common/customizationHarnessService.js';
import { ILanguageModelsService } from '../../../common/languageModels.js';

suite('Remote Agent Host silent MCP authentication', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const request: IAgentHostMcpAuthenticationRequest = {
		target: { kind: AuthenticateTargetKind.McpServer, session: 'other-agent://tenant/conversations/opaque-session', customizationId: 'urn:example:mcp:docs' },
		serverName: 'Docs',
		auth: {
			reason: McpAuthRequiredReason.Required,
			resource: { resource: 'https://docs.example/mcp', authorization_servers: ['https://issuer.example'], scopes_supported: ['read'] },
			oauthClient: { clientId: 'docs-client' },
			requiredScopes: ['read'],
		},
	};

	const resolverDescriptor = new Map(getSingletonServiceDescriptors()).get(IAgentHostSessionWorkingDirectoryResolver)!;

	interface ITestWorkspace {
		folders?: readonly URI[];
		configuration?: URI;
		sessions?: readonly IAgentSessionMetadata[];
		enabled?: boolean;
		connected?: boolean;
	}

	function fixture(customization?: IRemoteAgentHostConnectionCustomization, allowed = true, isSessionsWindow = true, address = 'cloudsandbox:remote', configuredEntries: readonly IRemoteAgentHostEntry[] = [], initialAgents?: AgentInfo[], workspace?: ITestWorkspace) {
		const instantiation = store.add(new TestInstantiationService());
		const makeWorkspace = (folders: readonly URI[]) => new Workspace('test', folders.map(toWorkspaceFolder), workspace?.configuration);
		let currentWorkspace = makeWorkspace(workspace?.folders ?? []);
		const contributions = new Map<string, IChatSessionsExtensionPoint>();
		const controllers = new Map<string, IChatSessionItemController>();
		const sessionResources = new ResourceMap<URI>();
		const connectionsChanged = store.add(new Emitter<void>());
		const workspaceFoldersChanged = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		const workspaceConnectionChanged = store.add(new Emitter<string>());
		const notifications = store.add(new Emitter<INotification>());
		const opened: { steps: IProgressStep[]; settled: Promise<unknown> }[] = [];
		const sent: AuthenticateParams[] = [];
		const sessionOptions: boolean[] = [];
		const authenticationSent = new DeferredPromise<void>();
		const authenticationError = new DeferredPromise<void>();
		const errors: unknown[][] = [];
		let handler: ((request: IAgentHostMcpAuthenticationRequest) => Promise<boolean>) | undefined;
		let registered = true;
		let connectionStatus = RemoteAgentHostConnectionStatus.connected;
		let workspaceConnectionIsConnected = workspace?.connected ?? true;
		let rootAgents: AgentInfo[] | undefined = initialAgents;
		const initializeResult = observableValue<InitializeResult | undefined>('initializeResult', undefined);
		const harnesses = new Map<string, IHarnessDescriptor>();
		let pluginManagementDisposals = 0;
		let gate: ((params: AuthenticateParams) => Promise<void> | undefined) | undefined;
		const providersRegistered = store.add(new Emitter<{ id: string; label: string }>());
		const terminalReconnects: { readonly address: string; readonly newClientId: string }[] = [];
		let nextTerminalRecovery: Promise<{ recovered: number; total: number }> | undefined;
		let authorityRegistrations = 0;
		const createConnection = (clientId: string) => new class extends mock<IAgentConnection>() {
			override readonly clientId = clientId;
			override readonly initializeResult = initializeResult;
			override readonly rootState = {
				get value() { return rootAgents && { agents: rootAgents, activeSessions: 0 }; }, verifiedValue: undefined,
				onDidChange: Event.None, onWillApplyAction: Event.None, onDidApplyAction: Event.None,
			};
			override readonly onDidNotification = notifications.event;
			override readonly resourceUris = createAgentHostResourceUriMapper(agentHostAuthority(address));
			override async listSessions() { return [...workspace?.sessions ?? []]; }
			override registerMcpAuthenticationHandler(value: typeof handler) {
				handler = value;
				return toDisposable(() => { handler = undefined; });
			}
			override async authenticate(params: AuthenticateParams) {
				sent.push(params);
				void authenticationSent.complete();
				await gate?.(params);
				return { authenticated: true };
			}
		}();
		let connection = createConnection('client');
		instantiation.stub(IRemoteAgentHostService, new class extends mock<IRemoteAgentHostService>() {
			override readonly onDidChangeConnections = connectionsChanged.event;
			override readonly onDidChangeDisplayName = Event.None;
			override readonly configuredEntries = configuredEntries;
			override get connections() {
				return registered ? [new class extends mock<IRemoteAgentHostConnectionInfo>() {
					override readonly address = address;
					override readonly clientId = connection.clientId;
					override get status() { return connectionStatus; }
				}()] : [];
			}
			override getConnection() { return connection; }
		}());
		instantiation.stub(IAuthenticationService, new class extends mock<IAuthenticationService>() {
			override readonly onDidRegisterAuthenticationProvider = providersRegistered.event;
			override readonly onDidChangeSessions = Event.None;
			override isDynamicAuthenticationProvider() { return true; }
			override isAuthenticationProviderRegistered() { return true; }
			override async getOrActivateProviderIdForServer() { return 'docs-provider'; }
			override async getSessions(_providerId: string, _scopes: string[] | undefined, options?: { silent?: boolean }) {
				sessionOptions.push(options?.silent === true);
				return [{ id: 'docs-session', scopes: ['read'], accessToken: 'docs-token', account: { id: 'account', label: 'Docs Account' } }];
			}
		}());
		instantiation.stub(IDefaultAccountService, { onDidChangeDefaultAccount: Event.None });
		instantiation.stub(IGitHubEnvironmentWorkspaceService, {
			enabled: workspace?.enabled ?? !isSessionsWindow,
			onDidChangeConnectionState: workspaceConnectionChanged.event,
			isConnected: () => workspaceConnectionIsConnected,
		});
		instantiation.stub(IAuthenticationMcpAccessService, { isAccessAllowedForUrl: () => allowed });
		instantiation.stub(IAuthenticationMcpService, { getAccountPreference: () => undefined });
		instantiation.stub(IAuthenticationMcpUsageService, { addAccountUsage: () => { } });
		instantiation.stub(IDynamicAuthenticationProviderStorageService, { getClientRegistration: async () => ({ clientId: 'docs-client' }) });
		instantiation.stub(IRemoteAgentHostConnectionCustomizationService, { get: () => customization });
		const authenticationService = new RemoteAgentHostAuthenticationService();
		instantiation.stub(IRemoteAgentHostAuthenticationService, authenticationService);
		instantiation.stub(IAgentHostFileSystemService, {
			registerAuthority: (authority: string) => {
				assert.strictEqual(authority, agentHostAuthority(address));
				authorityRegistrations++;
				return toDisposable(() => authorityRegistrations--);
			}
		});
		instantiation.stubInstance(RemoteAgentHostLogForwarder, store.add(toDisposable(() => { })));
		instantiation.stubInstance(AgentHostSessionHandler, new class extends mock<AgentHostSessionHandler>() {
			override dispose() { }
		}());
		instantiation.stubInstance(AgentCustomizationItemProvider, new class extends mock<AgentCustomizationItemProvider>() {
			override setDraftCustomAgents() { }
			override setDraftCustomizations() { }
			override setClientPluginEnablement() { }
			override setListsCustomAgentHooks() { }
			override dispose() { }
		}());
		instantiation.stubInstance(AgentHostCustomizationMarketplaceInstallProvider, new class extends mock<AgentHostCustomizationMarketplaceInstallProvider>() {
			override dispose() { pluginManagementDisposals++; }
		}());
		instantiation.stub(IChatSessionsService, {
			registerChatSessionContribution: contribution => {
				contributions.set(contribution.type, contribution);
				return toDisposable(() => contributions.delete(contribution.type));
			},
			registerChatSessionContentProvider: () => Disposable.None,
			registerChatSessionItemController: (type, controller) => {
				controllers.set(type, controller);
				return toDisposable(() => controllers.delete(type));
			},
			notifySessionMaterialized: resource => controllers.get(resource.scheme)?.notifySessionMaterialized?.(resource),
		});
		instantiation.stub(ILanguageModelsService, {
			deltaLanguageModelChatProviderDescriptors: () => { },
			registerLanguageModelProvider: () => Disposable.None,
			onDidChangeLanguageModels: Event.None,
			getLanguageModelIds: () => [],
		});
		const resolver = instantiation.createInstance<IAgentHostSessionWorkingDirectoryResolver>(resolverDescriptor);
		instantiation.set(IAgentHostSessionWorkingDirectoryResolver, resolver);
		instantiation.stub(ICustomizationHarnessService, {
			registerExternalHarness: descriptor => {
				harnesses.set(descriptor.id, descriptor);
				return toDisposable(() => harnesses.delete(descriptor.id));
			},
		});
		instantiation.stub(IAgentHostTerminalService, {
			reconnectTerminals: async (newConnection, address) => {
				terminalReconnects.push({ address, newClientId: newConnection.clientId });
				const recovery = nextTerminalRecovery;
				nextTerminalRecovery = undefined;
				return recovery ?? { recovered: 0, total: 0 };
			},
		});
		instantiation.stub(IAgentHostClientCustomizationsService, { getPluginEnablement: () => undefined });
		instantiation.stub(IAgentHostActiveClientService, {
			getSyncProvider: () => ({ onDidChange: Event.None, isDisabled: () => false, setDisabled: () => { } }),
			acquireScope: () => new class extends mock<IAgentCustomizationScope>() {
				override readonly customAgents = constObservable([]);
				override readonly customizations = constObservable([]);
				override dispose() { }
			}(),
		});
		instantiation.stub(IWorkbenchEnvironmentService, { isSessionsWindow, untitledWorkspacesHome: URI.file('/untitled-workspaces') });
		instantiation.stub(IEditorGroupsService, {});
		instantiation.stub(IEditorService, {});
		instantiation.stub(IProgressService, new class extends mock<IProgressService>() {
			override withProgress<R>(options: Parameters<IProgressService['withProgress']>[0], task: (progress: { report(step: IProgressStep): void }) => Promise<R>): Promise<R> {
				const steps: IProgressStep[] = [];
				const settled = task({ report: step => steps.push(step) });
				opened.push({ steps, settled });
				return settled;
			}
		}());
		instantiation.stub(IConfigurationService, new TestConfigurationService());
		instantiation.stub(ILogService, store.add(new class extends NullLogService {
			override error(...args: unknown[]) {
				errors.push(args);
				void authenticationError.complete();
			}
		}()));
		instantiation.stub(IAgentHostAdvertisedAuthenticationResolver, { takePendingSessionRemovals: () => [] });
		instantiation.stub(ILabelService, { getHostLabel: () => 'Remote' });
		instantiation.stub(ITelemetryService, NullTelemetryService);
		instantiation.stub(IWorkspaceContextService, {
			onDidChangeWorkspaceFolders: workspaceFoldersChanged.event, onDidChangeWorkbenchState: Event.None,
			getWorkspace: () => currentWorkspace,
		});
		// Names session resources as the connections service does: by the host's authority and the session's provider.
		instantiation.stub(IAgentHostConnectionsService, {
			registerSessionResource: (session, authority, provider) => {
				const resource = session.with({ scheme: remoteAgentHostSessionTypeId(authority!, provider ?? AgentSession.provider(session)!) });
				sessionResources.set(session, resource);
				return resource;
			},
			findSessionResource: session => sessionResources.get(session),
		});
		instantiation.stub(IAgentHostUntitledProvisionalSessionService, {});
		instantiation.stub(IAgentHostNewSessionFolderService, {});
		instantiation.stub(IAgentHostImportConversationStore, {});
		instantiation.stub(IChatService, { onDidDisposeSession: Event.None });
		const createInstanceSpy = sinon.spy(instantiation, 'createInstance');
		store.add(toDisposable(() => createInstanceSpy.restore()));
		store.add(instantiation.createInstance(RemoteAgentHostContribution));
		return {
			contributions, controllers, resolver,
			getSessionHandlerConfig: () => createInstanceSpy.getCalls().find(call => call.args[0] === AgentHostSessionHandler)?.args[1] as IAgentHostSessionHandlerConfig | undefined,
			initializeResult, harnesses, pluginManagementDisposals: () => pluginManagementDisposals,
			authenticate: (value: IAgentHostMcpAuthenticationRequest) => { assert.ok(handler); return handler(value); }, sent, sessionOptions,
			notifications, opened, authenticationSent: authenticationSent.p, authenticationError: authenticationError.p, errors,
			removeConnection: () => { registered = false; connectionsChanged.fire(); },
			/** Lists the host again, connected through a new protocol client, as a reconnect or a re-added host does. */
			connect: (clientId: string) => { connection = createConnection(clientId); registered = true; connectionsChanged.fire(); },
			reconnect: (recovery?: Promise<{ recovered: number; total: number }>) => {
				nextTerminalRecovery = recovery;
				connectionStatus = RemoteAgentHostConnectionStatus.reconnecting;
				connectionsChanged.fire();
				connectionStatus = RemoteAgentHostConnectionStatus.connected;
				connectionsChanged.fire();
			},
			setWorkspaceConnectionState: (connected: boolean) => {
				workspaceConnectionIsConnected = connected;
				workspaceConnectionChanged.fire(address);
			},
			setWorkspaceFolders: (folders: readonly URI[]) => {
				currentWorkspace = makeWorkspace(folders);
				workspaceFoldersChanged.fire({ added: [], removed: [], changed: [] });
			},
			terminalReconnects,
			get authorityRegistrations() { return authorityRegistrations; },
			/** Publishes the host's agents and starts a connect round for them, as an authentication change does. */
			advertise: (agents: AgentInfo[]) => { rootAgents = agents; providersRegistered.fire({ id: 'docs-provider', label: 'Docs' }); },
			holdSends: (value: (params: AuthenticateParams) => Promise<void> | undefined) => { gate = value; },
			authenticationPending: () => {
				const reference = authenticationService.acquire(address);
				try {
					return reference.object.get();
				} finally {
					reference.dispose();
				}
			},
			shown: () => handler !== undefined,
		};
	}

	test('remote harness plugin providers follow negotiated capability without exposing unsupported SDK operations', () => {
		const context = fixture(undefined, true, true, 'ws://remote.example:8081', [], [
			{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] },
			{ provider: 'claude', displayName: 'Claude', description: '', models: [] },
		]);
		const summarize = () => [...context.harnesses.values()].sort((a, b) => a.label.localeCompare(b.label)).map(harness => ({
			agent: harness.agentLabel,
			install: !!harness.marketplaceInstallProvider,
			marketplaces: !!harness.marketplaceManagementProvider,
			source: !!harness.pluginInstallProvider,
			search: !!harness.marketplaceSearchProvider,
			mcp: !!harness.mcpConfigurationProvider,
			folder: harness.pluginActions?.map(action => action.id),
		}));
		const states = [summarize()];
		for (const capability of [true, 'true', false, true]) {
			context.initializeResult.set({ protocolVersion: '0.1.0', serverSeq: 0, snapshots: [], _meta: { 'vscode.pluginManagement': capability } }, undefined);
			states.push(summarize());
		}
		const expected = (enabled: boolean) => ['Claude', 'Copilot'].map(agent => ({
			agent, install: enabled && agent === 'Copilot', marketplaces: enabled && agent === 'Copilot', source: enabled && agent === 'Copilot',
			search: false, mcp: false, folder: ['remoteAgentHost.addPlugin'],
		}));
		context.removeConnection();
		assert.deepStrictEqual({ states, remaining: context.harnesses.size, disposals: context.pluginManagementDisposals() }, {
			states: [expected(false), expected(true), expected(false), expected(false), expected(true)],
			remaining: 0, disposals: 2,
		});
	});

	test('remote catalog and MCP provider registration is independent of native plugin capability', () => {
		const context = fixture(undefined, true, true, 'ws://remote.example:8081', [], [
			{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] },
		]);
		const states: unknown[] = [];
		for (const capability of [true, 'true', false]) {
			context.initializeResult.set({ protocolVersion: '1.0.0', serverSeq: 0, snapshots: [], _meta: { 'vscode.customizationCatalogManagement': capability } }, undefined);
			const harness = [...context.harnesses.values()][0];
			states.push({
				install: !!harness.marketplaceInstallProvider, search: !!harness.marketplaceSearchProvider,
				mcp: harness.mcpConfigurationProvider?.label, nativePlugins: !!harness.pluginInstallProvider,
			});
		}
		assert.deepStrictEqual(states, [
			{ install: true, search: true, mcp: 'Copilot [ws://remote.example:8081]', nativePlugins: false },
			{ install: false, search: false, mcp: undefined, nativePlugins: false },
			{ install: false, search: false, mcp: undefined, nativePlugins: false },
		]);
	});

	for (const address of ['cloudsandbox:remote', 'ws://remote.example:8081']) {
		test(`editor forwards indeterminate progress and disposes it on disconnect: ${address}`, async () => {
			const context = fixture(undefined, true, false, address);
			context.notifications.fire({ type: 'root/progress', channel: 'custom-host:/root', progressToken: 'policy', progress: 0, message: 'Loading settings' });
			assert.deepStrictEqual(context.opened.map(record => record.steps), [[]]);
			context.removeConnection();
			await context.opened[0].settled;
			context.notifications.fire({ type: 'root/progress', channel: 'custom-host:/root', progressToken: 'late', progress: 0 });
			assert.strictEqual(context.opened.length, 1);
		});
	}

	test('reconnects terminals to the latest client when a host is first seen, changes clients, or returns', async () => {
		const context = fixture(undefined, true, false);
		context.connect('client-2');
		context.removeConnection();
		context.connect('client-3');
		await timeout(0);
		assert.deepStrictEqual(context.terminalReconnects, [
			{ address: 'cloudsandbox:remote', newClientId: 'client' },
			{ address: 'cloudsandbox:remote', newClientId: 'client-3' },
		]);
	});

	test('retries failed terminal recovery after the same client reconnects', async () => {
		const context = fixture(undefined, true, false);
		await timeout(0);
		context.reconnect(Promise.resolve({ recovered: 0, total: 1 }));
		await timeout(0);
		const attempts = [context.terminalReconnects.length];
		context.setWorkspaceFolders([URI.file('/workspace')]);
		await timeout(0);
		attempts.push(context.terminalReconnects.length);
		context.reconnect(Promise.resolve({ recovered: 1, total: 1 }));
		await timeout(0);
		assert.deepStrictEqual([...attempts, context.terminalReconnects.length], [2, 2, 3]);
	});

	test('retries a terminal recovery when the same client reconnects during an in-flight recovery', async () => {
		const context = fixture(undefined, true, false);
		await timeout(0);
		const firstRecovery = new DeferredPromise<{ recovered: number; total: number }>();
		context.reconnect(firstRecovery.p);
		context.reconnect();
		const during = context.terminalReconnects.length;
		await firstRecovery.complete({ recovered: 0, total: 1 });
		await timeout(0);

		assert.deepStrictEqual([during, context.terminalReconnects.length], [2, 3]);
	});

	test('an editor window shows the hosts its extensions register, as those its workspace lists', () => {
		const address = 'remote.example:8081';
		const registered: IRemoteAgentHostEntry = { name: 'Jobs', connection: { type: RemoteAgentHostEntryType.Extension, address, extensionId: 'publisher.jobs', extensionDisplayName: 'Jobs' } };
		assert.deepStrictEqual({
			registeredByAnExtension: fixture(undefined, true, false, address, [registered]).shown(),
			neitherRegisteredNorListed: fixture(undefined, true, false, address).shown(),
		}, {
			registeredByAnExtension: true,
			neitherRegisteredNorListed: false,
		});
	});

	suite('GitHub Environment workspace', () => {
		const address = cloudSandboxAddress('env');
		const authority = agentHostAuthority(address);
		const sessionType = remoteAgentHostSessionTypeId(authority, 'copilotcli');
		const resource = URI.from({ scheme: sessionType, path: '/new' });
		const onHost = (path: string) => toAgentHostUri(URI.file(`/C:/Users/me/${path}`), authority);
		const first = onHost('repo');
		const second = onHost('another-repo');
		const local = URI.file('/Users/me/local');
		const other = toAgentHostUri(URI.file('/C:/Users/me/other'), agentHostAuthority(cloudSandboxAddress('other')));
		const session = (id: string, path: string): IAgentSessionMetadata => ({
			session: AgentSession.uri('copilotcli', id), provider: 'copilotcli', startTime: 0, modifiedTime: 0, summary: id, workingDirectories: [onHost(path)],
		});

		function environment(options: ITestWorkspace & { agents?: boolean; managed?: boolean; singleRoot?: boolean } = {}) {
			const entry: IRemoteAgentHostEntry = {
				name: 'DEVBOX',
				connection: { type: RemoteAgentHostEntryType.CloudSandbox, environmentKind: options.managed ? undefined : 'user-local', environmentId: 'env', address },
			};
			const agent: AgentInfo = {
				provider: 'copilotcli', displayName: 'Copilot', description: '', models: [],
				capabilities: options.singleRoot ? undefined : { multipleWorkingDirectories: {} },
			};
			return fixture(undefined, true, !!options.agents, address, [entry], [agent], {
				folders: [first], sessions: [session('inside', 'repo/src'), session('outside', 'other')], ...options,
			});
		}

		async function observe(context: ReturnType<typeof environment>) {
			const controller = context.controllers.get(sessionType);
			await controller?.refresh(CancellationToken.None);
			return {
				listed: controller?.items.map(item => item.label),
				hiddenFromPicker: context.contributions.get(sessionType)?.hideFromSessionTypePicker,
				workingDirectory: context.resolver.resolveRequested(resource),
				authorityRegistrations: context.authorityRegistrations,
			};
		}

		const hidden = { listed: undefined, hiddenFromPicker: true, workingDirectory: undefined, authorityRegistrations: 1 };
		const listed = { listed: ['inside'], hiddenFromPicker: false, workingDirectory: first, authorityRegistrations: 0 };

		test('only a desktop editor on a user-local environment lists its workspace sessions', async () => {
			assert.deepStrictEqual({
				desktop: await observe(environment()),
				web: await observe(environment({ enabled: false })),
				managed: await observe(environment({ managed: true })),
				agents: await observe(environment({ agents: true })),
			}, { desktop: listed, web: hidden, managed: hidden, agents: { ...hidden, hiddenFromPicker: false } });
		});

		test('registers chat only while Mission Control admits the workspace', async () => {
			const context = environment({ connected: false });
			const snapshot = async () => ({ registered: context.shown(), ...await observe(context) });
			const before = await snapshot();
			context.setWorkspaceConnectionState(true);
			const admitted = await snapshot();
			context.setWorkspaceConnectionState(false);
			const blocked = { ...hidden, registered: false, hiddenFromPicker: undefined, authorityRegistrations: 0 };
			assert.deepStrictEqual([before, admitted, await snapshot()], [blocked, { ...listed, registered: true }, blocked]);
		});

		test('matches workspace authorities without case sensitivity', async () => {
			const folder = first.with({ authority: authority.toUpperCase() });
			assert.deepStrictEqual(await observe(environment({ folders: [folder] })), { ...listed, workingDirectory: folder });
		});

		test('waits for admission before folders load and matches a saved workspace by its host-side file', async () => {
			const metadata = withSessionMultiRootMetadata(undefined, { workspaceFile: URI.file('/C:/Users/me/team.code-workspace').toString() });
			const context = environment({
				configuration: onHost('team.code-workspace'), folders: [], connected: false,
				sessions: [{ ...session('inside', 'repo'), _meta: metadata }, session('folder-only', 'repo')],
			});
			const pending = context.shown();
			context.setWorkspaceConnectionState(true);
			context.setWorkspaceFolders([first]);
			assert.deepStrictEqual({ pending, active: await observe(context), metadata: context.resolver.resolveCreation(resource)?.metadata }, {
				pending: false, active: listed, metadata,
			});
		});

		test('tracks workspace folder changes without duplicating filesystem ownership', async () => {
			const context = environment({ folders: [local] });
			const observations = [await observe(context)];
			for (const folders of [[local, other, first, second], [local, other, second], [local]]) {
				context.setWorkspaceFolders(folders);
				observations.push(await observe(context));
			}
			assert.deepStrictEqual(observations, [hidden, listed, { ...listed, listed: [], workingDirectory: second }, hidden]);
		});

		test('restricts new sessions to folders on this host and respects multi-root support', () => {
			const folders = [local, other, first, second];
			const { resolver } = environment({ folders });
			assert.deepStrictEqual({
				primary: resolver.resolve(resource),
				creation: resolver.resolveCreation(resource),
				singleRoot: environment({ folders, singleRoot: true }).resolver.resolveCreation(resource),
			}, {
				primary: first,
				creation: { workingDirectories: [first, second], metadata: undefined },
				singleRoot: { workingDirectories: [first], metadata: undefined },
			});
		});

		test('follows reordering and removal until the draft materializes', async () => {
			const context = environment({ folders: [local, first, second] });
			const item = await context.controllers.get(sessionType)?.newChatSessionItem?.({ prompt: '' }, CancellationToken.None);
			const config = context.getSessionHandlerConfig();
			assert.ok(item && config?.resolveWorkingDirectory && config.isNewSession?.(item.resource));
			const directories = [config.resolveWorkingDirectory(item.resource)];
			for (const folders of [[local, second, first], [local, first]]) {
				context.setWorkspaceFolders(folders);
				directories.push(config.resolveWorkingDirectory(item.resource));
			}
			config.onSessionMaterialized?.(item.resource);
			context.setWorkspaceFolders([local, second]);
			assert.deepStrictEqual([...directories, config.resolveWorkingDirectory(item.resource)], [first, second, first, first]);
		});
	});

	test('Agents window leaves progress to the session provider', () => {
		const context = fixture();
		context.notifications.fire({ type: 'root/progress', channel: 'custom-host:/root', progressToken: 'policy', progress: 0 });
		assert.strictEqual(context.opened.length, 0);
	});

	test('forwards remembered MCP credentials to the user-local protocol sealing boundary', async () => {
		const customization = createCloudSandboxConnectionCustomization('cloudsandbox:remote',
			new class extends mock<ICloudSandboxAgentHostService>() { }(), true);
		const context = fixture(customization);
		const authenticated = await context.authenticate(request);
		assert.deepStrictEqual({ authenticated, sent: context.sent, silent: context.sessionOptions }, {
			authenticated: true,
			sent: [{ target: request.target, resource: 'https://docs.example/mcp', scopes: ['read'], token: 'docs-token' }],
			silent: [true],
		});
	});

	test('ordinary remotes keep their remembered credential path', async () => {
		const context = fixture();
		const authenticated = await context.authenticate(request);
		assert.deepStrictEqual({ authenticated, sent: context.sent }, {
			authenticated: true, sent: [{ target: request.target, resource: 'https://docs.example/mcp', scopes: ['read'], token: 'docs-token' }],
		});
	});

	test('a connect round ends without an error and does not settle authentication when the host replaces the resources it was started for', async () => {
		const context = fixture();
		const resourceFor = (name: string) => ({ resource: `https://${name}.example`, authorization_servers: ['https://issuer.example'], scopes_supported: ['read'], required: true });
		const agentsWith = (...names: string[]): AgentInfo[] => [{ provider: 'copilot', displayName: 'Copilot', description: '', models: [], protectedResources: names.map(resourceFor) }];
		const releases = new Map([['https://a.example', new DeferredPromise<void>()], ['https://c.example', new DeferredPromise<void>()]]);
		context.holdSends(params => releases.get(params.resource)?.p);
		const pending: boolean[] = [];

		context.advertise(agentsWith('a', 'b'));
		await timeout(0);
		context.advertise(agentsWith('a', 'c'));
		await timeout(0);
		await releases.get('https://a.example')!.complete();
		await timeout(0);
		pending.push(context.authenticationPending());
		await releases.get('https://c.example')!.complete();
		await timeout(0);
		pending.push(context.authenticationPending());

		assert.deepStrictEqual({ sent: context.sent.map(params => params.resource), errors: context.errors, pending }, {
			sent: ['https://a.example', 'https://c.example'],
			errors: [],
			pending: [true, false],
		});
	});

	test('renews an expired relay identity without authorization-server metadata or a provider session', async () => {
		const identity = new DeferredPromise<AuthenticateParams>();
		const calls: { environmentId: string; resource: string; renew: boolean }[] = [];
		const customization = createCloudSandboxConnectionCustomization('cloudsandbox:remote',
			new class extends mock<ICloudSandboxAgentHostService>() {
				override resolveUserLocalAuthentication(environmentId: string, resource: string, renew = false) {
					calls.push({ environmentId, resource, renew });
					return identity.p;
				}
			}(), true);
		const context = fixture(customization);
		const challenge: INotification = {
			type: 'auth/required', channel: 'ahp-root://', reason: AuthRequiredReason.Expired,
			resource: { resource: 'https://api.github.com' },
		};
		context.notifications.fire(challenge);
		context.notifications.fire(challenge);
		await identity.complete({ resource: 'https://api.github.com', token: 'fresh-identity-token', expiresIn: 120 });
		await context.authenticationSent;
		assert.deepStrictEqual({ calls, sent: context.sent, sessionOptions: context.sessionOptions, errors: context.errors }, {
			calls: [{ environmentId: 'remote', resource: 'https://api.github.com', renew: true }],
			sent: [{ resource: 'https://api.github.com', token: 'fresh-identity-token', expiresIn: 120, scopes: undefined }],
			sessionOptions: [],
			errors: [],
		});
	});

	test('user-local expiry challenges for other resources retain provider recovery', async () => {
		const customization = createCloudSandboxConnectionCustomization('cloudsandbox:remote',
			new class extends mock<ICloudSandboxAgentHostService>() { }(), true);
		const context = fixture(customization);
		context.notifications.fire({
			type: 'auth/required', channel: 'ahp-root://', reason: AuthRequiredReason.Expired,
			resource: request.auth.resource,
		});
		await context.authenticationSent;
		assert.deepStrictEqual({ sent: context.sent, errors: context.errors }, {
			sent: [{ resource: 'https://docs.example/mcp', scopes: ['read'], token: 'docs-token', accountId: '["docs-provider","account",null]' }],
			errors: [],
		});
	});

	for (const removed of [false, true]) {
		test(`identity renewal ${removed ? 'disconnection' : 'failure'} never sends a fallback credential`, async () => {
			const identity = new DeferredPromise<AuthenticateParams>();
			const customization = createCloudSandboxConnectionCustomization('cloudsandbox:remote',
				new class extends mock<ICloudSandboxAgentHostService>() {
					override resolveUserLocalAuthentication() { return identity.p; }
				}(), true);
			const context = fixture(customization);
			context.notifications.fire({
				type: 'auth/required', channel: 'ahp-root://', reason: AuthRequiredReason.Expired,
				resource: { resource: 'https://api.github.com' },
			});
			if (removed) {
				context.removeConnection();
				await identity.complete({ resource: 'https://api.github.com', token: 'fresh-identity-token' });
			} else {
				await identity.error(new Error('Identity renewal failed'));
			}
			await context.authenticationError;
			assert.deepStrictEqual({ sent: context.sent, sessionOptions: context.sessionOptions }, { sent: [], sessionOptions: [] });
		});
	}

	test('denied MCP access never seals or sends a credential', async () => {
		let sealed = false;
		const context = fixture({ authenticate: async params => { sealed = true; return params; } }, false);
		const authenticated = await context.authenticate(request);
		assert.deepStrictEqual({ authenticated, sealed, sent: context.sent }, { authenticated: false, sealed: false, sent: [] });
	});

	test('sealing failure never falls back to plaintext authentication', async () => {
		const context = fixture({ authenticate: async () => { throw new Error('Untrusted recipient'); } });
		await assert.rejects(context.authenticate(request), /Untrusted recipient/);
		assert.deepStrictEqual(context.sent, []);
	});

	test('removing a connection during sealing prevents credential forwarding', async () => {
		const started = new DeferredPromise<void>();
		const sealed = new DeferredPromise<AuthenticateParams>();
		const context = fixture({ authenticate: async () => { void started.complete(); return sealed.p; } });
		const rejected = assert.rejects(context.authenticate(request), CancellationError);
		await started.p;
		context.removeConnection();
		await sealed.complete({ resource: 'https://docs.example/mcp', token: 'copilot-sealed.v1.mcp.ciphertext' });
		await rejected;
		assert.deepStrictEqual(context.sent, []);
	});
});
