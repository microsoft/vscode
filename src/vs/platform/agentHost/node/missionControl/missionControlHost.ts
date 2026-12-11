/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { hostname } from 'os';
import { raceCancellation, raceTimeout, RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { getErrorMessage } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { IInstantiationService } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import { IProductService } from '../../../product/common/productService.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { formatConnectionDiagnosticError, getConnectionDiagnosticError, type IConnectionDiagnosticEvent } from '../../common/connectionDiagnostics.js';
import { getConnectionTelemetryError, type ConnectionTelemetryErrorClassification, type IConnectionTelemetryError } from '../../common/connectionTelemetry.js';
import { IAgentService } from '../../common/agentService.js';
import type { IAgent, IAgentChatSessionEvent } from '../../common/agent.js';
import type { AgentHostLaunchKind } from '../../common/agentHostTelemetry.js';
import type { AgentHostClientFileSystemProvider } from '../../common/agentHostClientFileSystemProvider.js';
import { parseAnnotationsUri } from '../../common/annotationsUri.js';
import { changesetSession, parseChangesetUri } from '../../common/changesetUri.js';
import { ISessionDataService } from '../../common/sessionDataService.js';
import { isAhpChatChannel, isSessionStatusArchived, readSessionExternal } from '../../common/state/sessionState.js';
import { IAgentHostGitHubEndpointService } from '../agentHostGitHubEndpointService.js';
import { IAgentHostAuthenticationService } from '../agentHostAuthenticationService.js';
import { BANG_COMMAND_PREFIX } from '../agentHostBangCommand.js';
import { IAgentHostCompletions } from '../agentHostCompletions.js';
import { IAgentHostProviderService } from '../agentHostProviderService.js';
import { IAgentHostProxyResolver } from '../agentHostProxyResolver.js';
import { AgentHostStateManager, IAgentHostStateManager } from '../agentHostStateManager.js';
import { ProtocolServerHandler, type IProtocolServerDevTunnel } from '../protocolServerHandler.js';
import { MissionControlAccountPolicy } from './missionControlAccountPolicy.js';
import { MissionControlEnvironment, type IMissionControlRelayDiagnostic } from './missionControlEnvironment.js';
import { toMissionControlSocket, type MissionControlProtocolServer, type MissionControlPublishDiagnostic, type MissionControlRelayCloseReason } from './missionControlProtocolServer.js';
import { MissionControlSdkEventSource } from './missionControlSdkEventSource.js';
import { MissionControlSessionMirror } from './missionControlSessionMirror.js';
import { MissionControlSessionPublisher } from './missionControlSessionPublisher.js';
import { MissionControlTaskArchiveSync } from './missionControlTaskArchiveSync.js';
import { MissionControlProjects } from './missionControlProjects.js';
import { MissionControlCopilotExtension } from './missionControlCopilotExtension.js';
import { missionControlSessionConfigAdapter } from './missionControlSessionConfig.js';
import { toMissionControlSessionList } from './missionControlSessionList.js';
import { isObject } from '../../../../base/common/types.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { AgentHostAhpJsonlLoggingEnvVar, AhpJsonlLogger, AhpJsonlLogRetention, isAhpJsonlLoggingEnabled } from '../../common/ahpJsonlLogger.js';
import { MISSION_CONTROL_AHP_LOG_ID, MissionControlUseLocalCredentialsConfigKey } from '../../common/missionControlEnvironment.js';
import { evaluateRemoteControlPolicy, GITHUB_ENVIRONMENTS_POLICY_KEY, type GitHubEnvironmentsHostPolicyState, type IGitHubEnvironmentsHostPolicyV1, type IRemoteControlAuthContext } from '../../common/missionControlRemoteControlPolicy.js';
import { IAgentHostChatOwnershipService } from '../agentHostChatOwnershipService.js';
import { IAgentConfigurationService } from '../agentConfigurationService.js';
import { AgentHostAhpJsonlLoggingEnabledConfigKey, platformRootSchema } from '../../common/agentHostSchema.js';
import { localProcessPathStyle } from '../../common/agentHostPathStyle.js';
import { ICopilotApiService } from '../shared/copilotApiService.js';

interface IMissionControlHostOptions {
	readonly hostLaunchKind: AgentHostLaunchKind;
	readonly publishTelemetryClock?: StopWatch;
	readonly clientFileSystemProvider: AgentHostClientFileSystemProvider;
	readonly trackProtocolHandler: (handler: ProtocolServerHandler) => IDisposable;
	/** Shares this host through a Dev Tunnel next to its GitHub environment, at the request of a relay client. */
	readonly devTunnel?: IProtocolServerDevTunnel;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return isObject(value);
}

type MissionControlOperationEvent = IConnectionTelemetryError & {
	operation: 'configure' | 'checkIn' | 'register' | 'heartbeat' | 'token' | 'signingKeys' | 'relay' | 'relayDisconnected' | 'relayRecovery';
	outcome: 'succeeded' | 'failed' | 'info';
	durationMs: number | undefined;
	statusCode: number | undefined;
	hostLaunchKind: AgentHostLaunchKind;
	closeReason?: MissionControlRelayCloseReason;
	closeCode?: number;
	activeClients?: number;
	recoveryAttempts?: number;
	interruptedClients?: number;
};

export type MissionControlOperationClassification = ConnectionTelemetryErrorClassification & {
	owner: 'roblourens';
	comment: 'Mission Control host registration and relay health; routine successful heartbeats are excluded.';
	operation: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Bounded registration, heartbeat, token, signing key, relay establishment, relay socket recovery or unrecovered relay loss operation.' };
	outcome: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Operation success or failure, or an unrecovered relay loss (info).' };
	durationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Operation milliseconds, ready relay milliseconds before an unrecovered loss, or milliseconds from socket loss to resumption.' };
	hostLaunchKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'How the native Agent Host was launched.' };
	closeReason?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Bounded trigger for a relay loss or recovery: socket close or error, liveness or acknowledgement timeout, rejected publish, send, protocol or queue failure, or a host-initiated close.' };
	closeCode?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'WebSocket close code when the relay socket closed.' };
	activeClients?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Client lanes open when the relay socket was lost.' };
	recoveryAttempts?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Connection resumption attempts made for the relay loss.' };
	interruptedClients?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Client lanes closed after a resumed relay because a chunked transfer spanned the loss.' };
};

