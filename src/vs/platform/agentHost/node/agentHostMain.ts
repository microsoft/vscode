/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise } from '../../../base/common/async.js';
import { ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { Server as ChildProcessServer } from '../../../base/parts/ipc/node/ipc.cp.js';
import { Server as UtilityProcessServer } from '../../../base/parts/ipc/node/ipc.mp.js';
import { isUtilityProcess } from '../../../base/parts/sandbox/node/electronTypes.js';
import { Emitter, type Event } from '../../../base/common/event.js';
import { DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { autorun } from '../../../base/common/observable.js';
import { isWindows } from '../../../base/common/platform.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { timingSafeTokenEqual } from '../../../base/node/crypto.js';
import * as os from 'os';
import { writeSync } from 'fs';
import { getHeapStatistics } from 'node:v8';
import * as inspector from 'inspector';
import { AgentHostClaudeAgentEnabledEnvVar, AgentHostCodexAgentCodexHomeEnvVar, AgentHostCodexAgentEnabledEnvVar, AgentHostIpcChannels, AgentHostMainProcessConnectionContext, IAgentHostInspectInfo, IAgentHostSocketInfo, IConnectionTrackerService, isAgentEnabled } from '../common/agentService.js';
import { AgentHostCodexEnabledConfigKey, platformRootSchema } from '../common/agentHostSchema.js';
import { AGENT_HOST_ENDPOINT_REGISTRY_SCHEMA_VERSION, IAgentHostEndpointMetadata } from '../common/agentHostEndpointRegistry.js';
import { PROTOCOL_VERSION } from '../common/state/protocol/version/registry.js';
import { AgentModelRefreshScheduler, MODEL_REFRESH_INTERVAL_MS } from './agentModelRefreshScheduler.js';
import { AgentService } from './agentService.js';
import { AgentHostStateManager, IAgentHostStateManager } from './agentHostStateManager.js';
import { IAgentConfigurationService, seedMultipleChatProvidersFromEnvironment } from './agentConfigurationService.js';
import { IAgentHostCompletions } from './agentHostCompletions.js';
import { IAgentHostClientConnectionService } from './agentHostClientConnectionService.js';
import { CopilotAgent } from './copilot/copilotAgent.js';
import { ClaudeAgent } from './claude/claudeAgent.js';
import { ClaudeSdkPackage } from './claude/claudeAgentSdkService.js';
import { CodexAgent } from './codex/codexAgent.js';
import { CodexSdkPackage } from './codex/codexSdk.js';
import { createCodexProviderConfiguration } from './codex/codexProviderConfiguration.js';
import { ByokLmBridgeRegistry } from './byokLmBridgeRegistry.js';
import { AgentHostClientCommandsRegistry } from './agentHostClientCommandsRegistry.js';
import { AGENT_HOST_CLIENT_COMMANDS_CHANNEL, createAgentHostClientCommandsConnection } from '../common/agentHostClientCommandsChannel.js';
import { IAgentHostProxyResolver } from './agentHostProxyResolver.js';
import { IAgentSdkDownloader, type IAgentSdkDownloadProgress } from './agentSdkDownloader.js';
import { IAgentHostProviderService } from './agentHostProviderService.js';
import { ProtocolServerHandler, type IProtocolServerGitHubEnvironment } from './protocolServerHandler.js';
import { formatMissionControlEnvironmentName, getMissionControlEnvironmentName, MissionControlHost } from './missionControl/missionControlHost.js';
import { MissionControlClientRegistration } from './missionControl/missionControlClientRegistration.js';
import { AgentHostDevTunnelSharing } from './agentHostDevTunnelSharing.js';
import { WebSocketProtocolServer } from './webSocketTransport.js';
import { MessagePortProtocolServer } from './messagePortProtocolServer.js';
import { AgentHostAutomationOnlyRegistryMarker, cleanupLocalAgentHostEndpointMetadataSync, cleanupLocalAgentHostEndpointSocketSync, createLocalAgentHostEndpointMetadata, prepareLocalAgentHostEndpointSocketDirectory, publishLocalAgentHostEndpointMetadata, registerAgentHostYieldRoute, setAgentHostAutomationOnly, startLocalAgentHostEndpointRefresh, type ILocalAgentHostEndpointMetadata } from './localAgentHostMetadata.js';
import { AgentHostManagementService } from './agentHostManagementService.js';
import { NativeEnvironmentService } from '../../environment/node/environmentService.js';
import { parseArgs, OPTIONS } from '../../environment/node/argv.js';
import { getLogLevel, ILogService, isDevConsoleLogForwardingEnabled, registerDevConsoleLogForwarder } from '../../log/common/log.js';
import { LogService } from '../../log/common/logService.js';
import { LoggerService } from '../../log/node/loggerService.js';
import { LoggerChannel } from '../../log/common/logIpc.js';
import { OtlpEmitterLogger, OtlpLogEmitter } from '../common/otlp/otlpLogEmitter.js';
import { DefaultURITransformer } from '../../../base/common/uriIpc.js';
import product from '../../product/common/product.js';
import { IProductService } from '../../product/common/productService.js';
import { localize } from '../../../nls.js';
import { IFileService } from '../../files/common/files.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { createAgentHostRuntime, type IAgentHostRuntime } from './agentHostBootstrap.js';
import { AgentHostKeepAwake } from './agentHostKeepAwake.js';
import { AgentHostPowerSaveBlocker } from './agentHostPowerSaveBlocker.js';
import { toAgentHostPowerSaveBlockerMessage } from '../common/agentHostPowerSaveBlocker.js';
import { BANG_COMMAND_PREFIX } from './agentHostBangCommand.js';
import { AgentHostClientFileSystemProvider } from '../common/agentHostClientFileSystemProvider.js';
import { AGENT_CLIENT_SCHEME } from '../common/agentClientUri.js';
import { localProcessPathStyle } from '../common/agentHostPathStyle.js';
import { AGENT_HOST_CLIENT_BYOK_LM_CHANNEL, createAgentHostClientByokLmConnection } from '../common/agentHostClientByokLmChannel.js';
import { AGENT_HOST_CLIENT_PROXY_CHANNEL, createAgentHostClientProxyConnection } from '../common/agentHostClientProxyChannel.js';
import { dirname, join } from '../../../base/common/path.js';
import { FileAccess } from '../../../base/common/network.js';
import ErrorTelemetry from '../../telemetry/node/errorTelemetry.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { AgentHostLaunchKind, AgentHostLaunchKindEnvVar, readAgentHostLaunchKind } from '../common/agentHostTelemetry.js';
import { arcDiffTreatment } from '../../telemetry/common/arcDiffExperiment.js';
import { markNodeCompileCacheReady } from '../../../base/node/nodeCompileCache.js';
import { AgentHostReplacedExitCode, AgentHostRestartRequestedExitCode, AgentHostStartupPhase, formatAgentHostExit, formatAgentHostStartupFailure, formatAgentHostStartupPhase, identifyAgentHostExitCaller, toAgentHostHeartbeatMessage } from '../common/agentHostProcessExit.js';
import { AgentHostExitHeartbeat } from './agentHostExitHeartbeat.js';

// Entry point for the agent host utility process.
// Sets up IPC, logging, and registers agent providers (Copilot).
// When VSCODE_AGENT_HOST_PORT or VSCODE_AGENT_HOST_SOCKET_PATH env vars
// are set, also starts a WebSocket server for external clients.

/**
 * The parent port of an agent host launched as an Electron utility process.
 * Only the Electron starter launches the host that way, and it collects exit
 * diagnostics from startup phases and heartbeats.
 */
const diagnosticsParentPort = isUtilityProcess(process) ? process.parentPort : undefined;

installExitDiagnostics();
markStartupPhase('main');

void startAgentHost().catch(err => {
	console.error(err);
	writeStderrSync(formatAgentHostStartupFailure(err));
	process.exit(1);
});

/**
 * Reports how the process exits so the parent can distinguish orderly exits
 * from crashes and external termination. Node runs `exit` listeners only for
 * `process.exit()` and a drained event loop.
 */
function installExitDiagnostics(): void {
	let exitCaller: string | undefined;
	const exit = process.exit;
	const recordingExit = (code?: number | string | null): never => {
		if (exitCaller === undefined) {
			const callSite: { stack?: string } = {};
			Error.captureStackTrace(callSite, recordingExit);
			exitCaller = identifyAgentHostExitCaller(callSite.stack, dirname(FileAccess.asFileUri('').fsPath));
		}
		return exit(code);
	};
	process.exit = recordingExit;
	process.once('exit', () => writeStderrSync(formatAgentHostExit(exitCaller === undefined ? 'eventLoopDrained' : 'processExit', exitCaller)));
}

/**
 * Reports a startup phase synchronously on stderr, so the parent learns how far
 * startup got even if the process then crashes before IPC is ready.
 */
function markStartupPhase(phase: AgentHostStartupPhase): void {
	if (diagnosticsParentPort) {
		writeStderrSync(formatAgentHostStartupPhase(phase));
	}
}

/** Writes to stderr before the process exits. */
function writeStderrSync(text: string): void {
	try {
		// Node discards asynchronous work in `exit` handlers, and stderr pipes are asynchronous on POSIX.
		// eslint-disable-next-line local/code-no-sync-fs
		writeSync(2, text);
	} catch {
		process.stderr.write(text);
	}
}

async function startAgentHost(): Promise<void> {
	const utilityProcessServer = isUtilityProcess(process) ? new UtilityProcessServer() : undefined;

	const disposables = new DisposableStore();
	const protocolIngressDisposables = disposables.add(new DisposableStore());
	const protocolHandlers: ProtocolServerHandler[] = [];
	const errorTelemetry = disposables.add(new MutableDisposable<ErrorTelemetry>());

	// Services
	const productService: IProductService = { _serviceBrand: undefined, ...product };
	const environmentService = new NativeEnvironmentService(parseArgs(process.argv, OPTIONS), productService);
	const loggerService = new LoggerService(getLogLevel(environmentService), environmentService.logsHome);
	// Non-protocol management and logging IPC remain separate from the AHP data plane.
	const loggerChannel = new LoggerChannel(loggerService, () => DefaultURITransformer);
	utilityProcessServer?.registerChannel(AgentHostIpcChannels.Logger, loggerChannel);
	const logger = loggerService.createLogger('agenthost', { name: localize('agentHost', "Agent Host") });
	// OTLP log fan-out: any consumer that subscribes to the host's
	// `ahp-otlp://logs/{level}` channel will receive every log record this
	// `ILogService` produces, in addition to the regular file logger. The
	// emitter is created here so it can be shared by every protocol
	// handler instantiated below.
	const otlpLogEmitter = disposables.add(new OtlpLogEmitter());
	const otlpLogger = disposables.add(new OtlpEmitterLogger(otlpLogEmitter));
	const logService = new LogService(logger, [otlpLogger]);
	if (!environmentService.isBuilt && isDevConsoleLogForwardingEnabled) {
		disposables.add(registerDevConsoleLogForwarder(logService));
	}
	logService.info('Agent Host process started successfully');

	// Create the real service implementation that lives in this process
	let runtime!: IAgentHostRuntime;
	let agentService: AgentService;
	let instantiationService!: IInstantiationService;
	let fileService!: IFileService;
	let stateManager!: AgentHostStateManager;
	let completionTriggerCharacters!: readonly string[];
	// Hoisted out of the `try` below so the protocol handlers (constructed
	// after the block) can forward agent-SDK download progress to clients.
	let sdkDownloadProgress: Event<IAgentSdkDownloadProgress> | undefined;
	let byokLmBridgeRegistry: ByokLmBridgeRegistry;
	const clientCommandsRegistry = new AgentHostClientCommandsRegistry(!!utilityProcessServer);
	let proxyResolver!: IAgentHostProxyResolver;
	const hostLaunchKind = readAgentHostLaunchKind(process.env[AgentHostLaunchKindEnvVar]);
	try {
		byokLmBridgeRegistry = new ByokLmBridgeRegistry();
		runtime = await createAgentHostRuntime({
			environmentService,
			productService,
			logService,
			loggerService,
			transientProxyConfiguration: true,
			hostLaunchKind,
			providerConfigurations: [createCodexProviderConfiguration(environmentService.userHome, process.env[AgentHostCodexAgentCodexHomeEnvVar])],
			byok: { kind: 'renderer', bridgeRegistry: byokLmBridgeRegistry },
			clientCommandsRegistry,
			// On-device models run only in this local utility-process host, never in agentHostServerMain.
			localModel: { kind: 'localUtilityProcess' },
			onStartupPhase: markStartupPhase,
		});
		disposables.add(runtime);
		agentService = runtime.agentService;
		instantiationService = runtime.instantiationService;
		const acquirePowerSaveBlocker = diagnosticsParentPort
			? (allowOnBattery: boolean) => {
				diagnosticsParentPort.postMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery }));
				return toDisposable(() => diagnosticsParentPort.postMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'release' })));
			}
			: (allowOnBattery: boolean) => new AgentHostPowerSaveBlocker(allowOnBattery, logService);
		disposables.add(instantiationService.createInstance(AgentHostKeepAwake, acquirePowerSaveBlocker));
		const runtimeServices = instantiationService.invokeFunction(accessor => ({
			configurationService: accessor.get(IAgentConfigurationService),
			fileService: accessor.get(IFileService),
			proxyResolver: accessor.get(IAgentHostProxyResolver),
			telemetryService: accessor.get(ITelemetryService),
			agentSdkDownloader: accessor.get(IAgentSdkDownloader),
			providerService: accessor.get(IAgentHostProviderService),
			stateManager: accessor.get(IAgentHostStateManager),
			completions: accessor.get(IAgentHostCompletions),
			clientConnections: accessor.get(IAgentHostClientConnectionService),
		}));
		const agentConfigurationService = runtimeServices.configurationService;
		if (hostLaunchKind === AgentHostLaunchKind.VSCodeMainProcess) {
			agentConfigurationService.publishRootTransientValues?.({ [arcDiffTreatment]: undefined });
		}
		// The starter forwards the multiple-chat-providers setting when it is on: seeded before the first handshake, so the
		// first `initialize` advertises the capability and the client needn't re-initialize. The client's mirror of the
		// setting stays authoritative afterwards; with the setting off nothing is forwarded and nothing changes.
		seedMultipleChatProvidersFromEnvironment(agentConfigurationService, process.env);
		fileService = runtimeServices.fileService;
		proxyResolver = runtimeServices.proxyResolver;
		stateManager = runtimeServices.stateManager;
		errorTelemetry.value = new ErrorTelemetry(runtimeServices.telemetryService);
		const agentSdkDownloader = runtimeServices.agentSdkDownloader;
		const providerService = runtimeServices.providerService;
		sdkDownloadProgress = runtime.sdkDownloadProgress;
		if (diagnosticsParentPort) {
			const parentPort = diagnosticsParentPort;
			const clientConnections = runtimeServices.clientConnections;
			disposables.add(new AgentHostExitHeartbeat({
				onDidEmitEnvelope: stateManager.onDidEmitEnvelope,
				get activeTurnCount() { return stateManager.activeTurnCount; },
				get loadedSessionCount() { return stateManager.loadedSessionCount; },
				get connectedClientCount() { return clientConnections.getConnectedClientCount(); },
				getRunningToolCalls: () => stateManager.getRunningToolCalls(),
			}, heartbeat => parentPort.postMessage(toAgentHostHeartbeatMessage(heartbeat)), { heapLimitBytes: getHeapStatistics().heap_size_limit }));
		}
		markStartupPhase('providers');
		providerService.registerProvider(instantiationService.createInstance(CopilotAgent, hostLaunchKind === AgentHostLaunchKind.VSCodeMainProcess));
		// Claude and Codex providers are gated on two things:
		//  1. The user-facing enable toggle (`chat.agentHost.<x>Agent.enabled`,
		//     forwarded as an env var by the starters). Claude defaults to on.
		//     Codex defaults to on outside Stable and off in Stable; if a starter
		//     does not forward its resolved value, the host fallback is off.
		//  2. The SDK being reachable. Claude is a devDependency of this repo
		//     so the bare-import path in `ClaudeAgentSdkService._loadSdk`
		//     always succeeds in dev; in built products the SDK ships via
		//     `product.agentSdks.claude` and the downloader handles it. Codex
		//     is likewise a devDependency, so `CodexAgent._resolveSdkRoot`
		//     resolves it from `node_modules` in dev; built products use the
		//     env-var override or a `product.agentSdks.codex` entry.
		// If either gate fails, the provider is not registered and never appears
		// in the agent picker (matches the pre-CDN UX exactly).
		if (isAgentEnabled(process.env[AgentHostClaudeAgentEnabledEnvVar], true) && (!environmentService.isBuilt || agentSdkDownloader.isAvailable(ClaudeSdkPackage))) {
			providerService.registerProvider(instantiationService.createInstance(ClaudeAgent));
		}
		// Codex registration is one-way (register-on-enable): the env-var toggle
		// or the renderer-forwarded `codexAgentEnabled` root config enables it.
		// Disabling requires an agent host restart.
		if (!environmentService.isBuilt || agentSdkDownloader.isAvailable(CodexSdkPackage)) {
			let codexRegistered = false;
			const registerCodexIfEnabled = () => {
				if (codexRegistered) {
					return;
				}
				const enabledByEnv = isAgentEnabled(process.env[AgentHostCodexAgentEnabledEnvVar], false);
				const enabledByRootConfig = agentConfigurationService.getRootValue(platformRootSchema, AgentHostCodexEnabledConfigKey) === true;
				if (enabledByEnv || enabledByRootConfig) {
					codexRegistered = true;
					providerService.registerProvider(instantiationService.createInstance(CodexAgent));
				}
			};
			registerCodexIfEnabled();
			disposables.add(agentConfigurationService.onDidRootConfigChange(registerCodexIfEnabled));
		}
		completionTriggerCharacters = runtimeServices.completions.triggerCharacters;
	} catch (err) {
		logService.error('Failed to create AgentService', err);
		disposables.dispose();
		throw err;
	}

	// Keep every provider's model catalog fresh. Provider-owned refresh
	// triggers (authentication, transport flips, client restarts) are all
	// edge-based, so this periodic tick is the only thing that notices a model
	// added service-side while the host stays up. Owned here, at process
	// lifetime, rather than inside `AgentHostService`: a service that arms a
	// recurring timer in its constructor is one that no faked-timer unit test
	// can ever drain.
	disposables.add(instantiationService.createInstance(AgentModelRefreshScheduler, runtime.agents, runtime.onDidStartTurn, MODEL_REFRESH_INTERVAL_MS));

	// Surface agent-SDK download progress to clients as generic `progress`
	// notifications. The downloader fires process-global frames keyed by package
	// id; the agent service surfaces frames requested by a waiting session or
	// another user-initiated flow, routed through the state manager so both the
	// local (IPC) and any external (WebSocket) renderer receive them via the same
	// path as session updates.
	if (sdkDownloadProgress) {
		disposables.add(sdkDownloadProgress(p => agentService.emitDownloadProgress(
			p.packageId,
			p.displayName,
			p.receivedBytes,
			p.totalBytes,
			p.phase === 'completed' || p.phase === 'failed',
			p.explicitlyRequested,
		)));
	}

	// The child-process IPC handshake must wait until runtime initialization can no longer delay channel registration.
	markStartupPhase('ipc');
	const server = utilityProcessServer ?? new ChildProcessServer(AgentHostIpcChannels.AgentHost);

	// Retain the imperative bridge only for the child-process server consumers.
	// The utility-process MessagePort exposes Protocol and Management instead.
	if (!(server instanceof UtilityProcessServer)) {
		server.registerChannel(AgentHostIpcChannels.Logger, loggerChannel);
		const agentChannel = ProxyChannel.fromService(agentService, disposables);
		server.registerChannel(AgentHostIpcChannels.AgentHost, agentChannel);
	}

	// Single shared `vscode-agent-client` filesystem provider. Per-client
	// authorities are added by protocol handlers or the non-protocol reverse
	// bridges below.
	const clientFileSystemProvider = disposables.add(new AgentHostClientFileSystemProvider());
	disposables.add(fileService.registerProvider(AGENT_CLIENT_SCHEME, clientFileSystemProvider));

	// Expose dynamic bridge client count to the parent process via a non-protocol
	// management IPC channel.
	const connectionCountEmitter = disposables.add(new Emitter<number>());
	const githubEnvironmentRegisteredEmitter = disposables.add(new Emitter<boolean>());
	const scheduledWorkEmitter = disposables.add(new Emitter<boolean>());
	const githubEnvironmentPolicyWithdrawnEmitter = disposables.add(new Emitter<string>());
	let dynamicSocketInfo: IAgentHostSocketInfo | undefined;
	const configuredWebSocketServer = new DeferredPromise<AgentHostAutomationOnlyRegistryMarker | undefined>();
	const clientConnections = instantiationService.invokeFunction(accessor => accessor.get(IAgentHostClientConnectionService));
	const connectionTrackerService: IConnectionTrackerService = {
		onDidChangeConnectionCount: connectionCountEmitter.event,
		onDidChangeGitHubEnvironmentRegistered: githubEnvironmentRegisteredEmitter.event,
		onDidChangeScheduledWork: scheduledWorkEmitter.event,
		onDidWithdrawGitHubEnvironmentForPolicy: githubEnvironmentPolicyWithdrawnEmitter.event,
		onDidChangeRemoteDeviceCount: clientConnections.onDidChangeRemoteDeviceCount,
		getRemoteDeviceCount: async () => clientConnections.getRemoteDeviceCount(),
		waitForConfiguredWebSocketServer: async () => { await configuredWebSocketServer.p; },
		setAutomationOnly: automationOnly => setAgentHostAutomationOnly(configuredWebSocketServer.p, automationOnly),
		async startWebSocketServer(): Promise<IAgentHostSocketInfo> {
			if (protocolIngressDisposables.isDisposed) {
				throw new Error('Agent Host is shutting down.');
			}
			if (dynamicSocketInfo) {
				return dynamicSocketInfo;
			}

			const socketPath = isWindows
				? `\\\\.\\pipe\\vscode-agent-host-${generateUuid().replace(/-/g, '')}`
				: join(os.tmpdir(), `vscode-agent-host-${generateUuid().replace(/-/g, '')}.sock`);

			const wsServer = await WebSocketProtocolServer.create(
				{ socketPath },
				logService,
			);
			if (protocolIngressDisposables.isDisposed) {
				wsServer.dispose();
				throw new Error('Agent Host is shutting down.');
			}
			protocolIngressDisposables.add(wsServer);

			const protocolHandler = protocolIngressDisposables.add(instantiationService.createInstance(
				ProtocolServerHandler,
				agentService,
				stateManager,
				wsServer,
				{
					hostLaunchKind,
					environment: { pathStyle: localProcessPathStyle },
					defaultDirectory: URI.file(os.homedir()).toString(),
					completionTriggerCharacters,
					terminalCommandPrefix: BANG_COMMAND_PREFIX,
					otlpLogEmitter,
				},
				clientFileSystemProvider,
			));
			protocolHandlers.push(protocolHandler);
			protocolIngressDisposables.add(protocolHandler.onDidChangeConnectionCount(count => connectionCountEmitter.fire(count)));

			logService.info(`[AgentHost] Dynamic WebSocket server listening on ${socketPath}`);
			dynamicSocketInfo = { socketPath };
			return dynamicSocketInfo;
		},
		async getInspectInfo(tryEnable: boolean): Promise<IAgentHostInspectInfo | undefined> {
			let url = inspector.url();
			if (!url && tryEnable) {
				try {
					inspector.open(0, '127.0.0.1', false);
				} catch (err) {
					logService.error('[AgentHost] Failed to open inspector', err);
					return undefined;
				}
				url = inspector.url();
			}
			if (!url) {
				return undefined;
			}
			// Inspector URL looks like: ws://host:port/uuid (host may be IPv6 in brackets)
			try {
				const parsedUrl = new URL(url);
				if (parsedUrl.protocol !== 'ws:') {
					logService.warn(`[AgentHost] Unexpected inspector URL: ${url}`);
					return undefined;
				}

				const port = Number(parsedUrl.port);
				const auth = parsedUrl.pathname.replace(/^\/+/, '');
				if (!Number.isInteger(port) || !auth) {
					logService.warn(`[AgentHost] Unexpected inspector URL: ${url}`);
					return undefined;
				}

				const host = parsedUrl.hostname === '0.0.0.0'
					? '127.0.0.1'
					: parsedUrl.hostname === '::'
						? '::1'
						: parsedUrl.hostname;
				const devtoolsHost = host.includes(':') ? `[${host}]` : host;

				return {
					host,
					port,
					devtoolsUrl: `devtools://devtools/bundled/js_app.html?v8only=true&ws=${devtoolsHost}:${parsedUrl.port}/${auth}`,
				};
			} catch {
				logService.warn(`[AgentHost] Unexpected inspector URL: ${url}`);
				return undefined;
			}
		},
	};
	markStartupPhase('management');
	// On desktop, the application's windows own its Dev Tunnel and the sign-in it uses.
	const devTunnelSharing = server instanceof UtilityProcessServer
		? protocolIngressDisposables.add(new AgentHostDevTunnelSharing((): string | undefined => missionControl.environment.isEnabled ? missionControl.environment.accountId : undefined))
		: undefined;
	const missionControl = protocolIngressDisposables.add(instantiationService.createInstance(MissionControlHost, {
		hostLaunchKind,
		clientFileSystemProvider,
		trackProtocolHandler: handler => {
			protocolHandlers.push(handler);
			return toDisposable(() => {
				protocolHandlers.splice(protocolHandlers.indexOf(handler), 1);
				handler.dispose();
			});
		},
		devTunnel: devTunnelSharing,
	}));
	const management = instantiationService.createInstance(
		AgentHostManagementService,
		agentService,
		connectionTrackerService,
		async () => {
			try {
				await missionControl.environment.configure(undefined);
			} catch (error) {
				logService.error('[AgentHost] Failed to unregister Mission Control environment', error);
			}
			protocolIngressDisposables.dispose();
			await Promise.all(protocolHandlers.map(handler => handler.whenIdle()));
		},
	);
	management.setMissionControl(missionControl.environment);
	management.setDevTunnelSharing(devTunnelSharing);
	protocolIngressDisposables.add(missionControl.environment.onDidWithdrawForPolicy(reason => githubEnvironmentPolicyWithdrawnEmitter.fire(reason)));
	server.registerChannel(AgentHostIpcChannels.Management, ProxyChannel.fromService(management, disposables));
	if (!(server instanceof UtilityProcessServer)) {
		// No client of this channel watches the device count, so emissions must not accumulate before one listens.
		server.registerChannel(AgentHostIpcChannels.ConnectionTracker, ProxyChannel.fromService(connectionTrackerService, disposables, { unbufferedEvents: ['onDidChangeRemoteDeviceCount'] }));
		// The channel buffers events until the parent listens, so this reports the initial state too.
		disposables.add(autorun(reader => scheduledWorkEmitter.fire(agentService.hasScheduledAutomationWork.read(reader))));
	}

	if (server instanceof UtilityProcessServer) {
		const localDataPlaneDisposables = protocolIngressDisposables.add(new DisposableStore());
		const messagePortProtocolServer = localDataPlaneDisposables.add(new MessagePortProtocolServer<string>());
		// Shared config for the local data-plane protocol handlers (renderer
		// MessagePort + the external endpoint, which each get their own handler).
		const localProtocolHandlerConfig = {
			hostLaunchKind,
			environment: { pathStyle: localProcessPathStyle },
			defaultDirectory: URI.file(os.homedir()).toString(),
			completionTriggerCharacters,
			terminalCommandPrefix: BANG_COMMAND_PREFIX,
			otlpLogEmitter,
			allowExtensionMethods: false,
			allowCustomizationManagement: true,
		};
		try {
			// Handler for the renderer's MessagePort data plane.
			const messagePortProtocolHandler = localDataPlaneDisposables.add(instantiationService.createInstance(
				ProtocolServerHandler,
				agentService,
				stateManager,
				messagePortProtocolServer,
				localProtocolHandlerConfig,
				clientFileSystemProvider,
			));
			protocolHandlers.push(messagePortProtocolHandler);
			// Non-protocol reverse bridges remain on their existing IPC channels.
			// The renderer's MessagePortClient ctx is its clientId.
			const authorityRegistrations = new Map<unknown, IDisposable>();
			const registerConnection = (connection: (typeof server.connections)[number]) => {
				if (authorityRegistrations.has(connection)) {
					return;
				}
				const clientId = connection.ctx;
				// The main process serves no client channel: a lookup trying it first would wait for an IPC timeout.
				if (typeof clientId !== 'string' || !clientId || clientId === AgentHostMainProcessConnectionContext) {
					return;
				}
				const connectionStore = new DisposableStore();
				const getChannel = (channelName: string) => server.getChannel(channelName, c => c.ctx === clientId);
				const proxyConnection = createAgentHostClientProxyConnection(getChannel(AGENT_HOST_CLIENT_PROXY_CHANNEL));
				connectionStore.add(proxyResolver.register(clientId, proxyConnection));
				if (byokLmBridgeRegistry) {
					const byokLmConnection = createAgentHostClientByokLmConnection(getChannel(AGENT_HOST_CLIENT_BYOK_LM_CHANNEL));
					connectionStore.add(byokLmBridgeRegistry.register(clientId, byokLmConnection));
				}
				connectionStore.add(clientCommandsRegistry.register(clientId, createAgentHostClientCommandsConnection(getChannel(AGENT_HOST_CLIENT_COMMANDS_CHANNEL))));
				authorityRegistrations.set(connection, connectionStore);
			};
			localDataPlaneDisposables.add(server.onDidAddConnection(registerConnection));
			localDataPlaneDisposables.add(server.onDidRemoveConnection(connection => {
				if (typeof connection.ctx === 'string') {
					messagePortProtocolServer.closeClient(connection.ctx);
				}
				const reg = authorityRegistrations.get(connection);
				if (reg) {
					reg.dispose();
					authorityRegistrations.delete(connection);
				}
			}));
			localDataPlaneDisposables.add(toDisposable(() => {
				for (const registration of authorityRegistrations.values()) {
					registration.dispose();
				}
				authorityRegistrations.clear();
			}));
			for (const connection of server.connections) {
				registerConnection(connection);
			}

			// Register Protocol, like Management above, BEFORE starting the external
			// endpoint: the renderer connects over this channel, and the IPC
			// ChannelServer drops calls to a not-yet-registered channel after its
			// unknown-channel timeout (~1s), so the endpoint's socket startup must
			// not sit on this path.
			server.registerChannel(AgentHostIpcChannels.Protocol, messagePortProtocolServer);

			// The external local endpoint (out-of-process local clients such as the
			// CLI) is not on the renderer's path; start it after registration and
			// give it its own handler.
			markStartupPhase('localEndpoint');
			const localEndpoint = await startLocalAgentHostEndpoint(
				environmentService.userDataPath,
				logService,
			);
			if (localEndpoint) {
				const endpointMetadata = localEndpoint.metadata;
				// Wire the endpoint's handler (subscribing to its connections) BEFORE
				// publishing the metadata that advertises it, so a client can't connect
				// in the gap and be missed.
				localDataPlaneDisposables.add(localEndpoint.server);
				const localEndpointProtocolHandler = localDataPlaneDisposables.add(instantiationService.createInstance(
					ProtocolServerHandler,
					agentService,
					stateManager,
					localEndpoint.server,
					// Dev Tunnel and SSH clients that use this window's agent host connect here and can run Dev Containers
					// as on a standalone host. The window itself runs its own through the shared process.
					{ ...localProtocolHandlerConfig, allowDevContainers: true },
					clientFileSystemProvider,
				));
				protocolHandlers.push(localEndpointProtocolHandler);
				try {
					await publishLocalAgentHostEndpointMetadata(environmentService.userDataPath, endpointMetadata, logService);
					const refresh = startLocalAgentHostEndpointRefresh(environmentService.userDataPath, endpointMetadata, logService);
					localDataPlaneDisposables.add(toDisposable(() => {
						// Stop refreshing before removing the entry, so it is not recreated.
						refresh.dispose();
						cleanupLocalAgentHostEndpoint(environmentService.userDataPath, endpointMetadata, logService);
					}));
				} catch (error) {
					logService.error('[AgentHost] Failed to publish local protocol endpoint; continuing with MessagePort only', error);
					localEndpoint.server.dispose();
					cleanupLocalAgentHostEndpoint(environmentService.userDataPath, endpointMetadata, logService);
				}
			}
		} catch (error) {
			localDataPlaneDisposables.dispose();
			throw error;
		}
	}

	// Remote hosts let a directly connected client share them as a GitHub
	// environment; the desktop host shares itself through trusted local IPC.
	let githubEnvironment: IProtocolServerGitHubEnvironment | undefined;
	if (hostLaunchKind === AgentHostLaunchKind.VSCodeCLI) {
		const wslDistro = process.env['WSL_DISTRO_NAME'];
		const registration = protocolIngressDisposables.add(new MissionControlClientRegistration(missionControl.environment, {
			homeDirectory: os.homedir(),
			...(wslDistro ? { name: getMissionControlEnvironmentName(productService, `${wslDistro} on ${os.hostname()}`) } : {}),
			formatClientName: name => formatMissionControlEnvironmentName(productService, name),
		}));
		protocolIngressDisposables.add(registration.onDidChangeRegistered(registered => githubEnvironmentRegisteredEmitter.fire(registered)));
		githubEnvironment = registration;
	}

	// Parent-configured WebSocket ingress also serves standalone clients.
	const configuredWebSocketServerStart = startWebSocketServer(
		agentService,
		stateManager,
		completionTriggerCharacters,
		clientFileSystemProvider,
		instantiationService,
		logService,
		otlpLogEmitter,
		protocolIngressDisposables,
		hostLaunchKind,
		count => connectionCountEmitter.fire(count),
		handler => protocolHandlers.push(handler),
		githubEnvironment,
		() => {
			logService.info('[AgentHost] Restarting at a client\'s request');
			void management.shutdown({ restart: true }).catch(error => logService.error('[AgentHost] Shutdown before restart failed', error))
				.finally(() => process.exit(AgentHostRestartRequestedExitCode));
		},
		() => {
			logService.info('[AgentHost] Shutting down so another agent host can take over scheduled Automations');
			void management.shutdown().catch(error => logService.error('[AgentHost] Shutdown before replacement failed', error))
				.finally(() => process.exit(AgentHostReplacedExitCode));
		},
	);
	configuredWebSocketServer.settleWith(configuredWebSocketServerStart);
	// Startup is complete once the last ingress has settled — successfully or
	// not, since a failed WebSocket server is non-fatal. Deferred maintenance
	// then runs after a client has also been served its first session listing.
	let startupOutcome: 'success' | 'error' = 'success';
	void configuredWebSocketServerStart.catch(err => {
		startupOutcome = 'error';
		logService.error('Failed to start WebSocket server', err);
	}).finally(() => {
		markStartupPhase('ready');
		agentService.markStartupComplete(startupOutcome);
		markNodeCompileCacheReady(message => logService.info(message));
	});

	process.once('exit', () => {
		disposables.dispose();
		logService.dispose();
	});
}

