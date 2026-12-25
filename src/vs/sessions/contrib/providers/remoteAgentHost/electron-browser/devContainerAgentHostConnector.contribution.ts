/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError, raceTimeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { StopWatch } from '../../../../../base/common/stopwatch.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { StringSHA1 } from '../../../../../base/common/hash.js';
import { basename, getComparisonKey, isEqual } from '../../../../../base/common/resources.js';
import { combinedDisposable, Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { waitForState } from '../../../../../base/common/observable.js';
import { env } from '../../../../../base/common/process.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { Schemas } from '../../../../../base/common/network.js';
import { ProxyChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { localize } from '../../../../../nls.js';
import { AGENT_HOST_SCHEME, agentHostAuthority, fromAgentHostUri } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { supportsAgentHostDevContainerEnvironments, supportsAgentHostDevContainerFolderContainers, supportsAgentHostDevContainers } from '../../../../../platform/agentHost/common/agentHostExtensionProtocol.js';
import { AgentHostClientConnectionKind } from '../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { AgentHostAhpJsonlLoggingSettingId, IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { AhpJsonlLogger } from '../../../../../platform/agentHost/common/ahpJsonlLogger.js';
import { AgentHostClientProxy } from '../../../../../platform/agentHost/browser/agentHostClientProxy.js';
import { AgentHostClientForwarding } from '../../../../../platform/agentHost/browser/agentHostClientForwarding.js';
import { AGENT_HOST_CLIENT_FORWARDING_CHANNEL, IAgentHostClientForwardingMainService } from '../../../../../platform/agentHost/common/agentHostClientForwardingMainService.js';
import { DEV_CONTAINER_AGENT_HOST_CHANNEL, DevContainerAgentHostSource, DevContainerCliInstallStep, DevContainerConnectConfigFailureCause, DevContainerConnectFailureCause, DevContainerConnectStage, DevContainerEngine, DevContainerEnvironmentVolumeLookupTimeoutMs, getDevContainerEngines, IDevContainerAgentHostConfig, IDevContainerAgentHostConnectFailure, IDevContainerAgentHostMainService, IDevContainerAgentHostOutput, IDevContainerAgentHostSandboxSupport, IDevContainerAgentHostUserStateReport, IDevContainerEngines, IDevContainerHostFolderContainer, isDevContainerEngineAvailable, isValidDevContainerConnectionName, isDevContainerEngine } from '../../../../../platform/agentHost/common/devContainerAgentHost.js';
import { findDevContainerSample } from '../../../../../platform/agentHost/common/devContainerSamples.js';
import { devContainerEnvironmentImage, findDevContainerEnvironment, isLocalDevContainerEnvironment } from '../../../../../platform/agentHost/common/devContainerEnvironments.js';
import { areDevContainerEnvironmentsEnabled, areDevContainerSamplesEnabled, DevContainerAgentHostEnabledSettingId, DevContainerCredentialForwardingEnabledSettingId, DevContainerDiscoveryEnabledSettingId, DevContainerEngineSettingId, DevContainerEnvironmentsEnabledSettingId, DevContainerHandoffEnabledSettingId, DevContainerIdleTimeoutSettingId, DevContainerSamplesEnabledSettingId, DevContainerStateVolumeEnabledSettingId, DevContainerWorktreeEnabledSettingId, DevContainerWslcEnabledSettingId, DevContainerAppleContainerEnabledSettingId, IDevContainerAgentHostConnection, IDevContainerAgentHostConnectionOptions, IDevContainerAgentHostConnector, IDevContainerAgentHostService, IDevContainerEngineOptions, getDevContainerConfigurationUris, getNewDevContainerEngines, isNewDevContainerEngineAvailable, isNewDevContainerEngineEnabled } from '../../../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { ReconnectingRelayTransport, type IRelayConnectionHandle, type IRelayMessage } from '../../../../../platform/agentHost/common/relayTransport.js';
import { getEntryAddress, IRemoteAgentHostService, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { AgentHostTransportFailureReason, NonReconnectableTransportError } from '../../../../../platform/agentHost/common/state/sessionTransport.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ISharedProcessService } from '../../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IConfigurationService, isConfigured } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IRequestService } from '../../../../../platform/request/common/request.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, getConfigurationExperimentName, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { ITelemetryService, TelemetryLevel } from '../../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { Extensions, IOutputChannelRegistry, IOutputService } from '../../../../../workbench/services/output/common/output.js';
import { IHostService } from '../../../../../workbench/services/host/browser/host.js';
import { IWorkbenchAssignmentService } from '../../../../../workbench/services/assignment/common/assignmentService.js';
import { ISessionsRecentWorkspacesService } from '../../../../../workbench/contrib/sessions/browser/sessionsRecentWorkspacesService.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { DevContainerHostKind, devContainerSourcePath, getDevContainerHostKind, getDevContainerSourceEntry, resolveDevContainerSourceConnection } from '../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/devContainerSource.js';
import { ILanguageModelToolsService } from '../../../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { CreateDevContainerTool } from '../browser/createDevContainerTool.js';

type DevContainerEnvironmentEvent = {
	dockerAvailable: boolean;
	wslcAvailable: boolean;
	appleContainerAvailable: boolean;
	devContainerFolderCount: number;
	devContainerEnabled: boolean;
};

type DevContainerEnvironmentClassification = {
	owner: 'chrmarti';
	comment: 'Reports whether the Agents window can resolve Docker, WSL containers and Apple container, and how many recent local folders contain a default Dev Container configuration.';
	dockerAvailable: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the Docker executable can be resolved from the user shell environment.' };
	wslcAvailable: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the WSL containers executable (wslc) can be resolved from the user shell environment.' };
	appleContainerAvailable: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether Apple\'s container executable (container) can be resolved from the user shell environment on macOS.' };
	devContainerFolderCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of unique recent local folders containing .devcontainer/devcontainer.json or .devcontainer.json.' };
	devContainerEnabled: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Value of the chat.agentHost.devContainer.enabled setting when the event was emitted.' };
};

type DevContainerEnvironment = Omit<DevContainerEnvironmentEvent, 'devContainerEnabled'>;

type DevContainerStateVolumeEvent = {
	stage: string;
	outcome: string;
	reason: string | undefined;
	errorCause: string | undefined;
	lifecycleInUp: boolean | undefined;
	step: string | undefined;
	target: string | undefined;
	skipReasons: string | undefined;
	exitCode: number | undefined;
	restoredFolders: number | undefined;
	movedFolders: number | undefined;
	createdFolders: number | undefined;
	existingFolders: number | undefined;
	skippedFolders: number | undefined;
	scriptUser: string | undefined;
	capChown: boolean | undefined;
	capDacOverride: boolean | undefined;
	capDacReadSearch: boolean | undefined;
	capFowner: boolean | undefined;
	stateOwner: string | undefined;
	volumeOwner: string | undefined;
	capDropChown: boolean | undefined;
	privileged: boolean | undefined;
	usernsMode: boolean | undefined;
	readonlyRootfs: boolean | undefined;
	runtime: string | undefined;
	errorMessage: string | undefined;
	enabled: boolean;
	sample: boolean;
	remote: boolean;
};