type MissionControlPublishSummaryEvent = {
	hostLaunchKind: AgentHostLaunchKind;
	windowDurationMs: number;
	publishCount: number;
	chunkedPublishCount: number;
	frameCount: number;
	bytes: number;
	meanQueueWaitMs: number | undefined;
	maxQueueWaitMs: number;
	meanAckLatencyMs: number | undefined;
	maxAckLatencyMs: number;
	meanPublishDurationMs: number | undefined;
	maxPublishDurationMs: number;
	peakInFlight: number;
	peakOutstandingFrames: number;
	peakOutstandingBytes: number;
	ackTimeoutCount: number;
	publishRejectedCount: number;
	socketFailureCount: number;
	queueLimitCount: number;
	mirrorBackpressureCount: number;
};

export type MissionControlPublishSummaryClassification = {
	owner: 'roblourens';
	comment: 'Aggregates Mission Control publication performance while connected to the relay service, including background mirroring, plus failures without requiring a connection. At most one event per five minutes per host, including across reconnects. WPS acceptance is not client receipt or durable persistence.';
	hostLaunchKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'How the native Agent Host was launched.' };
	windowDurationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Elapsed milliseconds from the first accumulated observation to summary emission.' };
	publishCount: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Number of payload publications whose frames were all acknowledged successfully.' };
	chunkedPublishCount: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Number of successful multi-fragment payload publications.' };
	frameCount: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Total WPS frames in successful publications; also the acknowledgement-latency denominator.' };
	bytes: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Serialized relay JSON bytes in successful publications, excluding WebSocket/TLS overhead.' };
	meanQueueWaitMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Mean enqueue-to-first-write milliseconds for successful publications; absent without a successful publication.' };
	maxQueueWaitMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Maximum enqueue-to-first-write milliseconds among successful publications.' };
	meanAckLatencyMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Mean write-to-service-acknowledgement milliseconds across frames in successful publications; absent without a successful frame.' };
	maxAckLatencyMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Maximum frame acknowledgement latency in successful publications.' };
	meanPublishDurationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Mean enqueue-to-final-acknowledgement milliseconds for successful publications; absent without a successful publication.' };
	maxPublishDurationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Maximum enqueue-to-final-acknowledgement milliseconds among successful publications.' };
	peakInFlight: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Maximum simultaneous in-flight frames observed in successful publications.' };
	peakOutstandingFrames: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Maximum queued plus in-flight relay frame count observed at admission.' };
	peakOutstandingBytes: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Maximum queued plus in-flight serialized relay bytes observed at admission.' };
	ackTimeoutCount: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Number of WPS acknowledgement timeout failures.' };
	publishRejectedCount: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Number of WPS acknowledgement rejection failures, excluding acknowledged duplicates.' };
	socketFailureCount: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Number of unexpected socket closures, socket errors or publish write failures.' };
	queueLimitCount: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Number of relay publication admissions rejected by the frame or byte limit.' };
	mirrorBackpressureCount: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Number of mirror admission attempts paused by backpressure; these are not publication failures.' };
};

const publishSummaryIntervalMs = 5 * 60_000;