interface ILocalAgentHostEndpoint {
	readonly metadata: ILocalAgentHostEndpointMetadata;
	readonly server: WebSocketProtocolServer;
}

async function startLocalAgentHostEndpoint(
	userDataPath: string,
	logService: ILogService,
): Promise<ILocalAgentHostEndpoint | undefined> {
	let metadata: ILocalAgentHostEndpointMetadata | undefined;
	let server: WebSocketProtocolServer | undefined;
	try {
		const endpointMetadata = createLocalAgentHostEndpointMetadata(userDataPath);
		metadata = endpointMetadata;
		if (!isWindows) {
			await prepareLocalAgentHostEndpointSocketDirectory(userDataPath);
		}
		server = await WebSocketProtocolServer.create(
			{
				socketPath: endpointMetadata.endpoint.path,
				connectionTokenValidate: token => timingSafeTokenEqual(endpointMetadata.connectionToken, token),
			},
			logService,
		);
		await server.whenListening;
		return { metadata: endpointMetadata, server };
	} catch (error) {
		try {
			server?.dispose();
		} catch (disposeError) {
			logService.error('[AgentHost] Failed to dispose local protocol endpoint', disposeError);
		}
		if (metadata) {
			cleanupLocalAgentHostEndpoint(userDataPath, metadata, logService);
		}
		logService.error('[AgentHost] Failed to start local protocol endpoint; continuing with MessagePort only', error);
		return undefined;
	}
}