type DevContainerStateVolumeClassification = {
	owner: 'chrmarti';
	comment: 'Reports how keeping user and agent state on a per-container volume went, to evaluate the chat.agentHost.devContainer.stateVolume.enabled experiment.';
	stage: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The stage: mount (adding the volume), up (starting the container), link (linking state folders to it) or userCommands (lifecycle commands, which run after linking).' };
	outcome: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The stage outcome, e.g., added, existingContainer, skipped, linked, noMount, homeNotFound, missingCapabilities, readOnlyRootfs, readOnlyVolume (the volume\'s mount or file system is read-only), homeInaccessible, stateNotRootOwned (the state folder was re-owned, e.g., by a chown -R in a lifecycle command), untrustedState (another user can change the state folder or the volume\'s root folder), succeeded or failed.' };
	reason: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Fixed identifier of the operation that failed, or of why the stage was skipped, e.g., configUnreadable (the Dev Container CLI then reports the error). With outcome added, composeContainer when looking up an existing Compose container failed, e.g., before initializeCommand creates its files.' };
	errorCause: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Fixed cause of a failed up or userCommands stage that the failed command does not identify: duplicateMount, volume, mount, daemon (Docker not running), config, lifecycle (a lifecycle command failed), feature, disk (no space left), memory (out of memory), credentials (Docker credential helper), network, registry (image pull denied, not found or rate limited), platform (image architecture), gpu, port (already allocated), nameConflict (container name in use), runtime (other OCI runtime error), noContainer (expected container not found), build (other image build error), compose (other Docker Compose up error), noResult (the Dev Container CLI exited without a result or could not be run) or other.' };
	lifecycleInUp: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the up stage ran the lifecycle commands. Otherwise, e.g., with the setting on, they run in the userCommands stage, so lifecycle failures can be compared separately.' };
	step: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Fixed identifier of the link script step that failed or skipped linking.' };
	target: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the volume is mounted at /workspaces or at a separate folder.' };
	skipReasons: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Fixed identifiers of why state folders were not persisted, e.g., because they are already mounted.' };
	exitCode: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Exit code of the failed command.' };
	restoredFolders: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of state folders restored from an earlier container.' };
	movedFolders: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of existing state folders moved to the volume.' };
	createdFolders: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of new state folders created on the volume.' };
	existingFolders: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of state folders that were already linked.' };
	skippedFolders: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of state folders not persisted.' };
	scriptUser: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the link script ran as root or as another user.' };
	capChown: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the link script had the CAP_CHOWN capability.' };
	capDacOverride: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the link script had the CAP_DAC_OVERRIDE capability.' };
	capDacReadSearch: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the link script had the CAP_DAC_READ_SEARCH capability.' };
	capFowner: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the link script had the CAP_FOWNER capability.' };
	stateOwner: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Who owns the state folder: root, user (the container user) or other.' };
	volumeOwner: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Who owns the volume\'s root folder: root, user (the container user) or other.' };
	capDropChown: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the container drops ALL capabilities or CHOWN, for link failures.' };
	privileged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the container is privileged, for link failures.' };
	usernsMode: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the container sets a user namespace mode, for link failures.' };
	readonlyRootfs: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the container\'s root file system is read-only, for link failures.' };
	runtime: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Fixed category of the container\'s OCI runtime, e.g., runc, crun, gvisor, kata, sysbox or other, for link failures.' };
	errorMessage: { classification: 'CallstackOrException'; purpose: 'FeatureInsight'; comment: 'Error message of a failed stage or of the failed operation that reason names, with command lines reduced to known command names, without paths in parentheses, network addresses, ids and the container user; the telemetry service also redacts paths, URLs and secrets.' };
	enabled: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the chat.agentHost.devContainer.stateVolume.enabled setting is on. The up and userCommands stages are also reported with it off, without error messages, to compare, and linking also runs for containers created with it on.' };
	sample: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the container is for a Dev Container sample.' };
	remote: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the container runs on a remote Docker host through SSH, Tunnel or WSL.' };
};

export function reportDevContainerUserState(telemetryService: ITelemetryService, report: IDevContainerAgentHostUserStateReport, enabled: boolean, sample: boolean, remote: boolean): void {
	telemetryService.publicLog2<DevContainerStateVolumeEvent, DevContainerStateVolumeClassification>('vscodeAgents.devContainer/stateVolume', {
		stage: report.stage,
		outcome: report.outcome,
		reason: report.reason,
		errorCause: report.errorCause,
		lifecycleInUp: report.lifecycleInUp,
		step: report.step,
		target: report.target,
		skipReasons: report.skipReasons || undefined,
		exitCode: report.exitCode,
		restoredFolders: report.restoredFolders,
		movedFolders: report.movedFolders,
		createdFolders: report.createdFolders,
		existingFolders: report.existingFolders,
		skippedFolders: report.skippedFolders,
		scriptUser: report.scriptUser,
		capChown: report.capChown,
		capDacOverride: report.capDacOverride,
		capDacReadSearch: report.capDacReadSearch,
		capFowner: report.capFowner,
		stateOwner: report.stateOwner,
		volumeOwner: report.volumeOwner,
		capDropChown: report.capDropChown,
		privileged: report.privileged,
		usernsMode: report.usernsMode,
		readonlyRootfs: report.readonlyRootfs,
		runtime: report.runtime,
		errorMessage: report.errorMessage,
		enabled,
		sample,
		remote,
	});
}

type DevContainerConnectEvent = {
	success: boolean;
	cancelled: boolean;
	reconnect: boolean;
	source: 'folder' | 'sample' | 'environment';
	initiation: 'user' | 'automatic';
	hostKind: DevContainerHostKind;
	stateVolume: boolean;
	stateVolumeSource: DevContainerStateVolumeSource | undefined;
	credentialForwarding: boolean;
	sandboxed: boolean;
	sample: boolean;
	remote: boolean;
	engine: DevContainerEngine;
	failureStage: DevContainerConnectStage | 'other' | undefined;
	failureCause: DevContainerConnectFailureCause | undefined;
	failureConfigCause: DevContainerConnectConfigFailureCause | undefined;
	engineErrorCode: string | undefined;
	failureCliInstallStep: DevContainerCliInstallStep | undefined;
	durationMs: number;
};

type DevContainerConnectClassification = {
	owner: 'chrmarti';
	comment: 'Reports whether starting a Dev Container and its Agent Host succeeded, what the container is for and how the connection started, to compare reliability with and without the chat.agentHost.devContainer.stateVolume.enabled experiment and to understand how Dev Containers are used.';
	success: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether the Dev Container and its Agent Host started.' };
	cancelled: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether the attempt failed because it was cancelled.' };
	reconnect: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether this is an automatic reconnect rather than the initial connection.' };
	source: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'What the container is for: folder (a folder with a Dev Container configuration), sample (a Dev Container sample) or environment (a Dev Container environment from a base image).' };
	initiation: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'How the connection started: user (by the user, or by an agent the user approved, e.g., selecting the container or opening one of its sessions) or automatic (without user action: connecting a running folder container that discovery found, an environment whose host connected, rebuilding a connection, or restoring one after stopping or removing its container failed). Reconnects keep the value of their connection.' };
	hostKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Where the container runs: local (this computer), ssh, tunnel or wsl.' };
	stateVolume: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether user state was kept on a per-container volume.' };
	stateVolumeSource: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Fixed identifier of what decided stateVolume: setting (an explicit value), configuration (the configured value, which the experiment treatment, if any, matched), assignment (the experiment treatment, which had not reached the configuration yet) or timeout (the configured value, since the treatment did not arrive in time). Not set when the attempt failed before.' };
	credentialForwarding: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the chat.agentHost.devContainer.credentialForwarding.enabled setting is on, which together with sandboxed explains why the Agent Host\'s agentHost.forwardingSetup event reports forwarding as withheld.' };
	sandboxed: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the connection is for sandboxed sessions, which get only the Git identity forwarded.' };
	sample: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the container is for a Dev Container sample.' };
	remote: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the container runs on a remote Docker host through SSH, Tunnel or WSL.' };
	engine: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The container engine that runs the Dev Container: docker, wslc (WSL containers) or appleContainer (Apple container). The requested engine when it is not available.' };
	failureStage: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Fixed identifier of the stage a failed attempt that was not cancelled failed in: readConfig, prepare, mount, up, link, userCommands, agentHostStart, connect, timeout, host (connecting to the SSH, Tunnel or WSL host) or other.' };
	failureCause: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Fixed identifier of why a failed attempt that was not cancelled failed, not the error message: duplicateMount, volume, mount, daemon (Docker not running, recognized in the Dev Container CLI or container engine output, or WSLc not working, see engineErrorCode), config (see failureConfigCause), lifecycle, feature, disk (no space left), memory (out of memory), credentials (Docker credential helper), network, registry (image pull denied, not found or rate limited), platform (image architecture), gpu, port (already allocated), nameConflict (container name in use), runtime (other OCI runtime error), noContainer (expected container not found), build (other image build error) or compose (other Docker Compose up error), all recognized in the Dev Container CLI or container engine output, noResult (the Dev Container CLI exited without a result), stopped, removed or notRunning (container state), engineUnavailable, spawn or system (host system errors), containerCommand or shellExited (commands in the container), unsupportedPlatform, cliInstall, agentHostExit, timeout, relayClosed, relayError, hostConnection, hostNotRunning, hostAuthentication or hostUnsupported (the SSH, Tunnel or WSL host) or other.' };
	failureConfigCause: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'For a failed attempt with failureCause config, the fixed identifier of the configuration error that the Dev Container CLI reported: configNotFound (devcontainer.json not found), configInvalid (devcontainer.json lacks an image, Dockerfile or Docker Compose file, or is not a JSON object), noConfig (no devcontainer.json and no workspace), composeNoWorkspace (Docker Compose without a workspace folder), dockerfileNotFound, serviceNotFound (Docker Compose service not found), composeConfig (docker compose config failed), noImage (no image information), buildKit (--platform or --push without BuildKit), secrets (secrets file unreadable) or envVarName (a variable without an environment variable name).' };
	engineErrorCode: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'For a WSLc attempt that failed for an otherwise unknown reason and whose check afterwards found WSLc not working (failureCause daemon): the fixed error code that WSLc printed, e.g., WSLC_E_SESSION_NOT_FOUND, E_UNEXPECTED, a code with its context such as Wsl/Service/ERROR_TIMEOUT or an HRESULT such as 0x80070005; unknown if it printed none, or timeout if it did not answer.' };
	failureCliInstallStep: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'For a failed attempt with failureCause cliInstall, the fixed identifier of the step of installing the VS Code CLI in the container that failed: prepare (creating its directory), download (downloading it in the container with curl or wget), localDownload (downloading it outside the container after that failed), upload (copying that download into the container), extract or verify (running it). Not set for hosts that predate it.' };
	durationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Duration of the attempt in milliseconds. For the initial connection, reaching the host and selecting the container engine only count when they failed.' };
};