function newPublishTotals() {
	return {
		publishCount: 0, chunkedPublishCount: 0, frameCount: 0, bytes: 0,
		queueWaitMs: 0, maxQueueWaitMs: 0, ackLatencyMs: 0, maxAckLatencyMs: 0,
		publishDurationMs: 0, maxPublishDurationMs: 0, peakInFlight: 0,
		peakOutstandingFrames: 0, peakOutstandingBytes: 0,
		ackTimeoutCount: 0, publishRejectedCount: 0, socketFailureCount: 0, queueLimitCount: 0, mirrorBackpressureCount: 0,
	};
}

class MissionControlPublishTelemetry extends Disposable {
	private readonly _timer = this._register(new RunOnceScheduler(() => this.flush(), publishSummaryIntervalMs));
	private _totals = newPublishTotals();
	private _windowStartedMs: number | undefined;
	private _lastEmissionMs = -Infinity;
	private _serviceConnected = false;

	constructor(
		private readonly _hostLaunchKind: AgentHostLaunchKind,
		private readonly _clock: StopWatch,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
	) {
		super();
	}

	private _setServiceConnected(connected: boolean): void {
		if (this._store.isDisposed) {
			return;
		}
		this._serviceConnected = connected;
		if (!connected && !this._hasFailures()) {
			this._totals = newPublishTotals();
			this._windowStartedMs = undefined;
			this._timer.cancel();
		}
	}

	private _hasFailures(): boolean {
		const totals = this._totals;
		return totals.ackTimeoutCount + totals.publishRejectedCount + totals.socketFailureCount + totals.queueLimitCount > 0;
	}

	record(event: MissionControlPublishDiagnostic): void {
		if (this._store.isDisposed) {
			return;
		}
		if (event.phase === 'relayConnection') {
			this._setServiceConnected(event.connected);
			return;
		}
		if (!this._serviceConnected && !(event.phase === 'relayPublish' && event.outcome === 'failed' && event.failure !== 'mirrorBackpressure')) {
			return;
		}
		this._windowStartedMs ??= this._clock.elapsed();
		const totals = this._totals;
		if (event.phase === 'relayQueue') {
			totals.peakOutstandingFrames = Math.max(totals.peakOutstandingFrames, event.measurements.frames);
			totals.peakOutstandingBytes = Math.max(totals.peakOutstandingBytes, event.measurements.bytes);
		} else if (event.outcome === 'succeeded') {
			const measurements = event.measurements;
			totals.publishCount++;
			totals.chunkedPublishCount += Number(measurements.chunked);
			totals.frameCount += measurements.frameCount;
			totals.bytes += measurements.bytes;
			totals.queueWaitMs += measurements.queueWaitMs;
			totals.maxQueueWaitMs = Math.max(totals.maxQueueWaitMs, measurements.queueWaitMs);
			totals.ackLatencyMs += measurements.ackLatencyMs;
			totals.maxAckLatencyMs = Math.max(totals.maxAckLatencyMs, measurements.maxAckLatencyMs);
			totals.publishDurationMs += event.durationMs;
			totals.maxPublishDurationMs = Math.max(totals.maxPublishDurationMs, event.durationMs);
			totals.peakInFlight = Math.max(totals.peakInFlight, measurements.peakInFlight);
		} else {
			switch (event.failure) {
				case 'ackTimeout': totals.ackTimeoutCount++; break;
				case 'publishRejected': totals.publishRejectedCount++; break;
				case 'socketFailure': totals.socketFailureCount++; break;
				case 'queueLimit': totals.queueLimitCount++; break;
				case 'mirrorBackpressure': totals.mirrorBackpressureCount++; break;
			}
			if (event.failure !== 'mirrorBackpressure') {
				this.flush();
				return;
			}
		}
		if (!this._timer.isScheduled()) {
			this._timer.schedule();
		}
	}

