/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../base/test/common/mock.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { IFileService } from '../../../files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../files/common/inMemoryFilesystemProvider.js';
import { SyncDescriptor } from '../../../instantiation/common/descriptors.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { StrictServiceCollection } from '../../../instantiation/common/strictServiceCollection.js';
import { ILogService } from '../../../log/common/log.js';
import { IAgentHostPeerChatPersistenceService } from '../../node/agentHostPeerChatStore.js';
import { IProductService } from '../../../product/common/productService.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { type IAgentCustomizationSettingsRegistration } from '../../common/agentCustomizationSettings.js';
import { IAgentHostGitService } from '../../common/agentHostGitService.js';
import { IAgentEditAttributionService, NullAgentEditAttributionService } from '../../common/fileEditAttribution.js';
import { AgentHostLaunchKind } from '../../common/agentHostTelemetry.js';
import { IAgentService } from '../../common/agentService.js';
import { IAgentPluginManager } from '../../common/agentPluginManager.js';
import { AgentPluginManager } from '../../node/agentPluginManager.js';
import { IAgentHostOTelService, NullAgentHostOTelService } from '../../common/otel/agentHostOTelService.js';
import { ISessionDataService } from '../../common/sessionDataService.js';
import { IAgentHostDatabase } from '../../node/agentHostDatabase.js';
import { IAgentHostSessionStateStore } from '../../common/agentHostSessionStateStore.js';
import { AgentHostFileMonitorService, IAgentHostFileMonitorService } from '../../node/agentHostFileMonitorService.js';
import { AgentHostProxyResolver, IAgentHostProxyResolver } from '../../node/agentHostProxyResolver.js';
import { AgentService } from '../../node/agentService.js';
import type { IAgentHostNextWakePublisher } from '../../node/agentHostNextWake.js';
import type { AgentServiceNextActionPrediction } from '../../node/agentServiceNextActionPrediction.js';
import { IAgentSdkDownloader } from '../../node/agentSdkDownloader.js';
import { IClaudeAgentSdkService } from '../../node/claude/claudeAgentSdkService.js';
import type { IAgentHostCatalogReconciliationOptions } from '../../node/agentHostCatalogReconciliationService.js';
import { createAgentServiceComposition, type IAgentServiceComposition } from '../../node/agentServiceComposition.js';
import { activateAgentHostContributions } from '../../node/agentHostContributions.js';
import { createAgentServiceFoundation } from '../../node/agentServiceFoundation.js';
import { registerAgentHostCoreServices } from '../../node/agentHostServices.js';
import { ICopilotApiService } from '../../node/shared/copilotApiService.js';
import { ICopilotUtilityModelService } from '../../node/shared/copilotUtilityModelService.js';
import { AgentHostClientConnectionService, IAgentHostClientConnectionService } from '../../node/agentHostClientConnectionService.js';
import { AgentHostSystemWakeService, IAgentHostSystemWakeService } from '../../node/agentHostSystemWakeService.js';
import { AgentHostMacAccessibilityTrustService, IAgentHostMacAccessibilityTrustService } from '../../node/agentHostMacAccessibilityTrustService.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { IAgentHostStartupPerformance } from '../../node/agentHostStartupPerformance.js';
import { IAgentHostProviderService } from '../../node/agentHostProviderService.js';
import { IAgentHostManagedSettingsService } from '../../node/agentHostManagedSettingsService.js';
import { AgentHostSessionTitleController, IAgentHostSessionTitleController, type AutomaticTitleGenerationStrategy } from '../../node/agentHostSessionTitleController.js';
import { AgentHostLocalTurns, IAgentHostLocalTurns } from '../../node/agentHostLocalTurns.js';
import { IAgentHostGitHubService } from '../../node/agentHostGitHubService.js';
import { IAgentHostWorktreeIsolation, NullAgentHostWorktreeIsolation } from '../../node/shared/worktreeIsolation.js';
import { IAgentHostWorktreeCleanupService } from '../../node/agentHostWorktreeCleanupService.js';
import { IAgentHostGitStateService } from '../../common/agentHostGitStateService.js';
import { IByokLmBridgeRegistry, NullByokLmBridgeRegistry } from '../../node/byokLmBridgeRegistry.js';
import { AgentHostUtilityModelService, IAgentHostUtilityModelService } from '../../node/agentHostUtilityModelService.js';
import { AgentHostClientCommandsRegistry, IAgentHostClientCommandsRegistry } from '../../node/agentHostClientCommandsRegistry.js';