async function hasDevContainerConfiguration(workspaceUri: URI, fileService: IFileService): Promise<boolean> {
	const configurations = await Promise.all(getDevContainerConfigurationUris(workspaceUri).map(uri => fileService.exists(uri)));
	return configurations.some(exists => exists);
}

export async function getDevContainerEnvironment(
	workspaceUris: readonly URI[],
	fileService: IFileService,
	mainService: IDevContainerAgentHostMainService,
): Promise<DevContainerEnvironment> {
	const [{ available }, configurations] = await Promise.all([
		getDevContainerEngines(mainService),
		Promise.all(workspaceUris.map(workspaceUri => hasDevContainerConfiguration(workspaceUri, fileService))),
	]);
	return {
		dockerAvailable: available.includes('docker'),
		wslcAvailable: available.includes('wslc'),
		appleContainerAvailable: available.includes('appleContainer'),
		devContainerFolderCount: configurations.filter(Boolean).length,
	};
}

export async function reportDevContainerEnvironment(
	recentWorkspacesService: ISessionsRecentWorkspacesService,
	getEnvironment: (workspaceUris: readonly URI[]) => Promise<DevContainerEnvironment>,
	configurationService: IConfigurationService,
	telemetryService: ITelemetryService,
): Promise<void> {
	if (telemetryService.telemetryLevel < TelemetryLevel.USAGE) {
		return;
	}
	await waitForState(recentWorkspacesService.historyLoadState, state => state !== 'loading');
	const workspaceUris: URI[] = [];
	const seen = new Set<string>();
	for (const { workspace } of recentWorkspacesService.getRecentWorkspaces()) {
		const folderUri = workspace.folders[0]?.root;
		if (folderUri?.scheme !== Schemas.file) {
			continue;
		}
		const key = getComparisonKey(folderUri);
		if (!seen.has(key)) {
			seen.add(key);
			workspaceUris.push(folderUri);
		}
	}
	const environment = await getEnvironment(workspaceUris);
	telemetryService.publicLog2<DevContainerEnvironmentEvent, DevContainerEnvironmentClassification>(
		'vscodeAgents.devContainer/environment',
		{
			...environment,
			devContainerEnabled: configurationService.getValue<boolean>(DevContainerAgentHostEnabledSettingId),
		},
	);
}

/** Throws when Dev Container Agent Host connections are disabled. */
export function ensureDevContainerAgentHostsEnabled(configurationService: IConfigurationService): void {
	if (!configurationService.getValue<boolean>(DevContainerAgentHostEnabledSettingId)) {
		throw new Error(localize('devContainerAgentHost.disabled', "Dev Container Agent Host connections are not enabled."));
	}
	if (!configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId)) {
		throw new Error(localize('devContainerAgentHost.remoteAgentHostsDisabled', "Remote Agent Host connections are not enabled."));
	}
	if (configurationService.getValue<boolean>('chat.disableAIFeatures') === true) {
		throw new Error(localize('devContainerAgentHost.aiDisabled', "AI features are disabled."));
	}
}

/** How long connecting waits at most for the treatment of {@link DevContainerStateVolumeEnabledSettingId}'s experiment. */
export const DevContainerStateVolumeAssignmentTimeoutMs = 5000;

export type DevContainerStateVolumeSource = 'setting' | 'configuration' | 'assignment' | 'timeout';

/** Requests the treatment of {@link DevContainerStateVolumeEnabledSettingId}'s experiment, which is undefined without one or when requesting it fails. */
export function requestDevContainerStateVolumeTreatment(assignmentService: IWorkbenchAssignmentService): Promise<boolean | undefined> {
	const schema = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfigurationProperties()[DevContainerStateVolumeEnabledSettingId];
	return assignmentService.getTreatmentWithAssignment<boolean>(getConfigurationExperimentName(DevContainerStateVolumeEnabledSettingId, schema?.experiment))
		.then(({ value, hasAssignment }) => {
			// Unused, and with an experiment override, it settles after the value and can still fail.
			hasAssignment.catch(() => { });
			return value;
		}, () => undefined);
}

/**
 * Whether a new Dev Container keeps user state on a volume, see {@link DevContainerStateVolumeEnabledSettingId}. Its
 * experiment's treatment reaches the configuration only once assignments load, which takes a network request when they
 * are not cached, e.g., on the first start after being assigned. So without an explicit value, this waits at most
 * `timeoutMs` for the `treatment`, from {@link requestDevContainerStateVolumeTreatment}, which then decides.
 */
export async function resolveDevContainerStateVolume(configurationService: IConfigurationService, treatment: Promise<boolean | undefined>, timeoutMs: number): Promise<{ readonly enabled: boolean; readonly source: DevContainerStateVolumeSource }> {
	const isExplicit = () => {
		const inspected = configurationService.inspect<boolean>(DevContainerStateVolumeEnabledSettingId);
		return isConfigured(inspected) || inspected.policyValue !== undefined || inspected.memoryValue !== undefined;
	};
	const getValue = () => configurationService.getValue<boolean>(DevContainerStateVolumeEnabledSettingId) === true;
	if (isExplicit()) {
		return { enabled: getValue(), source: 'setting' };
	}
	const resolved = await raceTimeout(treatment.then(value => ({ value })), timeoutMs);
	const configured = getValue();
	if (isExplicit()) {
		return { enabled: configured, source: 'setting' };
	}
	if (!resolved) {
		return { enabled: configured, source: 'timeout' };
	}
	if (typeof resolved.value !== 'boolean') {
		return { enabled: configured, source: 'configuration' };
	}
	return { enabled: resolved.value, source: resolved.value === configured ? 'configuration' : 'assignment' };
}

/**
 * Whether a host has an engine for a source's Dev Container: one that new containers can use, or else the engine of the
 * source's existing container, e.g., WSLc while new containers cannot use it. Only then is the host asked for the latter.
 */
async function isSourceEngineAvailable(service: IDevContainerAgentHostMainService, source: DevContainerAgentHostSource, configurationService: IConfigurationService): Promise<boolean> {
	const { available } = await getDevContainerEngines(service);
	if (getNewDevContainerEngines(available, configurationService).length) {
		return true;
	}
	return available.length > 0 && !!(await getDevContainerEngines(service, source)).existing;
}

/** Returns whether a workspace can be launched using its host's Dev Container service. */
export async function isDevContainerWorkspaceAvailable(
	workspaceUri: URI,
	fileService: IFileService,
	mainService: IDevContainerAgentHostMainService,
	configurationService: IConfigurationService,
): Promise<boolean> {
	if (
		!configurationService.getValue<boolean>(DevContainerAgentHostEnabledSettingId)
		|| !configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId)
		|| configurationService.getValue<boolean>('chat.disableAIFeatures') === true
	) {
		return false;
	}
	const sample = findDevContainerSample(workspaceUri);
	if (sample) {
		return areDevContainerSamplesEnabled(configurationService) && await isSourceEngineAvailable(mainService, { sampleId: sample.id }, configurationService);
	}
	if (workspaceUri.scheme !== Schemas.file && workspaceUri.scheme !== AGENT_HOST_SCHEME) {
		return false;
	}
	return await hasDevContainerConfiguration(workspaceUri, fileService) && await isSourceEngineAvailable(mainService, devContainerSourcePath(workspaceUri), configurationService);
}

