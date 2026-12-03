/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore, type IDisposable } from '../../../base/common/lifecycle.js';
import type { Event } from '../../../base/common/event.js';
import type { IObservable } from '../../../base/common/observable.js';
import { joinPath } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { Schemas } from '../../../base/common/network.js';
import { INativeEnvironmentService } from '../../environment/common/environment.js';
import { IFileService } from '../../files/common/files.js';
import { FileService } from '../../files/common/fileService.js';
import { DiskFileSystemProvider } from '../../files/node/diskFileSystemProvider.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { InstantiationService } from '../../instantiation/common/instantiationService.js';
import { ILoggerService, ILogService } from '../../log/common/log.js';
import { IProductService } from '../../product/common/productService.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { IAgentService } from '../common/agentService.js';
import { IAgentHostSessionStateStore } from '../common/agentHostSessionStateStore.js';
import { ISessionDataService } from '../common/sessionDataService.js';
import type { IAgent } from '../common/agent.js';
import { AgentHostActiveAgentTitleGenerationConfigKey, AgentHostDeferredTitleGenerationConfigKey, AgentHostTitleGenerationConfigKey, platformRootSchema } from '../common/agentHostSchema.js';
import { resolveTitleGenerationStrategy } from '../common/titleGenerationConfiguration.js';
import { createAgentHostTelemetryService } from './agentHostTelemetryService.js';
import { AgentService, IAgentServiceOptions } from './agentService.js';
import { createAgentServiceComposition } from './agentServiceComposition.js';
import { activateAgentHostContributions } from './agentHostContributions.js';
import { createAgentServiceFoundation } from './agentServiceFoundation.js';
import { registerAgentHostCoreServices, registerAgentHostHostServices } from './agentHostServices.js';
import { StrictServiceCollection } from '../../instantiation/common/strictServiceCollection.js';
import { IAgentSdkDownloader, type IAgentSdkDownloadProgress } from './agentSdkDownloader.js';
import { IByokLmBridgeRegistry, NullByokLmBridgeRegistry } from './byokLmBridgeRegistry.js';
import { AgentHostClientCommandsRegistry, IAgentHostClientCommandsRegistry } from './agentHostClientCommandsRegistry.js';
import { registerPendingEditContentProvider } from './copilot/pendingEditContentStore.js';
import { SessionDataService } from './sessionDataService.js';
import { CompatibleAgentHostDatabase } from './compatibleAgentHostDatabase.js';
import { IAgentCustomizationSettingsRegistration } from '../common/agentCustomizationSettings.js';
import { AgentHostLaunchKind } from '../common/agentHostTelemetry.js';
import type { AgentHostStartupPhase } from '../common/agentHostProcessExit.js';
import { AgentHostClientConnectionService, IAgentHostClientConnectionService } from './agentHostClientConnectionService.js';
import { AgentHostSystemWakeService, IAgentHostSystemWakeService } from './agentHostSystemWakeService.js';
import { AgentHostMacAccessibilityTrustService, IAgentHostMacAccessibilityTrustService } from './agentHostMacAccessibilityTrustService.js';
import { AgentHostSessionTitleController, IAgentHostSessionTitleController } from './agentHostSessionTitleController.js';
import { AgentHostLocalTurns, IAgentHostLocalTurns } from './agentHostLocalTurns.js';
import { IAgentHostGitHubService } from './agentHostGitHubService.js';
import { IAgentHostUtilityModelService } from './agentHostUtilityModelService.js';
import { AgentHostStartupMarks, IAgentHostStartupPerformance } from './agentHostStartupPerformance.js';
import { AgentHostAuthenticationCache } from './agentHostAuthenticationCache.js';
import { resolveTunnelCommandLocation } from '../../remoteTunnel/node/codeTunnelCliProcess.js';

export interface ICreateAgentHostRuntimeOptions {
	readonly environmentService: INativeEnvironmentService;
	readonly productService: IProductService;
	readonly logService: ILogService;
	readonly loggerService: ILoggerService | undefined;
	readonly disableTelemetry?: boolean;
	readonly transientProxyConfiguration: boolean;
	readonly hostLaunchKind: AgentHostLaunchKind;
	readonly providerConfigurations: readonly IAgentCustomizationSettingsRegistration[];
	/**
	 * The utility-process host has a renderer bridge; standalone hosts use the
	 * unavailable variant but still register the same complete service graph.
	 */
	readonly byok: { readonly kind: 'renderer'; readonly bridgeRegistry: IByokLmBridgeRegistry } | { readonly kind: 'unavailable' };
	/** Windows whose commands extension processes may run; only the utility-process host has one. Omitted means unavailable. */
	readonly clientCommandsRegistry?: IAgentHostClientCommandsRegistry;
	/** Only the local utility-process host supports on-device models; omitted means unavailable. */
	readonly localModel?: { readonly kind: 'localUtilityProcess' } | { readonly kind: 'unavailable' };
	/** Called as startup reaches each phase, so a crash can be attributed to the phase it interrupted. */
	readonly onStartupPhase?: (phase: AgentHostStartupPhase) => void;
}