const compositions = new WeakMap<AgentService, IAgentServiceComposition>();
const managedSettingsServices = new WeakMap<AgentService, IAgentHostManagedSettingsService>();
const chatPersistenceServices = new WeakMap<AgentService, IAgentHostPeerChatPersistenceService>();
const catalogDatabases = new WeakMap<AgentService, IAgentHostDatabase>();
const sessionStateStores = new WeakMap<AgentService, IAgentHostSessionStateStore>();
const worktreeCleanupServices = new WeakMap<AgentService, IAgentHostWorktreeCleanupService>();
const gitStateServices = new WeakMap<AgentService, IAgentHostGitStateService>();
const worktreeIsolations = new WeakMap<AgentService, MutableTestAgentHostWorktreeIsolation>();

class MutableTestAgentHostWorktreeIsolation extends Disposable {
	private _delegate: IAgentHostWorktreeIsolation = new NullAgentHostWorktreeIsolation();
	private readonly _onDidChangeWorkingDirectoryPending = this._register(new Emitter<string>());
	private readonly _delegateListener = this._register(new MutableDisposable());
	private delegateSet = false;
	readonly service: IAgentHostWorktreeIsolation;

	constructor() {
		super();
		this.service = new Proxy(this._delegate, {
			get: (_target, property) => {
				if (property === 'onDidChangeWorkingDirectoryPending') {
					return this._onDidChangeWorkingDirectoryPending.event;
				}
				const value = Reflect.get(this._delegate, property, this._delegate);
				return typeof value === 'function' ? value.bind(this._delegate) : value;
			},
		});
	}

	setDelegate(delegate: IAgentHostWorktreeIsolation): void {
		if (this.delegateSet) {
			throw new Error('Agent Host worktree isolation test delegate has already been set');
		}
		this.delegateSet = true;
		this._delegate = delegate;
		this._delegateListener.value = delegate.onDidChangeWorkingDirectoryPending(sessionId => this._onDidChangeWorkingDirectoryPending.fire(sessionId));
	}
}

export function getTestAgentServiceComposition(agentService: AgentService): IAgentServiceComposition {
	const composition = compositions.get(agentService);
	if (!composition) {
		throw new Error('AgentService was not created by createTestAgentService');
	}
	return composition;
}

export function getTestAgentStateManager(agentService: AgentService): AgentHostStateManager {
	return getTestAgentServiceComposition(agentService).stateManager;
}

export function getTestChatPersistenceService(agentService: AgentService): IAgentHostPeerChatPersistenceService {
	const persistence = chatPersistenceServices.get(agentService);
	if (!persistence) {
		throw new Error('AgentService was not created by createTestAgentService');
	}
	return persistence;
}

export function getTestAgentHostDatabase(agentService: AgentService): IAgentHostDatabase {
	const database = catalogDatabases.get(agentService);
	if (!database) {
		throw new Error('AgentService was not created by createTestAgentService');
	}
	return database;
}

export function getTestSessionStateStore(agentService: AgentService): IAgentHostSessionStateStore {
	const store = sessionStateStores.get(agentService);
	if (!store) {
		throw new Error('AgentService was not created by createTestAgentService');
	}
	return store;
}

export function getTestWorktreeCleanupService(agentService: AgentService): IAgentHostWorktreeCleanupService {
	const cleanup = worktreeCleanupServices.get(agentService);
	if (!cleanup) {
		throw new Error('AgentService was not created by createTestAgentService');
	}
	return cleanup;
}

export function getTestGitStateService(agentService: AgentService): IAgentHostGitStateService {
	const gitStateService = gitStateServices.get(agentService);
	if (!gitStateService) {
		throw new Error('AgentService was not created by createTestAgentService');
	}
	return gitStateService;
}