/** The engine requested for a new Dev Container is not available. */
class UnavailableDevContainerEngineError extends Error {
	constructor(readonly engine: DevContainerEngine) {
		super(engine === 'wslc'
			? localize('devContainerEngine.wslcUnavailable', "WSL containers (wslc) are not available on the machine that runs this Dev Container.")
			: engine === 'appleContainer'
				? localize('devContainerEngine.appleContainerUnavailable', "Apple container is not available on the machine that runs this Dev Container.")
				: localize('devContainerEngine.dockerUnavailable', "Docker is not available on the machine that runs this Dev Container."));
	}
}

/**
 * Selects the container engine of a Dev Container. Its existing container keeps its engine. Otherwise the `requested`
 * engine, which must be available, is used, also one that new containers cannot use (see `isNewEngineEnabled`), since
 * only remembered engines of existing containers request it then. A new one gets the engine of
 * {@link DevContainerEngineSettingId}, or the first available engine, Docker first, when that is not available, where
 * only engines that `isNewEngineEnabled` accepts count. With `ask`, `pick` lets the user choose when more than one engine
 * is available, and dismissing it cancels; without `pick`, `ask` prefers Docker.
 */
export async function resolveDevContainerEngine(engines: IDevContainerEngines, setting: unknown, pick: ((engines: readonly DevContainerEngine[]) => Promise<DevContainerEngine | undefined>) | undefined, requested?: DevContainerEngine, isNewEngineEnabled: (engine: DevContainerEngine) => boolean = () => true): Promise<DevContainerEngine> {
	if (engines.existing) {
		return engines.existing;
	}
	if (requested) {
		if (!engines.available.includes(requested)) {
			throw new UnavailableDevContainerEngineError(requested);
		}
		return requested;
	}
	const available = engines.available.filter(isNewEngineEnabled);
	const [first] = available;
	if (!first) {
		// Connecting reports that Docker is not available.
		return 'docker';
	}
	if (setting === 'ask' && pick && available.length > 1) {
		const picked = await pick(available);
		if (!picked) {
			throw new CancellationError();
		}
		return picked;
	}
	const preferred: DevContainerEngine = isDevContainerEngine(setting) ? setting : 'docker';
	return available.includes(preferred) ? preferred : first;
}

/** The remote host is too old for Dev Containers. */
class UnsupportedDevContainerHostError extends NonReconnectableTransportError { }

function getHostConnectFailureCause(error: unknown): DevContainerConnectFailureCause {
	if (error instanceof UnsupportedDevContainerHostError) {
		return 'hostUnsupported';
	}
	if (error instanceof NonReconnectableTransportError) {
		switch (error.reason) {
			case AgentHostTransportFailureReason.AuthenticationFailed:
			case AgentHostTransportFailureReason.SSHAuthenticationFailed:
				return 'hostAuthentication';
			case AgentHostTransportFailureReason.HostNotRunning:
				return 'hostNotRunning';
		}
	}
	return 'hostConnection';
}

export class RemoteDevContainerService extends Disposable implements IDevContainerAgentHostMainService {
	declare readonly _serviceBrand: undefined;
	private readonly _messages = this._register(new Emitter<IRelayMessage>());
	readonly onDidRelayMessage = this._messages.event;
	private readonly _relayActivity = this._register(new Emitter<string>());
	readonly onDidRelayActivity = this._relayActivity.event;
	private readonly _relayClose = this._register(new Emitter<string>());
	readonly onDidRelayClose = this._relayClose.event;
	private readonly _close = this._register(new Emitter<string>());
	readonly onDidCloseConnection = this._close.event;
	private readonly _output = this._register(new Emitter<IDevContainerAgentHostOutput>());
	readonly onDidOutput = this._output.event;
	private readonly _sandboxSupport = this._register(new Emitter<IDevContainerAgentHostSandboxSupport>());
	readonly onDidChangeSandboxSupport = this._sandboxSupport.event;
	private readonly _userState = this._register(new Emitter<IDevContainerAgentHostUserStateReport>());
	readonly onDidReportUserState = this._userState.event;
	private readonly _connectFailure = this._register(new Emitter<IDevContainerAgentHostConnectFailure>());
	readonly onDidFailConnect = this._connectFailure.event;
	private readonly _connections = new Map<string, { store: DisposableStore; tokenSource: CancellationTokenSource; service?: IDevContainerAgentHostMainService }>();
	private _disposed = false;

	constructor(
		private readonly _resolveService: (token: CancellationToken) => Promise<IDevContainerAgentHostMainService>,
		private readonly _logService: ILogService,
	) {
		super();
	}

	async isDockerAvailable(): Promise<boolean> {
		return (await this._resolveService(CancellationToken.None)).isDockerAvailable();
	}

	async getEngines(source?: DevContainerAgentHostSource): Promise<IDevContainerEngines> {
		return getDevContainerEngines(await this._resolveService(CancellationToken.None), source);
	}

	/** Resolves the host's service, reporting a failure to reach it, other than cancellation, for the connection. */
	async resolveHost(connectionId: string, token: CancellationToken): Promise<IDevContainerAgentHostMainService> {
		try {
			return await this._resolveService(token);
		} catch (error) {
			if (!isCancellationError(error) && !token.isCancellationRequested) {
				this._connectFailure.fire({ connectionId, stage: 'host', cause: getHostConnectFailureCause(error) });
			}
			throw error;
		}
	}

	async connect(config: IDevContainerAgentHostConfig) {
		if (this._connections.has(config.connectionId)) {
			await this.disconnect(config.connectionId);
		}
		if (this._disposed) {
			throw new CancellationError();
		}
		const store = new DisposableStore();
		const entry: { store: DisposableStore; tokenSource: CancellationTokenSource; service?: IDevContainerAgentHostMainService } = {
			store,
			tokenSource: store.add(new CancellationTokenSource()),
		};
		this._connections.set(config.connectionId, entry);
		try {
			const service = await this.resolveHost(config.connectionId, entry.tokenSource.token);
			if (entry.tokenSource.token.isCancellationRequested) {
				throw new CancellationError();
			}
			entry.service = service;
			store.add(Event.filter(service.onDidRelayMessage, event => event.connectionId === config.connectionId)(event => this._messages.fire(event)));
			store.add(Event.filter(service.onDidRelayActivity, id => id === config.connectionId)(id => this._relayActivity.fire(id)));
			store.add(Event.filter(service.onDidRelayClose, id => id === config.connectionId)(id => this._relayClose.fire(id)));
			store.add(Event.filter(service.onDidCloseConnection, id => id === config.connectionId)(id => this._close.fire(id)));
			store.add(Event.filter(service.onDidOutput, event => event.connectionId === config.connectionId)(event => this._output.fire(event)));
			if (service.onDidChangeSandboxSupport) {
				store.add(Event.filter(service.onDidChangeSandboxSupport, event => event.connectionId === config.connectionId)(event => this._sandboxSupport.fire(event)));
			}
			if (service.onDidReportUserState) {
				store.add(Event.filter(service.onDidReportUserState, event => event.connectionId === config.connectionId)(event => this._userState.fire(event)));
			}
			if (service.onDidFailConnect) {
				store.add(Event.filter(service.onDidFailConnect, event => event.connectionId === config.connectionId)(event => this._connectFailure.fire(event)));
			}
			return await service.connect(config);
		} catch (error) {
			if (this._connections.get(config.connectionId) === entry) {
				await this.disconnect(config.connectionId);
			}
			throw error;
		}
	}

	async relaySend(connectionId: string, message: string): Promise<void> {
		const service = this._connections.get(connectionId)?.service;
		if (!service) {
			throw new Error(`Dev Container relay '${connectionId}' is not connected.`);
		}
		await service.relaySend(connectionId, message);
	}

	async disconnect(connectionId: string): Promise<void> {
		const entry = this._connections.get(connectionId);
		if (!entry) {
			return;
		}
		this._connections.delete(connectionId);
		entry.tokenSource.cancel();
		try {
			await entry.service?.disconnect(connectionId);
		} finally {
			entry.store.dispose();
		}
	}

	async stopContainer(workspaceFolder: DevContainerAgentHostSource): Promise<boolean> {
		return (await this._resolveService(CancellationToken.None)).stopContainer(workspaceFolder);
	}

	async removeContainer(workspaceFolder: DevContainerAgentHostSource): Promise<boolean> {
		return (await this._resolveService(CancellationToken.None)).removeContainer(workspaceFolder);
	}

	override dispose(): void {
		this._disposed = true;
		for (const id of this._connections.keys()) {
			void this.disconnect(id).catch(error => this._logService.warn('[DevContainerAgentHostConnector] Failed to disconnect remote container', error));
		}
		super.dispose();
	}
}