	flush(): void {
		if (this._windowStartedMs === undefined || this._store.isDisposed || !this._serviceConnected && !this._hasFailures()) {
			return;
		}
		const now = this._clock.elapsed();
		const remaining = this._lastEmissionMs + publishSummaryIntervalMs - now;
		if (remaining > 0) {
			if (!this._timer.isScheduled()) {
				this._timer.schedule(remaining);
			}
			return;
		}
		const totals = this._totals;
		const event: MissionControlPublishSummaryEvent = {
			hostLaunchKind: this._hostLaunchKind,
			windowDurationMs: now - this._windowStartedMs,
			publishCount: totals.publishCount, chunkedPublishCount: totals.chunkedPublishCount, frameCount: totals.frameCount, bytes: totals.bytes,
			meanQueueWaitMs: totals.publishCount ? totals.queueWaitMs / totals.publishCount : undefined,
			maxQueueWaitMs: totals.maxQueueWaitMs,
			meanAckLatencyMs: totals.frameCount ? totals.ackLatencyMs / totals.frameCount : undefined,
			maxAckLatencyMs: totals.maxAckLatencyMs,
			meanPublishDurationMs: totals.publishCount ? totals.publishDurationMs / totals.publishCount : undefined,
			maxPublishDurationMs: totals.maxPublishDurationMs,
			peakInFlight: totals.peakInFlight, peakOutstandingFrames: totals.peakOutstandingFrames, peakOutstandingBytes: totals.peakOutstandingBytes,
			ackTimeoutCount: totals.ackTimeoutCount, publishRejectedCount: totals.publishRejectedCount, socketFailureCount: totals.socketFailureCount,
			queueLimitCount: totals.queueLimitCount, mirrorBackpressureCount: totals.mirrorBackpressureCount,
		};
		this._lastEmissionMs = now;
		this._windowStartedMs = undefined;
		this._totals = newPublishTotals();
		this._timer.cancel();
		this._telemetryService.publicLog2<MissionControlPublishSummaryEvent, MissionControlPublishSummaryClassification>('agentHost.missionControlPublishSummary', event);
	}

	override dispose(): void {
		this.flush();
		super.dispose();
	}
}

export function getMissionControlEnvironmentName(product: IProductService, machineName = hostname()): string {
	return formatMissionControlEnvironmentName(product, machineName.replace(/\.local$/i, ''));
}

/** Adds the application name to an environment name, keeping the name itself as given. */
export function formatMissionControlEnvironmentName(product: IProductService, name: string): string {
	const applicationName = product.quality === 'stable' ? 'VS Code'
		: product.quality === 'insider' ? 'VS Code Insiders'
			: product.nameShort === 'Code - OSS' || product.nameShort === 'Code - OSS Dev' ? 'VS Code OSS' : product.nameShort;
	return `${name} (${applicationName})`;
}

/** Entry-owned adapter from the native runtime graph to the registration lifecycle. */
export class MissionControlHost extends Disposable {
	readonly environment: MissionControlEnvironment;
	private readonly _projects: MissionControlProjects;
	private readonly _publishTelemetry: MissionControlPublishTelemetry;
	private readonly _ahpLogDirectory: URI;
	private _grantedRoots: () => readonly string[] = () => [];
	private _projectRoots: () => readonly string[] = () => [];
	/** The current environment mirror's task archive sync. */
	private _archiveSync: MissionControlTaskArchiveSync | undefined;
	private _publishedPolicy: GitHubEnvironmentsHostPolicyState | undefined;
	private _publishedPolicyToken: string | undefined;
	private _policyRefreshGeneration = 0;
	private readonly _policyRefreshCts = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly _policyRefreshScheduler = this._register(new RunOnceScheduler(() => {
		void this.refreshAdvertisedPolicy();
	}, 15 * 60 * 1000));