function cleanupLocalAgentHostEndpoint(
	userDataPath: string,
	metadata: ILocalAgentHostEndpointMetadata,
	logService: ILogService,
): void {
	try {
		cleanupLocalAgentHostEndpointMetadataSync(userDataPath, metadata, logService);
	} catch (error) {
		logService.error('[AgentHost] Failed to clean up local protocol metadata', error);
	}
	try {
		cleanupLocalAgentHostEndpointSocketSync(metadata.endpoint.path);
	} catch (error) {
		logService.error('[AgentHost] Failed to clean up local protocol socket', error);
	}
}

/**
 * When the parent process passes WebSocket configuration via environment
 * variables, start a protocol server that external clients can connect to.
 * This reuses the same {@link AgentService} and {@link AgentHostStateManager}
 * that the IPC channel uses, so both IPC and WebSocket clients share state.
 */
async function startWebSocketServer(
	agentService: AgentService,
	stateManager: AgentHostStateManager,
	completionTriggerCharacters: readonly string[],
	clientFileSystemProvider: AgentHostClientFileSystemProvider,
	instantiationService: IInstantiationService,
	logService: ILogService,
	otlpLogEmitter: OtlpLogEmitter,
	disposables: DisposableStore,
	hostLaunchKind: AgentHostLaunchKind,
	onConnectionCountChanged: (count: number) => void,
	onProtocolHandlerCreated: (handler: ProtocolServerHandler) => void,
	githubEnvironment: IProtocolServerGitHubEnvironment | undefined,
	requestRestart: () => void,
	requestReplacement: () => void,
): Promise<AgentHostAutomationOnlyRegistryMarker | undefined> {
	const port = process.env['VSCODE_AGENT_HOST_PORT'];
	const socketPath = process.env['VSCODE_AGENT_HOST_SOCKET_PATH'];

	if (!port && !socketPath) {
		return undefined;
	}

	const connectionToken = process.env['VSCODE_AGENT_HOST_CONNECTION_TOKEN'];
	const host = process.env['VSCODE_AGENT_HOST_HOST'] || 'localhost';

	const wsServer = await WebSocketProtocolServer.create(
		socketPath
			? {
				socketPath,
				connectionTokenValidate: connectionToken
					? (token) => timingSafeTokenEqual(connectionToken, token)
					: undefined,
			}
			: {
				port: parseInt(port!, 10),
				host,
				connectionTokenValidate: connectionToken
					? (token) => timingSafeTokenEqual(connectionToken, token)
					: undefined,
			},
		logService,
	);
	if (disposables.isDisposed) {
		wsServer.dispose();
		return undefined;
	}
	disposables.add(wsServer);

	const protocolHandler = disposables.add(instantiationService.createInstance(
		ProtocolServerHandler,
		agentService,
		stateManager,
		wsServer,
		{
			hostLaunchKind,
			environment: { pathStyle: localProcessPathStyle },
			defaultDirectory: URI.file(os.homedir()).toString(),
			completionTriggerCharacters,
			terminalCommandPrefix: BANG_COMMAND_PREFIX,
			otlpLogEmitter,
			requestRestart,
			...(githubEnvironment ? { githubEnvironment } : {}),
		},
		clientFileSystemProvider,
	));
	onProtocolHandlerCreated(protocolHandler);
	let connectedClientCount = 0;
	disposables.add(protocolHandler.onDidChangeConnectionCount(count => {
		connectedClientCount = count;
		onConnectionCountChanged(count);
	}));

	// Wait for the listener to actually bind before reporting readiness.
	// When the caller requested `port: 0` (let the OS pick), the bound
	// port is only known after this point — emitting the requested port
	// would print `localhost:0` and break the CLI's readiness parser.
	await wsServer.whenListening;
	const registryUserDataPath = process.env['VSCODE_AGENT_HOST_REGISTRY_USER_DATA_PATH'];
	const boundPort = wsServer.boundPort;
	let automationOnlyMarker: AgentHostAutomationOnlyRegistryMarker | undefined;
	if (registryUserDataPath && !socketPath && connectionToken && boundPort !== undefined && !disposables.isDisposed) {
		const metadata: IAgentHostEndpointMetadata = {
			schemaVersion: AGENT_HOST_ENDPOINT_REGISTRY_SCHEMA_VERSION,
			type: 'standalone',
			pid: process.pid,
			instanceId: generateUuid(),
			endpoint: { type: 'tcp', host, port: boundPort },
			connectionToken,
			quality: product.quality,
			protocolVersion: PROTOCOL_VERSION,
		};
		try {
			await publishLocalAgentHostEndpointMetadata(registryUserDataPath, metadata, logService);
			// Disposed before the cleanup below, so a late marker update cannot republish the entry.
			automationOnlyMarker = disposables.add(new AgentHostAutomationOnlyRegistryMarker(registryUserDataPath, metadata, logService));
			disposables.add(registerAgentHostYieldRoute(wsServer, automationOnlyMarker, () => connectedClientCount === 0, requestReplacement));
			const marker = automationOnlyMarker;
			const refresh = startLocalAgentHostEndpointRefresh(registryUserDataPath, metadata, logService, () => marker.refresh());
			disposables.add(toDisposable(() => {
				// Stop refreshing before removing the entry, so it is not recreated.
				refresh.dispose();
				cleanupLocalAgentHostEndpointMetadataSync(registryUserDataPath, metadata, logService);
			}));
		} catch (error) {
			cleanupLocalAgentHostEndpointMetadataSync(registryUserDataPath, metadata, logService);
			logService.error('[AgentHost] Failed to publish standalone protocol endpoint; continuing without discovery', error);
		}
	}
	const listenTarget = socketPath ?? `${host}:${boundPort ?? port}`;
	logService.info(`[AgentHost] WebSocket server listening on ${listenTarget}`);
	// Do not change this line. The CLI looks for this in the output.
	console.log(`Agent host server listening on ${listenTarget}`);
	return automationOnlyMarker;
}