function getDevContainerOutputChannel(workspaceUri: URI, label: string): string {
	const sha = new StringSHA1();
	sha.update(getComparisonKey(workspaceUri));
	const channelId = `devContainer.${sha.digest()}`;
	const registry = Registry.as<IOutputChannelRegistry>(Extensions.OutputChannels);
	if (!registry.getChannel(channelId)) {
		registry.registerChannel({
			id: channelId,
			label: localize('devContainerOutputChannel', "Dev Container ({0})", label),
			log: false,
			languageId: 'log',
		});
	}
	return channelId;
}

class DevContainerOutputWriter extends Disposable {
	private readonly _channelId: string;
	private readonly _connectionIds = new Set<string>();

	constructor(
		mainService: IDevContainerAgentHostMainService,
		connectionId: string,
		workspaceUri: URI,
		label: string,
		description: string,
		private readonly _outputService: IOutputService,
	) {
		super();
		this._connectionIds.add(connectionId);
		this._channelId = getDevContainerOutputChannel(workspaceUri, label);

		this.appendHeading(description);
		this._register(mainService.onDidOutput(output => {
			if (this._connectionIds.has(output.connectionId)) {
				this._append(output.data);
			}
		}));
	}

	/** Marks where the output of starting the Dev Container begins. */
	appendHeading(description: string): void {
		this._append(localize('devContainerOutputStarting', "\n--- Starting Dev Container for {0} ---\n", description));
	}

	addConnection(connectionId: string): void {
		this._connectionIds.add(connectionId);
	}

	removeConnection(connectionId: string): void {
		this._connectionIds.delete(connectionId);
	}

	reveal(): Promise<void> {
		return this._outputService.showChannel(this._channelId, true);
	}

	private _append(value: string): void {
		this._outputService.getChannel(this._channelId)?.append(value);
	}
}

export class DevContainerAgentHostConnector extends Disposable implements IDevContainerAgentHostConnector {
	private readonly _sandboxSupport = this._register(new Emitter<{ readonly workspaceUri: URI; readonly supported: boolean }>());
	readonly onDidChangeSandboxSupport = this._sandboxSupport.event;
	private readonly _mainService: IDevContainerAgentHostMainService;
	private readonly _clientForwardingService: IAgentHostClientForwardingMainService;

	constructor(
		@ISharedProcessService sharedProcessService: ISharedProcessService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IEnvironmentService private readonly _environmentService: IEnvironmentService,
		@IOutputService private readonly _outputService: IOutputService,
		@IFileService private readonly _fileService: IFileService,
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@ISessionsProvidersService private readonly _sessionsProvidersService: ISessionsProvidersService,
		@IRequestService private readonly _requestService: IRequestService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IQuickInputService private readonly _quickInputService: IQuickInputService,
		@IWorkbenchAssignmentService private readonly _assignmentService: IWorkbenchAssignmentService,
		@IWorkspaceTrustManagementService private readonly _workspaceTrustManagementService: IWorkspaceTrustManagementService,
	) {
		super();
		this._mainService = ProxyChannel.toService<IDevContainerAgentHostMainService>(
			sharedProcessService.getChannel(DEV_CONTAINER_AGENT_HOST_CHANNEL),
		);
		this._clientForwardingService = ProxyChannel.toService<IAgentHostClientForwardingMainService>(sharedProcessService.getChannel(AGENT_HOST_CLIENT_FORWARDING_CHANNEL));
	}

	async isAvailable(workspaceUri: URI): Promise<boolean> {
		if (workspaceUri.scheme === Schemas.file || findDevContainerSample(workspaceUri)) {
			return isDevContainerWorkspaceAvailable(workspaceUri, this._fileService, this._mainService, this._configurationService);
		}
		// Environments exist already and keep their engine, also WSLc while new containers cannot use it; see environmentHosts for creating them.
		if (isLocalDevContainerEnvironment(workspaceUri)) {
			return areDevContainerEnvironmentsEnabled(this._configurationService) && await isDevContainerEngineAvailable(this._mainService);
		}
		const entry = getDevContainerSourceEntry(workspaceUri, this._remoteAgentHostService);
		const connection = entry && this._remoteAgentHostService.getConnection(getEntryAddress(entry));
		if (findDevContainerEnvironment(workspaceUri)) {
			return !!connection && areDevContainerEnvironmentsEnabled(this._configurationService) && supportsAgentHostDevContainerEnvironments(connection.initializeResult.get())
				&& !!connection.devContainerService && await isDevContainerEngineAvailable(connection.devContainerService);
		}
		return !!connection && supportsAgentHostDevContainers(connection.initializeResult.get()) && !!connection.devContainerService
			&& await isDevContainerWorkspaceAvailable(workspaceUri, this._fileService, connection.devContainerService, this._configurationService);
	}

	isLocalContainerEngineAvailable(): Promise<boolean> {
		return isNewDevContainerEngineAvailable(this._mainService, this._configurationService);
	}

	async listLocalFolderContainers(): Promise<readonly IDevContainerHostFolderContainer[]> {
		return await this._mainService.listFolderContainers?.() ?? [];
	}

	/**
	 * The engine of the folder's running container on its host, undefined when none runs or the host can't tell. Hosts
	 * list a folder once, with Docker when both engines run one of its containers, and older hosts list only Docker's.
	 */
	private async _findRunningFolderContainerEngine(workspaceUri: URI, token: CancellationToken): Promise<DevContainerEngine | undefined> {
		let folder = workspaceUri;
		let containers: readonly IDevContainerHostFolderContainer[];
		if (workspaceUri.scheme === Schemas.file) {
			containers = await this.listLocalFolderContainers();
		} else {
			const connection = await resolveDevContainerSourceConnection(workspaceUri, this._remoteAgentHostService, this._sessionsProvidersService, token);
			const service = connection.devContainerService;
			if (!supportsAgentHostDevContainerFolderContainers(connection.initializeResult.get()) || !service?.listFolderContainers) {
				return undefined;
			}
			containers = await raceCancellationError(service.listFolderContainers(), token);
			// eslint-disable-next-line local/code-agent-host-uri-mapping -- compares with the host's file URIs of its folders
			folder = fromAgentHostUri(workspaceUri);
		}
		const running = containers.find(container => container.running && isEqual(URI.parse(container.folder), folder));
		return running ? running.engine ?? 'docker' : undefined;
	}

	/** Whether this computer's Docker engine has the environment's volume; a lookup that fails or stalls counts as no. */
	private async _hasLocalEnvironmentVolume(environmentId: string, token: CancellationToken): Promise<boolean> {
		const lookup = (this._mainService.hasEnvironmentVolume?.(environmentId) ?? Promise.resolve(false)).catch(error => {
			this._logService.warn('[DevContainerAgentHostConnector] Failed to look up the environment volume on this computer', error);
			return false;
		});
		return await raceCancellationError(raceTimeout(lookup, DevContainerEnvironmentVolumeLookupTimeoutMs), token) ?? false;
	}

	getEnvironment(workspaceUris: readonly URI[]): Promise<DevContainerEnvironment> {
		return getDevContainerEnvironment(workspaceUris, this._fileService, this._mainService);
	}

	showLog(workspaceUri: URI): Promise<void> {
		return this._outputService.showChannel(getDevContainerOutputChannel(workspaceUri, this._getOutputLabel(workspaceUri)), true);
	}

	/** Environments are named after their host, workspaces after their folder. */
	private _getOutputLabel(workspaceUri: URI): string {
		if (isLocalDevContainerEnvironment(workspaceUri)) {
			return localize('devContainerEnvironment.thisComputer', "This Computer");
		}
		return findDevContainerEnvironment(workspaceUri)
			? getDevContainerSourceEntry(workspaceUri, this._remoteAgentHostService)?.name ?? workspaceUri.authority
			: basename(workspaceUri);
	}

	async stopContainer(workspaceUri: URI): Promise<boolean> {
		const service = await this._resolveWorkspaceService(workspaceUri, CancellationToken.None);
		return service.stopContainer(this._getSource(workspaceUri));
	}

	async removeContainer(workspaceUri: URI): Promise<boolean> {
		const service = await this._resolveWorkspaceService(workspaceUri, CancellationToken.None);
		return service.removeContainer(this._getSource(workspaceUri));
	}

	private _getSource(workspaceUri: URI): DevContainerAgentHostSource {
		const sample = findDevContainerSample(workspaceUri);
		const environment = findDevContainerEnvironment(workspaceUri);
		return sample ? { sampleId: sample.id } : environment ? { environmentId: environment.environmentId } : devContainerSourcePath(workspaceUri);
	}