	constructor(
		private readonly _options: IMissionControlHostOptions,
		@IAgentService private readonly _agentService: IAgentService,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@ISessionDataService private readonly _sessionDataService: ISessionDataService,
		@IAgentHostProviderService private readonly _providerService: IAgentHostProviderService,
		@IAgentHostProxyResolver proxyResolver: IAgentHostProxyResolver,
		@IAgentHostGitHubEndpointService private readonly _gitHubEndpoints: IAgentHostGitHubEndpointService,
		@INativeEnvironmentService environmentService: INativeEnvironmentService,
		@IProductService productService: IProductService,
		@ILogService private readonly _logService: ILogService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IAgentHostChatOwnershipService private readonly _chatOwnership: IAgentHostChatOwnershipService,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@IAgentHostAuthenticationService private readonly _authenticationService: IAgentHostAuthenticationService,
		@IAgentHostCompletions private readonly _completions: IAgentHostCompletions,
		@ICopilotApiService private readonly _copilotApiService: ICopilotApiService,
	) {
		super();
		const configurationService = this._configurationService;
		this._ahpLogDirectory = URI.joinPath(environmentService.logsHome, 'ahp');
		const bootstrapLoggingEnabled = isAhpJsonlLoggingEnabled(productService.quality, process.env[AgentHostAhpJsonlLoggingEnvVar]);
		let ahpLoggingEnabled = bootstrapLoggingEnabled;
		this._register(configurationService.onDidRootConfigChange(() => {
			ahpLoggingEnabled = configurationService.getRootValue(platformRootSchema, AgentHostAhpJsonlLoggingEnabledConfigKey) ?? bootstrapLoggingEnabled;
		}));
		this._publishTelemetry = this._register(this._instantiationService.createInstance(MissionControlPublishTelemetry, this._options.hostLaunchKind, this._options.publishTelemetryClock ?? StopWatch.create()));
		const retention = this._instantiationService.createInstance(AhpJsonlLogRetention, {
			logsHome: environmentService.logsHome,
			logId: MISSION_CONTROL_AHP_LOG_ID,
			maxFiles: 10,
			maxSizeBytes: 750 * 1024 * 1024,
		});
		this._projects = this._register(this._instantiationService.createInstance(MissionControlProjects, {
			getRoots: () => this._grantedRoots(),
			getProjectRoots: () => this._projectRoots(),
			getCloneRoot: () => this.environment.cloneRoot,
		}));
		const accountPolicy = new MissionControlAccountPolicy(
			(input, init) => proxyResolver.fetch(input, init),
			error => this._logService.warn(`[AgentHost] Mission Control could not refresh account policy; using the last known policy: ${getErrorMessage(error)}`),
		);
		this.environment = this._register(this._instantiationService.createInstance(MissionControlEnvironment, {
			userDataPath: environmentService.userDataPath,
			name: getMissionControlEnvironmentName(productService),
			fetch: (input, init) => proxyResolver.fetch(input, init),
			// The relay must honor the same proxy and certificate configuration as registration requests.
			socketFactory: (url, protocol) => toMissionControlSocket(proxyResolver.createWebSocket(url, protocol)),
			attach: (relay, roots, getRoots, getProjects, defaultDirectory) => this._attachRelay(relay, roots, getRoots, getProjects, defaultDirectory),
			configureExecutionAuthentication: useLocalCredentials => {
				if (this._authenticationService.useLocalCredentials === useLocalCredentials) {
					return false;
				}
				if (!configurationService.publishRootTransientValues) {
					throw new Error('Host credential configuration is unavailable');
				}
				configurationService.publishRootTransientValues({ [MissionControlUseLocalCredentialsConfigKey]: useLocalCredentials });
				return true;
			},
			updateProjects: () => this._projects.initialize(),
			onExcludedDirectory: path => this._logService.info(`[AgentHost] Mission Control is not sharing a network-backed directory; path=${path}`),
			onError: error => {
				this._publishTelemetry.flush();
				this._logService.error(`[AgentHost] Mission Control failure: ${formatConnectionDiagnosticError(getConnectionDiagnosticError(error))}`);
			},
			onDiagnostic: event => this._reportOperation(event),
			onPublishDiagnostic: event => {
				this._publishTelemetry.record(event);
				if (event.phase === 'relayPublish' && event.outcome === 'succeeded') {
					this._logService.trace(`[AgentHost] Mission Control publish ${event.detail}; durationMs=${event.durationMs}`);
				} else if (event.phase === 'relayPublish' && event.outcome === 'failed' && event.failure !== 'mirrorBackpressure') {
					this._logService.warn(`[AgentHost] Mission Control publish failed; reason=${event.failure}${event.detail ? `; ${event.detail}` : ''}`);
				}
			},
			getSessionCount: () => this._agentService.getSessionCount(),
			getRemoteControlPolicy: credential => this._readRemoteControlPolicy(credential),
			getRemoteControlAuth: credential => this._readRemoteControlAuth(credential),
			isDisabledByAccountPolicy: (apiBase, accountId, credential) => accountPolicy.isGitHubEnvironmentDisabled(apiBase, accountId, credential),
			onReady: environmentId => {
				this._logService.info(`[AgentHost] Mission Control ready; environmentId=${environmentId}`);
				this._archiveSync?.resume();
			},
			getIdentityApiBase: () => this._gitHubEndpoints.getApiBaseUri(),
			onDidChangeIdentityAuthority: this._gitHubEndpoints.onDidChange,
			createMirror: environmentId => this._createMirror(environmentId),
			createAhpLogger: (clientId, generation) => this._instantiationService.createInstance(AhpJsonlLogger, {
				logsHome: environmentService.logsHome,
				logId: MISSION_CONTROL_AHP_LOG_ID,
				connectionId: `${clientId}-${generation}`,
				transport: 'mission-control',
				retention,
				isEnabled: () => ahpLoggingEnabled,
			}),
		}));

		this._register(toDisposable(() => this._publishPolicy(undefined)));
		this._register(this.environment.onDidWithdrawForPolicy(() => {
			void this.refreshAdvertisedPolicy();
		}));
		this._register(this._authenticationService.onDidChangeAuthToken(event => {
			if (event.resource === this._gitHubEndpoints.getCopilotResource().resource) {
				void this.refreshAdvertisedPolicy();
			}
		}));
		this._register(this._gitHubEndpoints.onDidChange(() => {
			void this.refreshAdvertisedPolicy();
		}));
		if (this._copilotApiService.onDidRefreshCopilotUser) {
			this._register(this._copilotApiService.onDidRefreshCopilotUser(event => {
				const currentToken = this._getCurrentCopilotToken();
				if (!currentToken || event.githubToken !== currentToken) {
					return;
				}
				if (event.context === undefined) {
					// Invalidation (e.g. 401/403): clear advertised state and supersede pending refreshes without refetching.
					this._policyRefreshGeneration++;
					this._policyRefreshCts.clear();
					this._publishPolicy(undefined);
					return;
				}
				void this.refreshAdvertisedPolicy();
			}));
		}
		if (this._getCurrentCopilotToken()) {
			void this.refreshAdvertisedPolicy();
		}
	}