/**
 * Resolves once the session workspace updates that archiving or unarchiving
 * chats queued so far, including their persistence, have completed. They run
 * asynchronously one at a time per session, so an update for an unknown chat
 * completes only after them.
 */
export function whenArchivedChatWorkspaceUpdatesSettled(agentService: AgentService, session: URI): Promise<void> {
	return agentService.setArchivedChatWorkspaceAttached(session, URI.from({ scheme: 'agent-host-test', path: '/unknown-chat' }), true);
}

export function getTestAgentHostProviderService(agentService: AgentService): IAgentHostProviderService {
	return getTestAgentServiceComposition(agentService).providerService;
}

/** Returns the policy service; tests use unrestricted policy unless they override it. */
export function getTestAgentHostManagedSettingsService(agentService: AgentService): IAgentHostManagedSettingsService {
	const service = managedSettingsServices.get(agentService);
	if (!service) {
		throw new Error('AgentService was not created by createTestAgentService');
	}
	return service;
}

export function registerTestAgentProvider(agentService: AgentService, provider: import('../../common/agent.js').IAgent): void {
	getTestAgentHostProviderService(agentService).registerProvider(provider);
}

export function getTestAgentHostWorktreeIsolation(agentService: AgentService): IAgentHostWorktreeIsolation {
	const worktreeIsolation = worktreeIsolations.get(agentService);
	if (!worktreeIsolation) {
		throw new Error('AgentService was not created by createTestAgentService');
	}
	return worktreeIsolation.service;
}

export function setTestAgentHostWorktreeIsolation(agentService: AgentService, worktreeIsolation: IAgentHostWorktreeIsolation): void {
	const mutableWorktreeIsolation = worktreeIsolations.get(agentService);
	if (!mutableWorktreeIsolation) {
		throw new Error('AgentService was not created by createTestAgentService');
	}
	mutableWorktreeIsolation.setDelegate(worktreeIsolation);
}

export function createTestAgentHostWorktreeIsolation(overrides: Partial<IAgentHostWorktreeIsolation>): IAgentHostWorktreeIsolation {
	return new Proxy(new NullAgentHostWorktreeIsolation(), {
		get: (target, property) => {
			const source = Object.hasOwn(overrides, property) ? overrides : target;
			const value = Reflect.get(source, property, source);
			return typeof value === 'function' ? value.bind(source) : value;
		},
	});
}

/**
 * An {@link AgentHostProxyResolver} that ignores the test process's proxy environment variables, such as those of a CI
 * agent behind a proxy, so that proxies come only from its configuration and clients.
 */
export class ProxyEnvironmentIsolatedAgentHostProxyResolver extends AgentHostProxyResolver {
	protected override _getProxyEnvironment(): NodeJS.ProcessEnv {
		return {};
	}
}

export function createTestAgentHostProxyResolver(fetchFn: typeof globalThis.fetch = globalThis.fetch): IAgentHostProxyResolver {
	return {
		_serviceBrand: undefined,
		clientCertificates: [],
		registerCertificateProvider: () => Disposable.None,
		loadClientCertificates: async () => [],
		setClientCertificates: () => { },
		loadCertificates: async () => [],
		onDidRegisterConnection: Event.None,
		onDidChangeConfiguration: Event.None,
		register: () => Disposable.None,
		registerSharedNetworkClient: () => Disposable.None,
		notifySharedNetworkClientChanged: () => { },
		lookupClientKerberosAuthorization: async () => undefined,
		lookupKerberosAuthorization: async () => undefined,
		lookupBasicAuthorization: async () => undefined,
		getConfigurationValue: () => undefined,
		resolveProxy: async () => undefined,
		resolveProxyByURL: async () => ({ url: undefined, type: 'DIRECT', source: 'remote', result: 'DIRECT' }),
		fetch: fetchFn,
		createWebSocket: (url, protocol) => new globalThis.WebSocket(url, protocol),
	};
}

