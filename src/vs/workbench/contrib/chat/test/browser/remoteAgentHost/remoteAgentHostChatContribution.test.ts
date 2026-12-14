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
import { SessionStatus, type AgentInfo } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { AuthRequiredReason, type INotification } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IProgressService, type IProgressStep } from '../../../../../../platform/progress/common/progress.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkspaceContextService, IWorkspaceFoldersChangeEvent } from '../../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';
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
import { IAgentHostSessionWorkingDirectoryResolver, type IAgentHostSessionCreation, type RequestedWorkingDirectory } from '../../../browser/agentSessions/agentHost/agentHostSessionWorkingDirectoryResolver.js';
import { IAgentHostUntitledProvisionalSessionService } from '../../../browser/agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { createCloudSandboxConnectionCustomization } from '../../../browser/remoteAgentHost/cloudSandboxConnectionCustomization.js';
import { IGitHubEnvironmentWorkspaceService } from '../../../browser/remoteAgentHost/gitHubEnvironmentWorkspaceConnector.js';
import { RemoteAgentHostAuthenticationService, IRemoteAgentHostAuthenticationService } from '../../../browser/remoteAgentHost/remoteAgentHostAuthentication.js';
import { RemoteAgentHostContribution } from '../../../browser/remoteAgentHost/remoteAgentHostChatContribution.js';
import { IRemoteAgentHostConnectionCustomization, IRemoteAgentHostConnectionCustomizationService } from '../../../browser/remoteAgentHost/remoteAgentHostConnectionCustomization.js';
import { RemoteAgentHostLogForwarder } from '../../../browser/remoteAgentHost/remoteAgentHostLogForwarder.js';
import { IChatService } from '../../../common/chatService/chatService.js';
import { IChatSessionsService, type IChatNewSessionRequest, type IChatSessionItemController, type IChatSessionsExtensionPoint } from '../../../common/chatSessionsService.js';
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

	function fixture(customization?: IRemoteAgentHostConnectionCustomization, allowed = true, isSessionsWindow = true, address = 'cloudsandbox:remote', configuredEntries: readonly IRemoteAgentHostEntry[] = [], initialAgents?: AgentInfo[], workspace?: { readonly folders: readonly URI[]; readonly sessions: readonly IAgentSessionMetadata[] }, workspaceConnected = true) {
		const instantiation = store.add(new TestInstantiationService());
		let currentWorkspace = workspace;
		const contributions = new Map<string, IChatSessionsExtensionPoint>();
		const controllers = new Map<string, IChatSessionItemController>();
		const resolvers = new Map<string, (sessionResource: URI) => RequestedWorkingDirectory>();
		const newSessionResolvers = new Map<string, (sessionResource: URI) => boolean>();
		const creationResolvers = new Map<string, (sessionResource: URI) => IAgentHostSessionCreation | undefined>();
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
		let workspaceConnectionIsConnected = workspaceConnected;
		let rootAgents: AgentInfo[] | undefined = initialAgents;
		const initializeResult = observableValue<InitializeResult | undefined>('initializeResult', undefined);
		const harnesses = new Map<string, IHarnessDescriptor>();
		let pluginManagementDisposals = 0;
		let gate: ((params: AuthenticateParams) => Promise<void> | undefined) | undefined;
		const providersRegistered = store.add(new Emitter<{ id: string; label: string }>());
		const terminalReconnects: { readonly address: string; readonly newClientId: string }[] = [];
		let terminalRecoveryResult = { recovered: 0, total: 0 };
		let nextTerminalRecovery: Promise<{ recovered: number; total: number }> | undefined;
		const authorityRegistrationCounts = new Map<string, number>();
		const createConnection = (clientId: string) => new class extends mock<IAgentConnection>() {
			override readonly clientId = clientId;
			override readonly initializeResult = initializeResult;
			override readonly rootState = {
				get value() { return rootAgents && { agents: rootAgents, activeSessions: 0 }; }, verifiedValue: undefined,
				onDidChange: Event.None, onWillApplyAction: Event.None, onDidApplyAction: Event.None,
			};
			override readonly onDidNotification = notifications.event;
			override readonly resourceUris = createAgentHostResourceUriMapper(agentHostAuthority(address));
			override async listSessions() { return [...currentWorkspace?.sessions ?? []]; }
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
			onDidChangeConnectionState: workspaceConnectionChanged.event,
			isConnected: () => workspaceConnectionIsConnected,
			whenConnected: async () => workspaceConnectionIsConnected,
			connect: async () => workspaceConnectionIsConnected,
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
				authorityRegistrationCounts.set(authority, (authorityRegistrationCounts.get(authority) ?? 0) + 1);
				return toDisposable(() => {
					const count = authorityRegistrationCounts.get(authority) ?? 0;
					if (count <= 1) {
						authorityRegistrationCounts.delete(authority);
					} else {
						authorityRegistrationCounts.set(authority, count - 1);
					}
				});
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
		});
		instantiation.stub(ILanguageModelsService, {
			deltaLanguageModelChatProviderDescriptors: () => { },
			registerLanguageModelProvider: () => Disposable.None,
			onDidChangeLanguageModels: Event.None,
			getLanguageModelIds: () => [],
		});
		instantiation.stub(IAgentHostSessionWorkingDirectoryResolver, {
			registerResolver: (type, resolve, isNewSession, resolveCreation) => {
				resolvers.set(type, resolve);
				if (isNewSession) {
					newSessionResolvers.set(type, isNewSession);
				}
				if (resolveCreation) {
					creationResolvers.set(type, resolveCreation);
				}
				return toDisposable(() => {
					resolvers.delete(type);
					newSessionResolvers.delete(type);
					creationResolvers.delete(type);
				});
			},
			resolve: resource => resolvers.get(resource.scheme)?.(resource) ?? undefined,
			resolveRequested: resource => resolvers.get(resource.scheme)?.(resource),
			resolveCreation: resource => creationResolvers.get(resource.scheme)?.(resource),
			isNewSession: resource => newSessionResolvers.get(resource.scheme)?.(resource) ?? false,
		});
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
				return recovery ?? terminalRecoveryResult;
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
		instantiation.stub(IWorkbenchEnvironmentService, { isSessionsWindow });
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
			getWorkspace: () => testWorkspace(...(currentWorkspace?.folders ?? [])),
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
		const getSessionHandlerConfig = (sessionType: string): IAgentHostSessionHandlerConfig | undefined => {
			for (const call of createInstanceSpy.getCalls()) {
				if (call.args[0] === AgentHostSessionHandler) {
					const config = call.args[1] as IAgentHostSessionHandlerConfig;
					if (config.sessionType === sessionType) {
						return config;
					}
				}
			}
			return undefined;
		};
		return {
			contributions, controllers, resolvers, creationResolvers, getSessionHandlerConfig,
			initializeResult, harnesses, pluginManagementDisposals: () => pluginManagementDisposals,
			authenticate: (value: IAgentHostMcpAuthenticationRequest) => { assert.ok(handler); return handler(value); }, sent, sessionOptions,
			notifications, opened, authenticationSent: authenticationSent.p, authenticationError: authenticationError.p, errors,
			removeConnection: () => { registered = false; connectionsChanged.fire(); },
			/** Lists the host again, connected through a new protocol client, as a reconnect or a re-added host does. */
			connect: (clientId: string) => { connection = createConnection(clientId); registered = true; connectionsChanged.fire(); },
			setConnectionStatus: (status: RemoteAgentHostConnectionStatus) => { connectionStatus = status; connectionsChanged.fire(); },
			setTerminalRecoveryResult: (result: { recovered: number; total: number }) => { terminalRecoveryResult = result; },
			setNextTerminalRecovery: (promise: Promise<{ recovered: number; total: number }>) => { nextTerminalRecovery = promise; },
			setWorkspaceConnectionState: (connected: boolean, connectionAddress = address) => {
				workspaceConnectionIsConnected = connected;
				workspaceConnectionChanged.fire(connectionAddress);
			},
			setWorkspaceFolders: (folders: readonly URI[]) => {
				const previousFolders = testWorkspace(...(currentWorkspace?.folders ?? [])).folders;
				const nextWorkspace = testWorkspace(...folders);
				currentWorkspace = { folders, sessions: currentWorkspace?.sessions ?? [] };
				const folderIds = new Set(folders.map(folder => folder.toString()));
				workspaceFoldersChanged.fire({
					added: nextWorkspace.folders.filter(folder => !previousFolders.some(previous => previous.uri.toString() === folder.uri.toString())),
					removed: previousFolders.filter(folder => !folderIds.has(folder.uri.toString())),
					changed: [],
				});
			},
			terminalReconnects,
			authorityRegistrationCount: (authority: string) => authorityRegistrationCounts.get(authority) ?? 0,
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
		context.setTerminalRecoveryResult({ recovered: 0, total: 1 });
		context.setConnectionStatus(RemoteAgentHostConnectionStatus.reconnecting);
		context.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		await timeout(0);
		const attemptsAfterFailure = context.terminalReconnects.length;
		context.setWorkspaceFolders([URI.file('/workspace')]);
		await timeout(0);
		const attemptsAfterUnrelatedReconcile = context.terminalReconnects.length;
		context.setTerminalRecoveryResult({ recovered: 1, total: 1 });
		context.setConnectionStatus(RemoteAgentHostConnectionStatus.reconnecting);
		context.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		await timeout(0);

		assert.deepStrictEqual({
			attemptsAfterFailure,
			attemptsAfterUnrelatedReconcile,
			recoveries: context.terminalReconnects.map(({ address, newClientId }) => ({ address, newClientId })),
		}, {
			attemptsAfterFailure: 2,
			attemptsAfterUnrelatedReconcile: 2,
			recoveries: [
				{ address: 'cloudsandbox:remote', newClientId: 'client' },
				{ address: 'cloudsandbox:remote', newClientId: 'client' },
				{ address: 'cloudsandbox:remote', newClientId: 'client' },
			],
		});
	});

	test('retries a terminal recovery when the same client reconnects during an in-flight recovery', async () => {
		const context = fixture(undefined, true, false);
		await timeout(0);
		const firstRecovery = new DeferredPromise<{ recovered: number; total: number }>();
		context.setNextTerminalRecovery(firstRecovery.p);

		context.setConnectionStatus(RemoteAgentHostConnectionStatus.reconnecting);
		context.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		context.setConnectionStatus(RemoteAgentHostConnectionStatus.reconnecting);
		context.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		firstRecovery.complete({ recovered: 0, total: 1 });
		await timeout(0);
		await timeout(0);

		assert.deepStrictEqual(context.terminalReconnects.map(({ address, newClientId }) => ({ address, newClientId })), [
			{ address: 'cloudsandbox:remote', newClientId: 'client' },
			{ address: 'cloudsandbox:remote', newClientId: 'client' },
			{ address: 'cloudsandbox:remote', newClientId: 'client' },
		]);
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

	test('an editor window lists the sessions of the GitHub Environment its workspace is on', async () => {
		const address = cloudSandboxAddress('env');
		const authority = agentHostAuthority(address);
		const sessionType = remoteAgentHostSessionTypeId(authority, 'copilotcli');
		const onHost = (path: string) => toAgentHostUri(URI.from({ scheme: 'file', path }), authority);
		const entry = (environmentKind?: 'user-local'): IRemoteAgentHostEntry => ({ name: 'DEVBOX', connection: { type: RemoteAgentHostEntryType.CloudSandbox, environmentKind, environmentId: 'env', address } });
		const session = (id: string, path: string): IAgentSessionMetadata => ({ session: AgentSession.uri('copilotcli', id), provider: 'copilotcli', startTime: 0, modifiedTime: 0, status: SessionStatus.Idle, summary: id, workingDirectories: [onHost(path)] });
		const observe = async (isSessionsWindow: boolean, entries: IRemoteAgentHostEntry[], folders: URI[]) => {
			const context = fixture(undefined, true, isSessionsWindow, address, entries, [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] }], {
				folders, sessions: [session('inside', '/C:/Users/me/repo/src'), session('outside', '/C:/Users/me/other')],
			});
			const controller = context.controllers.get(sessionType);
			await controller?.refresh(CancellationToken.None);
			const resolve = context.resolvers.get(sessionType);
			return {
				listed: controller?.items.map(item => item.label),
				hiddenFromPicker: context.contributions.get(sessionType)?.hideFromSessionTypePicker,
				workingDirectory: resolve ? resolve(URI.from({ scheme: sessionType, path: '/new' })) : 'not registered',
			};
		};
		const workspace = [onHost('/C:/Users/me/repo')];
		assert.deepStrictEqual({
			userLocalWorkspace: await observe(false, [entry('user-local')], workspace),
			userLocalLocalWorkspace: await observe(false, [entry('user-local')], [URI.file('/Users/me/repo')]),
			managedSandbox: await observe(false, [entry()], workspace),
			agentsWindow: await observe(true, [entry('user-local')], workspace),
		}, {
			// The workspace owns the folder: the host's sessions in it are listed, and new sessions start in it.
			userLocalWorkspace: { listed: ['inside'], hiddenFromPicker: false, workingDirectory: workspace[0] },
			userLocalLocalWorkspace: { listed: undefined, hiddenFromPicker: true, workingDirectory: 'not registered' },
			managedSandbox: { listed: undefined, hiddenFromPicker: true, workingDirectory: 'not registered' },
			agentsWindow: { listed: undefined, hiddenFromPicker: false, workingDirectory: 'not registered' },
		});
	});

	test('an editor window lists a user-local environment only after Mission Control admits it', () => {
		const address = cloudSandboxAddress('env');
		const authority = agentHostAuthority(address);
		const sessionType = remoteAgentHostSessionTypeId(authority, 'copilotcli');
		const workspaceFolder = toAgentHostUri(URI.file('/C:/Users/me/repo'), authority);
		const entry: IRemoteAgentHostEntry = {
			name: 'DEVBOX',
			connection: { type: RemoteAgentHostEntryType.CloudSandbox, environmentKind: 'user-local', environmentId: 'env', address },
		};
		const context = fixture(undefined, true, false, address, [entry], [
			{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] },
		], { folders: [workspaceFolder], sessions: [] }, false);
		const beforeAdmission = {
			registered: context.shown(),
			hasSessionController: context.controllers.has(sessionType),
		};

		context.setWorkspaceConnectionState(true, address);

		assert.deepStrictEqual({
			beforeAdmission,
			afterAdmission: {
				registered: context.shown(),
				hasSessionController: context.controllers.has(sessionType),
				hideFromPicker: context.contributions.get(sessionType)?.hideFromSessionTypePicker,
			},
		}, {
			beforeAdmission: { registered: false, hasSessionController: false },
			afterAdmission: { registered: true, hasSessionController: true, hideFromPicker: false },
		});
	});

	test('matches GitHub Environment workspace authorities without case sensitivity', async () => {
		const address = cloudSandboxAddress('env');
		const authority = agentHostAuthority(address);
		const sessionType = remoteAgentHostSessionTypeId(authority, 'copilotcli');
		const workspaceFolder = toAgentHostUri(URI.from({ scheme: 'file', path: '/C:/Users/me/repo' }), authority.toUpperCase());
		const entry: IRemoteAgentHostEntry = { name: 'DEVBOX', connection: { type: RemoteAgentHostEntryType.CloudSandbox, environmentKind: 'user-local', environmentId: 'env', address } };
		const session: IAgentSessionMetadata = {
			session: AgentSession.uri('copilotcli', 'inside'), provider: 'copilotcli', startTime: 0, modifiedTime: 0, status: SessionStatus.Idle,
			summary: 'inside', workingDirectories: [toAgentHostUri(URI.from({ scheme: 'file', path: '/C:/Users/me/repo/src' }), authority)],
		};
		const context = fixture(undefined, true, false, address, [entry], [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] }], {
			folders: [workspaceFolder], sessions: [session],
		});
		const controller = context.controllers.get(sessionType);
		await controller?.refresh(CancellationToken.None);

		assert.deepStrictEqual({
			listed: controller?.items.map(item => item.label),
			hiddenFromPicker: context.contributions.get(sessionType)?.hideFromSessionTypePicker,
			workingDirectory: context.resolvers.get(sessionType)?.(URI.from({ scheme: sessionType, path: '/new' })),
		}, {
			listed: ['inside'],
			hiddenFromPicker: false,
			workingDirectory: workspaceFolder,
		});
	});

	test('an editor window adds and removes GitHub Environment sessions as its workspace folders change', async () => {
		const address = cloudSandboxAddress('env');
		const authority = agentHostAuthority(address);
		const sessionType = remoteAgentHostSessionTypeId(authority, 'copilotcli');
		const onHost = toAgentHostUri(URI.from({ scheme: 'file', path: '/C:/Users/me/repo' }), authority);
		const anotherFolderOnHost = toAgentHostUri(URI.from({ scheme: 'file', path: '/C:/Users/me/another-repo' }), authority);
		const otherAuthority = agentHostAuthority(cloudSandboxAddress('other'));
		const otherEnvironment = toAgentHostUri(URI.from({ scheme: 'file', path: '/C:/Users/me/other' }), otherAuthority);
		const localFolder = URI.file('/Users/me/local');
		const entry: IRemoteAgentHostEntry = { name: 'DEVBOX', connection: { type: RemoteAgentHostEntryType.CloudSandbox, environmentKind: 'user-local', environmentId: 'env', address } };
		const session: IAgentSessionMetadata = {
			session: AgentSession.uri('copilotcli', 'inside'), provider: 'copilotcli', startTime: 0, modifiedTime: 0, status: SessionStatus.Idle,
			summary: 'inside', workingDirectories: [toAgentHostUri(URI.from({ scheme: 'file', path: '/C:/Users/me/repo/src' }), authority)],
		};
		const context = fixture(undefined, true, false, address, [entry], [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] }], {
			folders: [localFolder], sessions: [session],
		});
		const observe = async () => {
			const controller = context.controllers.get(sessionType);
			await controller?.refresh(CancellationToken.None);
			return {
				listed: controller?.items.map(item => item.label),
				authorityRegistrations: context.authorityRegistrationCount(authority),
				hiddenFromPicker: context.contributions.get(sessionType)?.hideFromSessionTypePicker,
				hasWorkingDirectoryResolver: context.resolvers.has(sessionType),
				workingDirectory: context.resolvers.get(sessionType)?.(URI.from({ scheme: sessionType, path: '/new' })) ?? 'not registered',
			};
		};

		const before = await observe();
		context.setWorkspaceFolders([localFolder, otherEnvironment, onHost, anotherFolderOnHost]);
		const onEnvironment = await observe();
		context.setWorkspaceFolders([localFolder, otherEnvironment, anotherFolderOnHost]);
		const afterRemovingFirstEnvironmentFolder = await observe();
		context.setWorkspaceFolders([localFolder]);
		const after = await observe();

		assert.deepStrictEqual({ before, onEnvironment, afterRemovingFirstEnvironmentFolder, after }, {
			before: { listed: undefined, authorityRegistrations: 1, hiddenFromPicker: true, hasWorkingDirectoryResolver: false, workingDirectory: 'not registered' },
			onEnvironment: { listed: ['inside'], authorityRegistrations: 0, hiddenFromPicker: false, hasWorkingDirectoryResolver: true, workingDirectory: onHost },
			afterRemovingFirstEnvironmentFolder: { listed: [], authorityRegistrations: 0, hiddenFromPicker: false, hasWorkingDirectoryResolver: true, workingDirectory: anotherFolderOnHost },
			after: { listed: undefined, authorityRegistrations: 1, hiddenFromPicker: true, hasWorkingDirectoryResolver: false, workingDirectory: 'not registered' },
		});
	});

	test('restricts new GitHub Environment sessions to folders on that environment', async () => {
		const address = cloudSandboxAddress('env');
		const authority = agentHostAuthority(address);
		const sessionType = remoteAgentHostSessionTypeId(authority, 'copilotcli');
		const otherAuthority = agentHostAuthority(cloudSandboxAddress('other'));
		const localFolder = URI.file('/Users/me/local');
		const otherEnvironment = toAgentHostUri(URI.file('/C:/Users/me/other'), otherAuthority);
		const firstFolder = toAgentHostUri(URI.file('/C:/Users/me/first'), authority);
		const secondFolder = toAgentHostUri(URI.file('/C:/Users/me/second'), authority);
		const entry: IRemoteAgentHostEntry = { name: 'DEVBOX', connection: { type: RemoteAgentHostEntryType.CloudSandbox, environmentKind: 'user-local', environmentId: 'env', address } };
		const context = fixture(undefined, true, false, address, [entry], [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] }], {
			folders: [localFolder, otherEnvironment, firstFolder, secondFolder], sessions: [],
		});
		const resource = URI.from({ scheme: sessionType, path: '/new' });
		const creation = context.creationResolvers.get(sessionType)?.(resource);

		assert.deepStrictEqual({
			workingDirectory: context.resolvers.get(sessionType)?.(resource),
			creationDirectories: creation?.workingDirectories,
			creationMetadata: creation?.metadata,
		}, {
			workingDirectory: firstFolder,
			creationDirectories: [firstFolder, secondFolder],
			creationMetadata: undefined,
		});
	});

	test('refreshes a draft working directory when its workspace folders are reordered or removed', async () => {
		const address = cloudSandboxAddress('env');
		const authority = agentHostAuthority(address);
		const sessionType = remoteAgentHostSessionTypeId(authority, 'copilotcli');
		const localFolder = URI.file('/Users/me/local');
		const firstFolder = toAgentHostUri(URI.file('/C:/Users/me/first'), authority);
		const secondFolder = toAgentHostUri(URI.file('/C:/Users/me/second'), authority);
		const entry: IRemoteAgentHostEntry = { name: 'DEVBOX', connection: { type: RemoteAgentHostEntryType.CloudSandbox, environmentKind: 'user-local', environmentId: 'env', address } };
		const context = fixture(undefined, true, false, address, [entry], [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] }], {
			folders: [localFolder, firstFolder, secondFolder], sessions: [],
		});
		const controller = context.controllers.get(sessionType);
		assert.ok(controller);
		assert.ok(controller.newChatSessionItem);
		const request: IChatNewSessionRequest = { prompt: '' };
		const item = await controller.newChatSessionItem(request, CancellationToken.None);
		assert.ok(item);
		const config = context.getSessionHandlerConfig(sessionType);
		assert.ok(config?.resolveWorkingDirectory);
		assert.ok(config.isNewSession?.(item.resource));

		const initial = config.resolveWorkingDirectory(item.resource);
		context.setWorkspaceFolders([localFolder, secondFolder, firstFolder]);
		const afterReorder = config.resolveWorkingDirectory(item.resource);
		context.setWorkspaceFolders([localFolder, secondFolder]);
		const afterRemoval = config.resolveWorkingDirectory(item.resource);

		assert.deepStrictEqual({ initial, afterReorder, afterRemoval }, { initial: firstFolder, afterReorder: secondFolder, afterRemoval: secondFolder });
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