	private _reportOperation(event: IConnectionDiagnosticEvent): void {
		if (event.phase === 'heartbeat' && event.outcome === 'started') {
			this._logService.debug('[AgentHost] Mission Control heartbeat started');
		}
		if (event.phase === 'heartbeatResponse') {
			this._logService.info(`[AgentHost] Mission Control heartbeat response; ${event.detail ?? ''}`);
			return;
		}
		if (event.phase === 'relayDisconnected') {
			this._publishTelemetry.flush();
		}
		switch (event.phase) {
			case 'configure':
			case 'checkIn':
			case 'register':
			case 'heartbeat':
			case 'token':
			case 'signingKeys':
			case 'relay':
			case 'relayDisconnected':
			case 'relayRecovery': {
				if (event.outcome === 'started' || ((event.phase === 'heartbeat' || event.phase === 'checkIn') && event.outcome === 'succeeded')) {
					return;
				}
				const failure = getConnectionTelemetryError(event.error);
				const relay = (event as IMissionControlRelayDiagnostic).relay;
				this._telemetryService.publicLog2<MissionControlOperationEvent, MissionControlOperationClassification>('agentHost.missionControlOperation', {
					...failure,
					operation: event.phase,
					outcome: event.outcome,
					durationMs: event.durationMs,
					statusCode: failure.statusCode,
					hostLaunchKind: this._options.hostLaunchKind,
					...(relay ? {
						closeReason: relay.reason,
						closeCode: relay.closeCode,
						activeClients: relay.activeClients,
						recoveryAttempts: relay.attempts,
						interruptedClients: relay.interruptedClients,
					} : {}),
				});
				const relayDetail = relay ? `; reason=${relay.reason}${relay.closeCode === undefined ? '' : ` code=${relay.closeCode}`} clients=${relay.activeClients} attempts=${relay.attempts}${relay.interruptedClients === undefined ? '' : ` interrupted=${relay.interruptedClients}`}` : '';
				const message = `[AgentHost] Mission Control ${event.phase} ${event.outcome}; durationMs=${event.durationMs ?? 'unknown'}${relayDetail}`;
				if (event.error) {
					this._logService.warn(`${message}: ${formatConnectionDiagnosticError(event.error)}`);
				} else if (event.phase === 'relayDisconnected') {
					this._logService.warn(message);
				} else {
					this._logService.info(message);
				}
			}
		}
	}

	private _readRemoteControlPolicy(credential: string): Promise<Record<string, unknown> | undefined> {
		const provider = this._providerService.getProvider('copilotcli');
		if (!provider?.getRemoteControlManagedSettings) {
			throw new Error('Copilot runtime cannot read remote-control policy');
		}
		return provider.getRemoteControlManagedSettings(credential);
	}

	private _getCurrentCopilotToken(): string | undefined {
		const copilotResource = this._gitHubEndpoints.getCopilotResource();
		return this._authenticationService.getAuthToken({ resource: copilotResource.resource, scopes: copilotResource.scopes_supported });
	}

	private async _readRemoteControlAuth(credential: string): Promise<IRemoteControlAuthContext> {
		const enterpriseHost = this._gitHubEndpoints.getEnterpriseHost?.();
		const organizations = enterpriseHost ? undefined : await this._copilotApiService.resolveOrganizationLogins?.(credential);
		return {
			organizations,
			enterpriseHost,
		};
	}