	private async _resolveWorkspaceService(workspaceUri: URI, token: CancellationToken): Promise<IDevContainerAgentHostMainService> {
		if (workspaceUri.scheme === Schemas.file || findDevContainerSample(workspaceUri) || isLocalDevContainerEnvironment(workspaceUri)) {
			return this._mainService;
		}
		const connection = await resolveDevContainerSourceConnection(workspaceUri, this._remoteAgentHostService, this._sessionsProvidersService, token);
		return this._getHostService(workspaceUri, connection);
	}

	/** Environments follow their host's connection: relay reconnections must not reconnect a disconnected host. */
	private _resolveConnectedHostService(workspaceUri: URI): IDevContainerAgentHostMainService {
		const entry = getDevContainerSourceEntry(workspaceUri, this._remoteAgentHostService);
		const connection = entry && this._remoteAgentHostService.getConnection(getEntryAddress(entry));
		if (!connection) {
			throw new NonReconnectableTransportError(localize('devContainerEnvironment.hostDisconnected', "The host of this Dev Container is not connected."));
		}
		return this._getHostService(workspaceUri, connection);
	}

	private _getHostService(workspaceUri: URI, connection: IAgentConnection): IDevContainerAgentHostMainService {
		if (findDevContainerEnvironment(workspaceUri)) {
			if (!supportsAgentHostDevContainerEnvironments(connection.initializeResult.get()) || !connection.devContainerService) {
				throw new UnsupportedDevContainerHostError(localize('devContainerEnvironment.unsupportedHost', "This remote Agent Host does not support Dev Container environments. Update Velocity on the remote machine."));
			}
			return connection.devContainerService;
		}
		if (!supportsAgentHostDevContainers(connection.initializeResult.get()) || !connection.devContainerService) {
			throw new UnsupportedDevContainerHostError(localize('devContainerAgentHost.unsupportedHost', "This remote Agent Host does not support Dev Container sessions. Update Velocity on the remote machine."));
		}
		return connection.devContainerService;
	}

	private _ensureEnabled(environment: boolean): void {
		ensureDevContainerAgentHostsEnabled(this._configurationService);
		if (environment && !areDevContainerEnvironmentsEnabled(this._configurationService)) {
			throw new Error(localize('devContainerEnvironment.disabled', "Dev Container environments are not enabled."));
		}
	}

	private async _resolveEngine(service: IDevContainerAgentHostMainService, source: DevContainerAgentHostSource, name: string, token: CancellationToken, options: IDevContainerEngineOptions | undefined): Promise<DevContainerEngine> {
		const engines = await raceCancellationError(getDevContainerEngines(service, source), token);
		const pick = options?.promptForEngine === false ? undefined : async (available: readonly DevContainerEngine[]) => {
			const items = available.map((engine): IQuickPickItem & { readonly engine: DevContainerEngine } => engine === 'wslc'
				? { engine, label: 'WSLc', description: localize('devContainerEngine.wslcDescription', "WSL containers") }
				: engine === 'appleContainer'
					? { engine, label: 'Apple container' }
					: { engine, label: 'Docker' });
			const picked = await this._quickInputService.pick(items, {
				placeHolder: localize('devContainerEngine.pick', "Select the container engine for '{0}'", name),
				ignoreFocusLost: true,
			}, token);
			// WSLc or Apple's container may have been turned off while the pick was open, e.g., by an experiment. Docker is
			// available, as the pick lists several engines and the others are only on Windows or only on macOS.
			return picked && !isNewDevContainerEngineEnabled(picked.engine, this._configurationService) ? 'docker' : picked?.engine;
		};
		return resolveDevContainerEngine(engines, this._configurationService.getValue(DevContainerEngineSettingId), pick, options?.engine, engine => isNewDevContainerEngineEnabled(engine, this._configurationService));
	}