export interface IAgentHostRuntime extends IDisposable {
	readonly instantiationService: IInstantiationService;
	readonly agentService: AgentService;
	readonly agents: IObservable<readonly IAgent[]>;
	readonly onDidStartTurn: Event<string>;
	readonly sdkDownloadProgress: Event<IAgentSdkDownloadProgress>;
}

class AgentHostRuntime extends Disposable implements IAgentHostRuntime {
	readonly instantiationService: IInstantiationService;
	readonly agentService: AgentService;
	readonly agents: IObservable<readonly IAgent[]>;
	readonly onDidStartTurn: Event<string>;
	readonly sdkDownloadProgress: Event<IAgentSdkDownloadProgress>;

	constructor(
		runtime: Omit<IAgentHostRuntime, 'dispose'>,
		infrastructure: DisposableStore,
	) {
		super();
		this.instantiationService = runtime.instantiationService;
		this.agentService = runtime.agentService;
		this.agents = runtime.agents;
		this.onDidStartTurn = runtime.onDidStartTurn;
		this.sdkDownloadProgress = runtime.sdkDownloadProgress;
		this._register(runtime.agentService);
		this._register(runtime.instantiationService);
		this._register(infrastructure);
	}
}

/**
 * Creates the complete Agent Host runtime.
 *
 * Add services directly to this bootstrap only when they require runtime or
 * environment values, asynchronous construction, an entry-point-selected
 * implementation, or must exist before the instantiation service. Shared
 * synchronous services belong in `agentHostServices.ts`; callback-bound roots
 * belong in {@link createAgentServiceComposition}; process listeners,
 * transports, providers, and schedulers belong in the activating entry point.
 */