	/**
	 * Evaluates the current Copilot account's `remoteControl` policy (including the client-side
	 * `requireSSO` approximation) and publishes it as a root transient value so connected workbench
	 * windows can reflect it in the GitHub Environments UI.
	 */
	async refreshAdvertisedPolicy(): Promise<void> {
		const generation = ++this._policyRefreshGeneration;
		const cts = new CancellationTokenSource();
		this._policyRefreshCts.value = cts;
		this._policyRefreshScheduler.cancel();

		if (this._store.isDisposed) {
			return;
		}
		const token = this._getCurrentCopilotToken();
		if (token !== this._publishedPolicyToken) {
			this._publishedPolicyToken = token;
			this._publishPolicy(undefined);
		}
		if (!token) {
			return;
		}
		const provider = this._providerService.getProvider?.('copilotcli');
		if (!provider?.getRemoteControlManagedSettings) {
			this._publishPolicy(undefined);
			return;
		}

		const policyLookupTimeoutMs = 15_000;
		const bounded = async <T>(promise: Promise<T>, label: string): Promise<T | undefined> => {
			const settled = await raceCancellation(
				raceTimeout(promise.then(value => ({ value })), policyLookupTimeoutMs),
				cts.token,
			);
			if (cts.token.isCancellationRequested || this._store.isDisposed || generation !== this._policyRefreshGeneration) {
				return undefined;
			}
			if (settled === undefined) {
				throw new Error(`Timed out waiting for ${label}`);
			}
			return settled.value;
		};

		try {
			const remoteControl = await bounded(provider.getRemoteControlManagedSettings(token), 'remote-control policy');
			if (cts.token.isCancellationRequested || this._store.isDisposed || generation !== this._policyRefreshGeneration) {
				return;
			}
			const auth = remoteControl?.mode === 'requireSSO'
				? await bounded(this._readRemoteControlAuth(token), 'remote-control SSO auth')
				: undefined;
			if (cts.token.isCancellationRequested || this._store.isDisposed || generation !== this._policyRefreshGeneration) {
				return;
			}
			this._publishPolicy(evaluateRemoteControlPolicy(remoteControl, auth));
		} catch (error) {
			if (!cts.token.isCancellationRequested && !this._store.isDisposed && generation === this._policyRefreshGeneration) {
				this._publishPolicy(undefined);
				this._logService.warn(`[AgentHost] Could not refresh advertised GitHub Environments policy: ${getErrorMessage(error)}`);
			}
		} finally {
			if (!this._store.isDisposed && generation === this._policyRefreshGeneration && this._getCurrentCopilotToken() === token) {
				this._policyRefreshScheduler.schedule();
			}
		}
	}

	private _publishPolicy(state: GitHubEnvironmentsHostPolicyState | undefined): void {
		if (state === this._publishedPolicy) {
			return;
		}
		this._publishedPolicy = state;
		this._configurationService.publishRootTransientValues?.({
			[GITHUB_ENVIRONMENTS_POLICY_KEY]: state === undefined ? null : { schemaVersion: 1, state } satisfies IGitHubEnvironmentsHostPolicyV1,
		});
	}

	private _attachRelay(relay: MissionControlProtocolServer, roots: readonly string[], getRoots: () => readonly string[], getProjects: () => readonly string[], defaultDirectory?: string): IDisposable {
		this._grantedRoots = getRoots;
		this._projectRoots = getProjects;
		const directory = defaultDirectory ?? roots[0];
		const handler = this._instantiationService.createInstance(
			ProtocolServerHandler,
			this._agentService,
			this._stateManager,
			relay,
			{
				hostLaunchKind: this._options.hostLaunchKind,
				environment: { pathStyle: localProcessPathStyle },
				allowExtensionMethods: true,
				scopedRelayCredentials: true,
				resolveRelayCredentials: this._authenticationService.useLocalCredentials ? (principal, resource) => {
					const metadata = [this._gitHubEndpoints.getCopilotResource(), this._gitHubEndpoints.getRepoResource()].find(candidate => candidate.resource === resource);
					return metadata
						? { principal, getCredential: request => this._authenticationService.getSharedCredential(request) }
						: undefined;
				} : undefined,
				relayAutomationsUseHostCredentials: this._authenticationService.useLocalCredentials,
				relayRoots: relay.rootMeta ? undefined : roots,
				relayRootMeta: relay.rootMeta,
				ahpLogDirectory: this._ahpLogDirectory,
				advertisedModelProviders: ['copilotcli'],
				relayModelSources: true,
				sessionConfigAdapter: missionControlSessionConfigAdapter,
				sessionSummaryFilter: summary => !readSessionExternal(summary._meta),
				sessionListAdapter: toMissionControlSessionList,
				extension: relay.rootMeta ? this._instantiationService.createInstance(MissionControlCopilotExtension, this._projects) : undefined,
				devTunnel: this._options.devTunnel,
				relayResourceRoots: readOnly => this._resourceRoots(readOnly, getRoots()),
				defaultDirectory: directory ? URI.file(directory).toString() : undefined,
				completionTriggerCharacters: this._completions.triggerCharacters,
				terminalCommandPrefix: BANG_COMMAND_PREFIX,
			},
			this._options.clientFileSystemProvider,
		);
		return this._options.trackProtocolHandler(handler);
	}