	async createConnection(workspaceUri: URI, address: string, token: CancellationToken, options?: IDevContainerAgentHostConnectionOptions): Promise<IDevContainerAgentHostConnection> {
		const sample = findDevContainerSample(workspaceUri);
		const environment = findDevContainerEnvironment(workspaceUri);
		this._ensureEnabled(!!environment);
		const sourceEntry = getDevContainerSourceEntry(workspaceUri, this._remoteAgentHostService);
		const localEnvironment = isLocalDevContainerEnvironment(workspaceUri);
		if (workspaceUri.scheme !== Schemas.file && !sourceEntry && !sample && !localEnvironment) {
			throw new Error(localize('devContainerAgentHost.workspaceRequired', "Dev Container Agent Hosts require a local, SSH, Tunnel, or WSL workspace."));
		}
		const requireRunning = !!options?.requireRunning && !sample && !environment;
		// Checked here too, so that a container that isn't running is neither revealed nor reported as a failed connection.
		const runningEngine = requireRunning ? await this._findRunningFolderContainerEngine(workspaceUri, token) : undefined;
		if (requireRunning && !runningEngine) {
			throw new Error(localize('devContainerAgentHost.notRunning', "The Dev Container of '{0}' is not running.", basename(workspaceUri)));
		}
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const remoteService = sourceEntry ? new RemoteDevContainerService(async token => environment ? this._resolveConnectedHostService(workspaceUri) : this._resolveWorkspaceService(workspaceUri, token), this._logService) : undefined;
		const mainService = remoteService ?? this._mainService;
		const connectionId = generateUuid();
		// Reconnecting without user action must not start a container that stopped meanwhile either.
		const source = sample ? { sampleId: sample.id }
			: environment ? { environmentId: environment.environmentId, image: devContainerEnvironmentImage }
				: { workspaceFolder: devContainerSourcePath(workspaceUri), ...(requireRunning ? { requireRunning } : {}) };
		// Each environment on a host needs its own name, which its connection shows, e.g., in the chat input.
		const name = (environment ? options?.name?.trim() : undefined)
			|| (environment && sourceEntry ? localize('devContainerEnvironment.connectionName', "Dev Container on {0}", sourceEntry.name)
				: localEnvironment ? localize('devContainerEnvironment.localConnectionName', "Dev Container on This Computer")
					: sourceEntry ? `${basename(workspaceUri)} Dev Container (${sourceEntry.name})` : `${basename(workspaceUri)} Dev Container`);
		// The host and the log name an environment as it is currently renamed, read on every connect to follow later renames.
		// A rename the host would reject, e.g., with a NUL character, falls back to the environment's name, so it cannot block connecting.
		const hostName = () => {
			const renamed = environment ? this._remoteAgentHostService.getDisplayNameOverride(address) : undefined;
			return renamed !== undefined && isValidDevContainerConnectionName(renamed) ? renamed : name;
		};
		let heading = environment ? hostName() : workspaceUri.fsPath;
		const connectionStore = new DisposableStore();
		const outputWriter = connectionStore.add(new DevContainerOutputWriter(mainService, connectionId, workspaceUri, this._getOutputLabel(workspaceUri), heading, this._outputService));
		// Whether each connection keeps user state on a volume.
		const connectionIds = new Map<string, boolean>();
		const failures = new Map<string, IDevContainerAgentHostConnectFailure>();
		const cancellationListener = token.onCancellationRequested(() => {
			void mainService.disconnect(connectionId).catch(error => {
				this._logService.warn('[DevContainerAgentHostConnector] Failed to cancel connection', error);
			});
		});
		// The engine of the first connection, which reconnections keep, since the container holds the Agent Host's sessions.
		let engine: DevContainerEngine = 'docker';
		const connect = async (config: IDevContainerAgentHostConfig, reconnect: boolean, prepare?: () => Promise<void>) => {
			// Requested before preparing, which overlaps loading assignments.
			const stateVolumeAssignmentsLoaded = requestDevContainerStateVolumeTreatment(this._assignmentService);
			let persistUserState = this._configurationService.getValue<boolean>(DevContainerStateVolumeEnabledSettingId) === true;
			let stateVolumeSource: DevContainerStateVolumeSource | undefined;
			connectionIds.set(config.connectionId, persistUserState);
			const stopWatch = StopWatch.create(false);
			const report = (success: boolean, cancelled: boolean) => this._telemetryService.publicLog2<DevContainerConnectEvent, DevContainerConnectClassification>('vscodeAgents.devContainer/connect', {
				success,
				cancelled,
				reconnect,
				source: sample ? 'sample' : environment ? 'environment' : 'folder',
				initiation: options?.automatic ? 'automatic' : 'user',
				hostKind: getDevContainerHostKind(sourceEntry),
				stateVolume: persistUserState,
				stateVolumeSource,
				credentialForwarding: this._configurationService.getValue<boolean>(DevContainerCredentialForwardingEnabledSettingId) !== false,
				sandboxed: !!options?.sandboxEnabled,
				sample: !!sample,
				remote: !!sourceEntry,
				engine,
				// Hosts without the failure event, e.g., older remote hosts, and failures before the attempt starts report other.
				failureStage: success || cancelled ? undefined : failures.get(config.connectionId)?.stage ?? 'other',
				failureCause: success || cancelled ? undefined : failures.get(config.connectionId)?.cause ?? 'other',
				failureConfigCause: success || cancelled ? undefined : failures.get(config.connectionId)?.configCause,
				engineErrorCode: success || cancelled ? undefined : failures.get(config.connectionId)?.engineErrorCode,
				failureCliInstallStep: success || cancelled ? undefined : failures.get(config.connectionId)?.cliInstallStep,
				durationMs: stopWatch.elapsed(),
			});
			try {
				if (prepare) {
					await prepare();
					// Cancelling during the preparation must not start the connection, which the cancellation could no longer stop.
					if (token.isCancellationRequested) {
						throw new CancellationError();
					}
					// The duration of a successful preparation, which can include the user selecting the engine, does not count.
					stopWatch.reset();
				}
				// Decided on every connect, so a container created on reconnect follows the current setting. Once loaded, the
				// treatment is requested again, since assignments can change while preparing, e.g., while the user picks the engine.
				const stateVolumeTreatment = stateVolumeAssignmentsLoaded.then(() => requestDevContainerStateVolumeTreatment(this._assignmentService));
				const stateVolume = resolveDevContainerStateVolume(this._configurationService, stateVolumeTreatment, DevContainerStateVolumeAssignmentTimeoutMs);
				({ enabled: persistUserState, source: stateVolumeSource } = await (reconnect ? stateVolume : raceCancellationError(stateVolume, token)));
				connectionIds.set(config.connectionId, persistUserState);
				// Connecting can run the folder's lifecycle commands on its host, e.g., initializeCommand. Checked right before every
				// connection, including relay reconnects, since the folder's trust can be revoked after its sessions started.
				// Environments have no folder, they start from a fixed image.
				if (!environment) {
					const trust = this._workspaceTrustManagementService.getUriTrustInfo(workspaceUri);
					// Cancelling meanwhile must not start the container; relay reconnects outlive the initial connection's token.
					if (!(await (reconnect ? trust : raceCancellationError(trust, token))).trusted) {
						throw new NonReconnectableTransportError(localize('devContainerAgentHost.untrustedFolder', "Cannot connect to the Dev Container of '{0}' because its folder is not trusted.", basename(workspaceUri)));
					}
				}
				// Docker is omitted for hosts that predate other engines.
				const connected = await mainService.connect({ ...config, ...(persistUserState ? { persistUserState } : {}), ...(engine !== 'docker' ? { engine } : {}) });
				report(true, false);
				return connected;
			} catch (error) {
				report(false, isCancellationError(error) || (!reconnect && token.isCancellationRequested));
				throw error;
			} finally {
				failures.delete(config.connectionId);
			}
		};
		try {
			if (mainService.onDidChangeSandboxSupport) {
				connectionStore.add(mainService.onDidChangeSandboxSupport(event => {
					if (connectionIds.has(event.connectionId)) {
						this._sandboxSupport.fire({ workspaceUri, supported: event.supported });
					}
				}));
			}
			if (mainService.onDidFailConnect) {
				connectionStore.add(mainService.onDidFailConnect(event => {
					if (connectionIds.has(event.connectionId)) {
						failures.set(event.connectionId, event);
					}
				}));
			}
			if (mainService.onDidReportUserState) {
				connectionStore.add(mainService.onDidReportUserState(event => {
					const persistUserState = connectionIds.get(event.connectionId);
					if (persistUserState !== undefined) {
						reportDevContainerUserState(this._telemetryService, event, persistUserState, !!sample, !!sourceEntry);
					}
				}));
			}
			let result = await connect({
				connectionId,
				...source,
				name: hostName(),
				resume: options?.resume ?? true,
				...(options?.sandboxEnabled !== undefined ? { sandboxEnabled: options.sandboxEnabled } : {}),
			}, false, async () => {
				// Getting the engines of a remote container reaches its host, which the first attempt reports failing.
				await remoteService?.resolveHost(connectionId, token);
				try {
					// Connections without user action use the engine of the running container that discovery found, and never ask.
					engine = runningEngine ?? await this._resolveEngine(mainService, this._getSource(workspaceUri), hostName(), token, options);
				} catch (error) {
					if (error instanceof UnavailableDevContainerEngineError) {
						engine = error.engine;
						failures.set(connectionId, { connectionId, stage: 'prepare', cause: 'engineUnavailable' });
					}
					throw error;
				}
			});
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			// Dev Containers opens an environment's volume in this computer's Docker engine, which is a WSL distribution's only
			// when it has the volume, as with Docker Desktop.
			const volumeOnLocalDockerEngine = environment && sourceEntry?.connection.type === RemoteAgentHostEntryType.WSL
				? await this._hasLocalEnvironmentVolume(environment.environmentId, token)
				: undefined;

			let seed = true;
			const establish = async (): Promise<IRelayConnectionHandle> => {
				if (seed) {
					seed = false;
					// The initial relay is owned by the connection cancellation and teardown path below.
					return { connectionId };
				}

				try {
					this._ensureEnabled(!!environment);
				} catch (error) {
					throw new NonReconnectableTransportError(error instanceof Error ? error.message : String(error));
				}
				if (!sourceEntry && !sample && !localEnvironment && !await this._fileService.exists(workspaceUri)) {
					throw new NonReconnectableTransportError('Dev Container workspace folder no longer exists.');
				}

				const reconnectConnectionId = generateUuid();
				outputWriter.addConnection(reconnectConnectionId);
				const reconnectName = hostName();
				// After a rename, the output that follows is headed with the new name.
				if (environment && reconnectName !== heading) {
					heading = reconnectName;
					outputWriter.appendHeading(heading);
				}
				try {
					result = await connect({
						connectionId: reconnectConnectionId,
						...source,
						name: reconnectName,
						resume: false,
						...(options?.sandboxEnabled !== undefined ? { sandboxEnabled: options.sandboxEnabled } : {}),
					}, true);
					return {
						connectionId: reconnectConnectionId,
						close: async () => {
							connectionIds.delete(reconnectConnectionId);
							outputWriter.removeConnection(reconnectConnectionId);
							await mainService.disconnect(reconnectConnectionId);
						},
					};
				} catch (error) {
					connectionIds.delete(reconnectConnectionId);
					outputWriter.removeConnection(reconnectConnectionId);
					if (isCancellationError(error)) {
						throw new NonReconnectableTransportError('Dev Container Agent Host connection was cancelled.');
					}
					throw error;
				}
			};
			const transportFactory = () => {
				const createLogger = (activeConnectionId: string) => this._configurationService.getValue<boolean>(AgentHostAhpJsonlLoggingSettingId)
					? this._instantiationService.createInstance(AhpJsonlLogger, {
						logsHome: this._environmentService.logsHome,
						logId: address,
						connectionId: activeConnectionId,
						transport: 'devcontainer',
					})
					: undefined;
				return new ReconnectingRelayTransport(
					establish,
					mainService,
					createLogger,
					this._logService,
					'[DevContainerRelayTransport]',
					AgentHostClientConnectionKind.DevContainer,
				);
			};
			return {
				address,
				// Not the renamed name the host echoes, which would become the default name and outlast clearing the rename.
				name,
				hostWorkspaceFolder: result.hostWorkspaceFolder,
				repository: result.repository,
				engine,
				volumeOnLocalDockerEngine,
				sandboxSupported: result.sandboxSupported,
				clientCertificates: remoteService ? undefined : {
					isEnabled: () => result.sharesClientNetwork === true && this._configurationService.getValue<boolean>('http.systemCertificates') !== false,
					loadCertificates: () => this._requestService.loadCertificates(),
				},
				clientProxy: remoteService ? undefined : this._instantiationService.createInstance(AgentHostClientProxy, () => result.sharesClientNetwork === true, env),
				clientForwarding: connectionStore.add(new AgentHostClientForwarding(this._clientForwardingService, {
					// Sandboxed containers get only the Git identity, as before.
					forwardCredentials: () => !options?.sandboxEnabled && this._configurationService.getValue<boolean>(DevContainerCredentialForwardingEnabledSettingId) !== false,
					onDidChangeForwardCredentials: Event.signal(Event.filter(this._configurationService.onDidChangeConfiguration, e => e.affectsConfiguration(DevContainerCredentialForwardingEnabledSettingId))),
					folder: workspaceUri.scheme === Schemas.file ? workspaceUri.fsPath : undefined,
				})),
				transportFactory,
				transportDisposable: combinedDisposable(
					connectionStore,
					toDisposable(() => {
						void mainService.disconnect(connectionId).catch(error => {
							this._logService.warn('[DevContainerAgentHostConnector] Failed to disconnect transport', error);
						});
					}),
					toDisposable(() => remoteService?.dispose()),
				),
				workspaceUri: URI.from({
					scheme: AGENT_HOST_SCHEME,
					authority: agentHostAuthority(address),
					path: result.remoteWorkspaceFolder,
				}),
				defaultDirectory: result.remoteWorkspaceFolder,
			};
		} catch (error) {
			try {
				// Connections that require a running container are made without user action or fall back quietly.
				if (!token.isCancellationRequested && !isCancellationError(error) && !requireRunning) {
					await outputWriter.reveal();
				}
			} finally {
				connectionStore.dispose();
				try {
					await mainService.disconnect(connectionId);
				} finally {
					remoteService?.dispose();
				}
			}
			throw error;
		} finally {
			cancellationListener.dispose();
		}
	}
}

class DevContainerAgentHostConnectorContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'sessions.contrib.devContainerAgentHostConnector';

	constructor(
		@IDevContainerAgentHostService service: IDevContainerAgentHostService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ISessionsRecentWorkspacesService recentWorkspacesService: ISessionsRecentWorkspacesService,
		@IConfigurationService configurationService: IConfigurationService,
		@ITelemetryService telemetryService: ITelemetryService,
		@ILogService logService: ILogService,
		@ILanguageModelToolsService toolsService: ILanguageModelToolsService,
		@IHostService hostService: IHostService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		const connector = this._register(instantiationService.createInstance(DevContainerAgentHostConnector));
		this._register(service.registerConnector(connector));
		// Editor windows open and close the containers of folders while this window is in the background.
		this._register(hostService.onDidChangeFocus(focused => {
			if (focused) {
				service.refreshFolderContainers().catch(error => logService.warn('[DevContainerAgentHostConnector] Failed to list folder Dev Containers', error));
			}
		}));
		const createDevContainer = instantiationService.createInstance(CreateDevContainerTool);
		this._register(createDevContainer.bindHostAvailableContext(contextKeyService));
		this._register(toolsService.registerTool(createDevContainer.getToolData(), createDevContainer));
		void reportDevContainerEnvironment(
			recentWorkspacesService,
			workspaceUris => connector.getEnvironment(workspaceUris),
			configurationService,
			telemetryService,
		).catch(error => logService.warn('[DevContainerAgentHostConnector] Failed to report Dev Container environment telemetry', error));
	}
}

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	properties: {
		[DevContainerAgentHostEnabledSettingId]: {
			type: 'boolean',
			description: localize('chat.agentHost.devContainer.enabled', "Enable running Agent Host sessions in Dev Containers."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			experiment: { mode: 'auto' },
		},
		[DevContainerWorktreeEnabledSettingId]: {
			type: 'boolean',
			description: localize('chat.agentHost.devContainer.worktree.enabled', "Enable running Dev Container Agent Host sessions in new worktrees."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			included: false,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[DevContainerStateVolumeEnabledSettingId]: {
			type: 'boolean',
			description: localize('chat.agentHost.devContainer.stateVolume.enabled', "Keep user and agent state of new Dev Containers, including agent sessions and worktrees, on a per-container volume across rebuilds."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[DevContainerCredentialForwardingEnabledSettingId]: {
			type: 'boolean',
			description: localize('chat.agentHost.devContainer.credentialForwarding.enabled', "Controls whether Dev Container sessions without sandboxing copy your Git configuration and use your Git credentials, SSH agent, and GPG agent, like the Dev Containers extension. Sessions with sandboxing only get your Git user name and email. Turning this on applies the next time a Dev Container connects."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[DevContainerSamplesEnabledSettingId]: {
			type: 'boolean',
			description: localize('chat.agentHost.devContainer.samples.enabled', "Show Dev Container samples in the Agents window workspace picker. The sample is cloned into a Docker volume and started when you send the first prompt. Requires Dev Container Agent Host sessions to be enabled."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			experiment: { mode: 'auto' },
		},
		[DevContainerEnvironmentsEnabledSettingId]: {
			type: 'boolean',
			description: localize('chat.agentHost.devContainer.environments.enabled', "Enable creating Dev Container environments on this computer and on SSH, Tunnel, and WSL hosts that have Docker, WSL containers (wslc) or Apple container, from Remote Environments in the Agents window. An environment is a container from a base Linux image that keeps its files in a container volume and can be chosen in the Environment picker. One on a remote host connects and disconnects with that host. One on this computer starts when you first use it. Requires Dev Container Agent Host sessions to be enabled."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[DevContainerHandoffEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.agentHost.devContainer.handoff.enabled', "Let agents in the Agents window create Dev Container environments and continue a task in a new session inside one, guided by the built-in `dev-container-handoff` skill. Also enables the remote session tools, as {0} does. Requires {1}.", '`#chat.remoteSessions.tools.enabled#`', '`#chat.agentHost.devContainer.environments.enabled#`'),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[DevContainerDiscoveryEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.agentHost.devContainer.discovery.enabled', "List the running Dev Containers of folders on this computer and on connected SSH, Tunnel, and WSL hosts in Remote Environments in the Agents window, such as those opened in editor windows, and connect to them so that their sessions appear in the Agents window. Containers are never started to list or connect them. Requires {0}.", '`#chat.agentHost.devContainer.enabled#`'),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[DevContainerIdleTimeoutSettingId]: {
			type: 'integer',
			description: localize('chat.agentHost.devContainer.idleTimeout', "Number of seconds with no Agent Host sessions actively working, waiting for input, or holding unsent drafts before automatically stopping a Dev Container. Typing in or switching to one of its sessions restarts the countdown. Set to 0 to disable automatic shutdown. Archiving or deleting sessions can still remove the container."),
			default: 900,
			minimum: 0,
			scope: ConfigurationScope.APPLICATION,
			experiment: { mode: 'auto' },
		},
		[DevContainerEngineSettingId]: {
			type: 'string',
			enum: ['docker', 'wslc', 'appleContainer', 'ask'],
			markdownEnumDescriptions: [
				localize('chat.agentHost.devContainer.containerEngine.docker', "Use Docker."),
				localize('chat.agentHost.devContainer.containerEngine.wslc', "Use WSL containers (`wslc`), which are available on Windows."),
				localize('chat.agentHost.devContainer.containerEngine.appleContainer', "Use Apple's containerization (Apple's `container` CLI), which is available on macOS 26 with Apple silicon, while {0} is enabled. Its containers don't support Docker Compose or sandboxing.", '`#chat.agentHost.devContainer.appleContainer.enabled#`'),
				localize('chat.agentHost.devContainer.containerEngine.ask', "Ask which engine to use when creating a Dev Container and more than one is available."),
			],
			markdownDescription: localize('chat.agentHost.devContainer.containerEngine', "Controls the container engine for new Dev Containers in the Agents window. When the selected engine is not available on the machine that runs the Dev Container, another available engine is used, Docker first. WSL containers are only used while {0} is enabled, and Apple container only while {1} is enabled. Existing Dev Containers keep their engine.", '`#chat.agentHost.devContainer.wslc.enabled#`', '`#chat.agentHost.devContainer.appleContainer.enabled#`'),
			default: 'docker',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[DevContainerWslcEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.agentHost.devContainer.wslc.enabled', "Controls whether new Dev Containers in the Agents window can use WSL containers (`wslc`) on Windows, when {0} selects them or Docker is not available. When disabled, new Dev Containers only use Docker, and existing Dev Containers in WSL containers keep working.", '`#chat.agentHost.devContainer.containerEngine#`'),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[DevContainerAppleContainerEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.agentHost.devContainer.appleContainer.enabled', "Controls whether new Dev Containers in the Agents window can use Apple's containerization (Apple's `container` CLI) on macOS 26 with Apple silicon, when {0} selects it or Docker is not available. When disabled, new Dev Containers don't use Apple container, and existing Dev Containers in Apple container keep working.", '`#chat.agentHost.devContainer.containerEngine#`'),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
	},
});

registerWorkbenchContribution2(
	DevContainerAgentHostConnectorContribution.ID,
	DevContainerAgentHostConnectorContribution,
	WorkbenchPhase.AfterRestored,
);