export async function createAgentHostRuntime(options: ICreateAgentHostRuntimeOptions): Promise<IAgentHostRuntime> {
	const startup = new AgentHostStartupMarks();
	startup.mark('bootstrapStart');
	const { environmentService, productService, logService, loggerService } = options;
	const infrastructure = new DisposableStore();
	let instantiationService: InstantiationService | undefined;
	let agentService: AgentService | undefined;
	try {
		const fileService = infrastructure.add(new FileService(logService));
		infrastructure.add(fileService.registerProvider(Schemas.file, infrastructure.add(new DiskFileSystemProvider(logService))));
		infrastructure.add(registerPendingEditContentProvider(fileService));
		const orchestratorDatabase = infrastructure.add(new CompatibleAgentHostDatabase(
			joinPath(environmentService.appSettingsHome, 'globalStorage', 'agent-host.db').fsPath,
		));
		options.onStartupPhase?.('database');
		await orchestratorDatabase.initialize();
		const sessionDataService = new SessionDataService(URI.file(environmentService.userDataPath), fileService, logService, undefined, orchestratorDatabase.identity);
		const services = new StrictServiceCollection(
			[INativeEnvironmentService, environmentService],
			[ILogService, logService],
			[IFileService, fileService],
			[ISessionDataService, sessionDataService],
			[IProductService, productService],
		);
		services.set(IAgentHostClientConnectionService, infrastructure.add(new AgentHostClientConnectionService()));
		services.set(IAgentHostSystemWakeService, infrastructure.add(new AgentHostSystemWakeService(logService)));
		services.set(IAgentHostMacAccessibilityTrustService, new AgentHostMacAccessibilityTrustService());
		const agentServiceOptions: IAgentServiceOptions = {
			rootConfigResource: joinPath(environmentService.appSettingsHome, 'globalStorage', 'agent-host-config.json'),
			providerConfigurations: options.providerConfigurations,
			hostLaunchKind: options.hostLaunchKind,
			storageResource: joinPath(environmentService.appSettingsHome, 'globalStorage', 'agent-host-storage.json'),
			debugLogsEnvironment: {
				logsHome: environmentService.logsHome,
				tmpDir: environmentService.tmpDir,
			},
		};
		const foundation = createAgentServiceFoundation({
			services,
			owned: infrastructure,
			logService,
			productService,
			rootConfigResource: agentServiceOptions.rootConfigResource,
			providerConfigurations: agentServiceOptions.providerConfigurations,
			transientProxyConfiguration: options.transientProxyConfiguration,
			authenticationCache: new AgentHostAuthenticationCache(
				process.env['VSCODE_AGENT_HOST_CLI'] ?? (environmentService.isBuilt && productService.tunnelApplicationName
					? resolveTunnelCommandLocation(environmentService.appRoot, process.platform, productService.tunnelApplicationName, !!productService.win32VersionedUpdate)
					: undefined),
				agentServiceOptions.rootConfigResource!.fsPath,
			),
		});
		const { fetchFn } = foundation;
		startup.mark('configuration', { since: 'bootstrapStart' });
		options.onStartupPhase?.('telemetry');
		const telemetryService = await createAgentHostTelemetryService({
			environmentService,
			productService,
			fileService,
			loggerService,
			logService,
			disposables: infrastructure,
			disableTelemetry: options.disableTelemetry,
			fetchFn,
			requestService: foundation.requestService,
		});
		startup.mark('telemetry', { since: 'configuration' });
		options.onStartupPhase?.('services');
		services.set(ITelemetryService, telemetryService);
		const byokBridgeRegistry = options.byok.kind === 'renderer' ? options.byok.bridgeRegistry : new NullByokLmBridgeRegistry();
		services.set(IByokLmBridgeRegistry, byokBridgeRegistry);
		services.set(IAgentHostClientCommandsRegistry, options.clientCommandsRegistry ?? new AgentHostClientCommandsRegistry(false));
		registerAgentHostCoreServices(services, {
			storageResource: agentServiceOptions.storageResource,
			rootConfigResource: agentServiceOptions.rootConfigResource,
			orchestratorDatabase,
			fetchFn,
			gitHubServiceOptions: foundation.gitHubServiceOptions,
			hostLaunchKind: options.hostLaunchKind,
			startupMarks: startup,
		});
		registerAgentHostHostServices(services, {
			userDataPath: URI.file(environmentService.userDataPath),
			fetchFn,
			byok: options.byok,
			localModel: options.localModel,
		});
		instantiationService = new InstantiationService(services, /*strict*/ true);
		const gitHubService = instantiationService.invokeFunction(accessor => accessor.get(IAgentHostGitHubService));
		const utilityModelService = instantiationService.invokeFunction(accessor => accessor.get(IAgentHostUtilityModelService));
		const sessionStateStore = instantiationService.invokeFunction(accessor => accessor.get(IAgentHostSessionStateStore));
		services.set(IAgentHostSessionTitleController, infrastructure.add(instantiationService.createInstance(AgentHostSessionTitleController, foundation.stateManager, {
			sessionDataService,
			queueCatalogSync: (session, metadataOverrides) => foundation.callbackAdapter.value.queueCatalogSync(session, metadataOverrides),
			persistMetadata: (resource, values) => foundation.callbackAdapter.value.persistMetadata(resource, values),
			readNormalizedChat: (session, chat) => foundation.callbackAdapter.value.readNormalizedChat(session, chat),
			readSessionValues: (session, keys) => sessionStateStore.readWithoutImport(session, keys),
			persistSurfacedSessionTitle: (session, title) => foundation.callbackAdapter.value.persistSurfacedSessionTitle(session, title),
			getGitHubToken: (session, chat, source) => {
				const resource = foundation.gitHubEndpointService.getRepoResource();
				return foundation.authenticationService.getAuthToken({ resource: resource.resource, scopes: resource.scopes_supported, session: chat ?? session }, source);
			},
			getGitHubHost: () => foundation.gitHubEndpointService.getEnterpriseHost() ?? 'github.com',
			gitHubService,
			utilityModelService,
			getInitialTitleGenerationStrategy: () => {
				const configurationService = foundation.configurationService;
				return resolveTitleGenerationStrategy(
					configurationService.getRootValue(platformRootSchema, AgentHostTitleGenerationConfigKey),
					configurationService.getRootValue(platformRootSchema, AgentHostDeferredTitleGenerationConfigKey),
					configurationService.getRootValue(platformRootSchema, AgentHostActiveAgentTitleGenerationConfigKey),
				);
			},
		})));
		const localTurns = new AgentHostLocalTurns(instantiationService.invokeFunction(accessor => accessor.get(IAgentHostSessionStateStore)).chatRows, logService);
		services.set(IAgentHostLocalTurns, localTurns);
		const agentServiceComposition = instantiationService.invokeFunction(accessor => createAgentServiceComposition(
			agentServiceOptions,
			accessor,
			instantiationService!,
			services,
			logService,
			sessionDataService,
			foundation,
			localTurns,
		));
		agentService = agentServiceComposition.agentService;
		services.set(IAgentService, agentService);
		agentServiceComposition.setContributions(instantiationService.invokeFunction(accessor => activateAgentHostContributions(accessor, instantiationService!)));
		void agentServiceComposition.artifactRuntime.integrations.initialize().catch(error => logService.error('[ArtifactIntegrations] Failed to restore artifact automations', error));

		const agentSdkDownloader = instantiationService.invokeFunction(accessor => accessor.get(IAgentSdkDownloader));
		const startupPerformance = instantiationService.invokeFunction(accessor => accessor.get(IAgentHostStartupPerformance));
		startup.mark('services', { since: 'telemetry' });
		startupPerformance.mark('bootstrap', { since: 'processStart' });

		return new AgentHostRuntime({
			instantiationService,
			agentService,
			agents: agentServiceComposition.agents,
			onDidStartTurn: agentServiceComposition.onDidStartTurn,
			sdkDownloadProgress: agentSdkDownloader.onDidDownloadProgress,
		}, infrastructure);
	} catch (error) {
		agentService?.dispose();
		instantiationService?.dispose();
		infrastructure.dispose();
		throw error;
	}
}