export function createTestAgentService(
	logService: ILogService,
	fileService: IFileService,
	sessionDataService: ISessionDataService,
	productService: IProductService,
	gitService: IAgentHostGitService,
	rootConfigResource?: URI,
	telemetryService: ITelemetryService = NullTelemetryService,
	fileMonitorService?: IAgentHostFileMonitorService,
	copilotApiService?: ICopilotApiService,
	fetchFn: typeof globalThis.fetch = globalThis.fetch,
	providerConfigurations: readonly IAgentCustomizationSettingsRegistration[] = [],
	hostLaunchKind = AgentHostLaunchKind.Unknown,
	storageResource?: URI,
	orchestratorDatabase?: IAgentHostDatabase,
	sessionResidencyLimit?: number,
	sessionReleaseRetryMs?: number,
	catalogReconciliationOptions?: IAgentHostCatalogReconciliationOptions,
	startupPerformance?: IAgentHostStartupPerformance,
	initialTitleGenerationStrategy: AutomaticTitleGenerationStrategy = 'utility',
	claudeSdkService?: IClaudeAgentSdkService,
	copilotUtilityModelService?: ICopilotUtilityModelService,
	nextWakePublisher?: IAgentHostNextWakePublisher,
): AgentService {
	const effectiveFileMonitorService = fileMonitorService ?? new AgentHostFileMonitorService(fileService, logService);
	const clientConnectionService = new AgentHostClientConnectionService();
	const proxyResolver = createTestAgentHostProxyResolver(fetchFn);
	const foundationDisposables = new DisposableStore();
	const worktreeIsolation = foundationDisposables.add(new MutableTestAgentHostWorktreeIsolation());
	const services = new StrictServiceCollection(
		[ILogService, logService],
		[IFileService, fileService],
		[ISessionDataService, sessionDataService],
		[IProductService, productService],
		[IAgentHostGitService, gitService],
		[ITelemetryService, telemetryService],
		[IAgentHostClientConnectionService, clientConnectionService],
		[IAgentHostSystemWakeService, foundationDisposables.add(new AgentHostSystemWakeService(logService))],
		[IAgentHostMacAccessibilityTrustService, new AgentHostMacAccessibilityTrustService()],
	);
	const options = {
		rootConfigResource,
		copilotApiService,
		providerConfigurations,
		hostLaunchKind,
		storageResource,
		nextWakePublisher,
		orchestratorDatabase,
		sessionResidencyLimit,
		sessionReleaseRetryMs,
		catalogReconciliationOptions,
	};
	const foundation = createAgentServiceFoundation({
		services,
		owned: foundationDisposables,
		logService,
		productService,
		rootConfigResource,
		providerConfigurations,
		transientProxyConfiguration: false,
		proxyResolver,
		fetchFn,
	});
	registerAgentHostCoreServices(services, {
		storageResource,
		rootConfigResource,
		orchestratorDatabase,
		fetchFn,
		gitHubServiceOptions: foundation.gitHubServiceOptions,
		copilotApiService,
		copilotUtilityModelService,
		hostLaunchKind,
	});
	services.set(IAgentHostFileMonitorService, effectiveFileMonitorService);
	services.set(IAgentSdkDownloader, new class extends mock<IAgentSdkDownloader>() { }());
	services.set(IClaudeAgentSdkService, claudeSdkService ?? new class extends mock<IClaudeAgentSdkService>() { }());
	services.set(IAgentEditAttributionService, new NullAgentEditAttributionService());
	services.set(IAgentHostOTelService, NullAgentHostOTelService);
	// Automation startup cleanup touches the plugin directory, so back it with a provider even when callers pass a bare file service.
	const pluginDataPath = URI.from({ scheme: 'agent-host-test-plugins', path: '/agentHostTestData' });
	if (!fileService.hasProvider(pluginDataPath)) {
		foundationDisposables.add(fileService.registerProvider(pluginDataPath.scheme, foundationDisposables.add(new InMemoryFileSystemProvider())));
	}
	services.set(IAgentPluginManager, new AgentPluginManager(pluginDataPath, fileService, logService));
	services.set(INativeEnvironmentService, upcastPartial<INativeEnvironmentService>({ userHome: URI.file('/home') }));
	if (startupPerformance) {
		services.set(IAgentHostStartupPerformance, startupPerformance);
	}
	services.set(IAgentHostWorktreeIsolation, worktreeIsolation.service);
	services.set(IByokLmBridgeRegistry, new NullByokLmBridgeRegistry());
	services.set(IAgentHostClientCommandsRegistry, new AgentHostClientCommandsRegistry(false));
	services.set(IAgentHostUtilityModelService, new SyncDescriptor(AgentHostUtilityModelService, [true]));
	const instantiationService = new InstantiationService(services, /*strict*/ true);
	const gitHubService = instantiationService.invokeFunction(accessor => accessor.get(IAgentHostGitHubService));
	const utilityModelService = instantiationService.invokeFunction(accessor => accessor.get(IAgentHostUtilityModelService));
	services.set(IAgentHostSessionTitleController, foundationDisposables.add(instantiationService.createInstance(AgentHostSessionTitleController, foundation.stateManager, {
		sessionDataService,
		queueCatalogSync: (session, metadataOverrides) => foundation.callbackAdapter.value.queueCatalogSync(session, metadataOverrides),
		persistMetadata: (resource, values) => foundation.callbackAdapter.value.persistMetadata(resource, values),
		readNormalizedChat: (session, chat) => foundation.callbackAdapter.value.readNormalizedChat(session, chat),
		persistSurfacedSessionTitle: (session, title) => foundation.callbackAdapter.value.persistSurfacedSessionTitle(session, title),
		getGitHubToken: () => {
			const resource = foundation.gitHubEndpointService.getRepoResource();
			return foundation.authenticationService.getAuthToken({ resource: resource.resource, scopes: resource.scopes_supported });
		},
		getGitHubHost: () => foundation.gitHubEndpointService.getEnterpriseHost() ?? 'github.com',
		gitHubService,
		utilityModelService,
		getInitialTitleGenerationStrategy: () => initialTitleGenerationStrategy,
	})));
	const localTurns = new AgentHostLocalTurns(instantiationService.invokeFunction(accessor => accessor.get(IAgentHostSessionStateStore)).chatRows, logService);
	services.set(IAgentHostLocalTurns, localTurns);
	const composition = instantiationService.invokeFunction(accessor => createAgentServiceComposition(
		options,
		accessor,
		instantiationService,
		services,
		logService,
		sessionDataService,
		foundation,
		localTurns,
		fileMonitorService
			? [clientConnectionService, instantiationService, foundationDisposables]
			: [effectiveFileMonitorService, clientConnectionService, instantiationService, foundationDisposables],
	));
	try {
		services.set(IAgentService, composition.agentService);
		composition.setContributions(instantiationService.invokeFunction(accessor => activateAgentHostContributions(accessor, instantiationService)));
		compositions.set(composition.agentService, composition);
		const managedSettingsService = instantiationService.invokeFunction(accessor => accessor.get(IAgentHostManagedSettingsService));
		foundationDisposables.add(managedSettingsService.setSource(async () => ({ deniedHarnesses: new Set() })));
		managedSettingsServices.set(composition.agentService, managedSettingsService);
		chatPersistenceServices.set(composition.agentService, instantiationService.invokeFunction(accessor => accessor.get(IAgentHostPeerChatPersistenceService)));
		catalogDatabases.set(composition.agentService, instantiationService.invokeFunction(accessor => accessor.get(IAgentHostDatabase)));
		sessionStateStores.set(composition.agentService, instantiationService.invokeFunction(accessor => accessor.get(IAgentHostSessionStateStore)));
		worktreeCleanupServices.set(composition.agentService, instantiationService.invokeFunction(accessor => accessor.get(IAgentHostWorktreeCleanupService)));
		gitStateServices.set(composition.agentService, instantiationService.invokeFunction(accessor => accessor.get(IAgentHostGitStateService)));
		worktreeIsolations.set(composition.agentService, worktreeIsolation);
		return composition.agentService;
	} catch (error) {
		composition.agentService.dispose();
		throw error;
	}
}

/** The Next Action Prediction coordinator of a test that exercises none: the built-in chat contributions need one. */
export const nullNextActionPrediction = upcastPartial<AgentServiceNextActionPrediction>({ onDidChange: Event.None, report: () => { }, updateInput: () => { }, attribute: () => { }, restoreKept: async () => { } });