	private _resourceRoots(readOnly: boolean, grantedRoots: readonly string[]): readonly string[] {
		const summaries = this._stateManager.getOverlaySessionSummaries();
		const workspaces = summaries.flatMap(summary => summary.workingDirectories ?? [])
			.map(directory => URI.parse(directory)).filter(directory => directory.scheme === Schemas.file).map(directory => directory.fsPath);
		// Each session's data and, for its loaded chats, every directory their content lives in: a peer stores in its
		// own, and a moved chat also reads the session it came from (Block 4).
		const contentScopes = readOnly ? new Set(summaries.flatMap(summary => [
			summary.resource,
			...(this._stateManager.getSessionState(summary.resource)?.chats ?? []).flatMap(chat => this._stateManager.getChatAttachmentScopes(chat.resource) ?? []),
		])) : [];
		const contentRoots = [...contentScopes].map(scope => this._sessionDataService.getSessionDataDir(URI.parse(scope)).fsPath);
		return [...grantedRoots, ...this._projects.roots, ...workspaces, ...contentRoots];
	}

	private _createMirror(environmentId: string): { readonly mirror: MissionControlSessionMirror; readonly source: IDisposable } {
		const mirror = this._instantiationService.createInstance(MissionControlSessionMirror, environmentId, {});
		const sources = new DisposableStore();
		try {
			const publisher = sources.add(this._instantiationService.createInstance(MissionControlSessionPublisher, mirror, () => this.environment.isEnabled, () => this.environment.isRepositoryMetadataEnabled,
				(session, token) => this._providerService.getProviderForSession(session.toString())?.prepareSessionForEnvironmentPublication?.(session, token)));
			const sdk = sources.add(this._instantiationService.createInstance(MissionControlSdkEventSource, environmentId, mirror, () => this.environment.isEnabled, session => publisher.registerSession(session)));
			const archiveSync = sources.add(this._instantiationService.createInstance(MissionControlTaskArchiveSync, environmentId, (method, path) => this.environment.requestApi(method, path), () => this.environment.isEnabled));
			this._archiveSync = archiveSync;
			sources.add(toDisposable(() => {
				if (this._archiveSync === archiveSync) {
					this._archiveSync = undefined;
				}
			}));
			const attachPlanHints = (provider: IAgent) => {
				if (provider.getSessionPlan && provider.onDidChatSessionEvent) {
					sources.add(provider.onDidChatSessionEvent(event => this._publishPlanHint(event)));
				}
			};
			sources.add(this._providerService.onDidRegisterProvider(attachPlanHints));
			for (const provider of this._providerService.getProviders()) {
				attachPlanHints(provider);
			}
			sources.add(this._stateManager.onDidEmitEnvelope(envelope => {
				const changeset = parseChangesetUri(envelope.channel);
				const getChatOwner = (chat: string) => this._chatOwnership.getChatOwner(chat);
				const channel = isAhpChatChannel(envelope.channel)
					? getChatOwner(envelope.channel)
					: changeset ? changesetSession(changeset, getChatOwner) : parseAnnotationsUri(envelope.channel)?.sessionUri ?? envelope.channel;
				const session = channel !== undefined ? this._stateManager.getSessionSummary(channel) : undefined;
				// Mirroring a provisional draft would create a persistent task before its first message.
				if (!session || readSessionExternal(session._meta) || this._stateManager.isIdleProvisionalSession(session.resource)) {
					return;
				}
				try {
					publisher.enqueue(envelope, session.resource);
					sdk.observeSession(session.resource);
					archiveSync.observePublication(session.resource, envelope.serverSeq, isSessionStatusArchived(session.status));
				} catch (error) {
					this._logService.error('[AgentHost] Mission Control mirror admission failed', error);
				}
			}));
			// Ingesting a publication can create or reactivate a task, so an archived session's task is repaired after it.
			sources.add(mirror.onDidAcknowledge(({ sessionId, serverSeq }) => archiveSync.observeAcknowledgement(sessionId, serverSeq)));
			return { mirror, source: sources };
		} catch (error) {
			sources.dispose();
			mirror.dispose();
			throw error;
		}
	}

	private _publishPlanHint(event: IAgentChatSessionEvent): void {
		if (!this.environment.isEnabled || (event.type !== 'session.plan_changed' && event.type !== 'session.todos_changed')) {
			return;
		}
		const session = this._chatOwnership.getChatOwner(event.chat.toString());
		const summary = session && this._stateManager.getSessionSummary(session);
		if (!summary || summary.defaultChat !== event.chat.toString()) {
			return;
		}
		const operation = isRecord(event.data) && typeof event.data.operation === 'string'
			&& ['create', 'update', 'delete'].includes(event.data.operation) ? event.data.operation : 'unknown';
		this._stateManager.dispatchServerAction(summary.resource, {
			type: ActionType.SessionMetaChanged,
			_meta: {
				...this._stateManager.getSessionState(summary.resource)?._meta,
				[event.type === 'session.plan_changed' ? 'copilot.planHint' : 'copilot.todosHint']:
				{ eventId: event.id, ...(event.type === 'session.plan_changed' ? { operation } : {}) },
			},
		});
	}
}
