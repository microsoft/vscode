/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IRelayChannel } from './relayTransport.js';
import { IDevContainerRepository, IDevContainerSampleSource } from './devContainerSamples.js';
import { IDevContainerEnvironmentReference, IDevContainerEnvironmentSource } from './devContainerEnvironments.js';

export const DEV_CONTAINER_AGENT_HOST_CHANNEL = 'devContainerAgentHost';
export const VSCODE_REMOTE_CONTAINERS_SESSION_ENV = 'VSCODE_REMOTE_CONTAINERS_SESSION';

/**
 * Container engine that runs a Dev Container: Docker, WSL containers (`wslc.exe`) on Windows, or Apple's containerization
 * (Apple's `container` CLI) on macOS, which runs through the Docker CLI wrapper in `node/containerWrapper`.
 */
export type DevContainerEngine = 'docker' | 'wslc' | 'appleContainer';

/** The engines in the order in which they are preferred, e.g. when several have a source's container. */
export const devContainerEngines: readonly DevContainerEngine[] = ['docker', 'wslc', 'appleContainer'];

export function isDevContainerEngine(value: unknown): value is DevContainerEngine {
	return devContainerEngines.includes(value as DevContainerEngine);
}

/** The container engines of a host, and the engine that already has a container or volume of a source. */
export interface IDevContainerEngines {
	readonly available: readonly DevContainerEngine[];
	/** Reconnecting must use this engine, which holds the source's container and its Agent Host sessions. */
	readonly existing?: DevContainerEngine;
}

/** Inputs required to start or reuse a workspace's Dev Container Agent Host. */
export interface IDevContainerAgentHostWorkspaceConfig {
	readonly connectionId: string;
	/** Native workspace path; the remote protocol facade also accepts a host URI's path. */
	readonly workspaceFolder: string;
	readonly name: string;
	/** Whether this explicit connection may restart a container stopped after its sessions became idle. */
	readonly resume?: boolean;
	/** Configure the container to permit nested terminal sandboxing. */
	readonly sandboxEnabled?: boolean;
	/** Mount a per-container volume that keeps user and agent state across rebuilds. */
	readonly persistUserState?: boolean;
	/** Fail rather than start or create the folder's container when it is not running, e.g. when connecting without user action. */
	readonly requireRunning?: boolean;
	/** The container engine, Docker when omitted. */
	readonly engine?: DevContainerEngine;
}

export type IDevContainerAgentHostConfig = IDevContainerAgentHostWorkspaceConfig
	| (Omit<IDevContainerAgentHostWorkspaceConfig, 'workspaceFolder' | 'requireRunning'> & IDevContainerSampleSource)
	| (Omit<IDevContainerAgentHostWorkspaceConfig, 'workspaceFolder' | 'requireRunning'> & IDevContainerEnvironmentSource);

/**
 * A folder's Dev Container on a container engine, such as one the Dev Containers extension opened for an editor window.
 * Only containers that a connection with the folder's path reuses are listed: their id labels are the defaults for the
 * folder and its default configuration file. A folder with containers in several engines is listed once.
 */
export interface IDevContainerHostFolderContainer {
	/** The folder's `file` URI on the host, as the host creates it from the folder's path. */
	readonly folder: string;
	/** Whether a container of the folder is running, rather than created, paused, or stopped. */
	readonly running: boolean;
	/**
	 * The engine of the folder's running container, or else of its other container, the first of {@link devContainerEngines}
	 * when several engines have one.
	 * Docker when omitted, as by older hosts, which list only Docker's containers.
	 */
	readonly engine?: DevContainerEngine;
}

/** Identifies the container of a native workspace folder, a sample, or an environment. */
export type DevContainerAgentHostSource = string | IDevContainerSampleSource | IDevContainerEnvironmentReference;

/** Serializable connection metadata returned to the renderer. */
export interface IDevContainerAgentHostConnectResult {
	readonly connectionId: string;
	readonly address: string;
	readonly name: string;
	readonly remoteWorkspaceFolder: string;
	/** Native source workspace path on the parent host, when reported by the launcher. */
	readonly hostWorkspaceFolder?: string;
	readonly repository?: IDevContainerRepository;
	/** Whether the actual container has the Docker options needed for nested sandboxing. */
	readonly sandboxSupported?: boolean;
	/** Only desktop-local containers share the connecting client's network and may use its trust roots, proxy configuration, and Kerberos tickets. */
	readonly sharesClientNetwork?: boolean;
}

/** One chunk of output from a Dev Container CLI process. */
export interface IDevContainerAgentHostOutput {
	readonly connectionId: string;
	readonly data: string;
}

/** Docker sandbox prerequisites observed during an attempted connection, including failed startup. */
export interface IDevContainerAgentHostSandboxSupport {
	readonly connectionId: string;
	readonly supported: boolean;
}

/** Outcome of one stage of keeping user state on a volume, reported for telemetry. */
export interface IDevContainerAgentHostUserStateReport {
	readonly connectionId: string;
	readonly stage: 'mount' | 'up' | 'link' | 'userCommands';
	/**
	 * `mount`: added, existingContainer, skipped, failed. `link`: linked, noMount, homeNotFound, missingCapabilities, readOnlyRootfs,
	 * readOnlyVolume, homeInaccessible, stateNotRootOwned, untrustedState, failed. `up`, `userCommands`: succeeded, failed.
	 */
	readonly outcome: string;
	/** Fixed identifier of what failed or why the stage was skipped. `mount` with outcome added: `composeContainer` when looking up an existing Compose container failed. */
	readonly reason?: string;
	/** Cause of a failed `up` or `userCommands` that its failed command doesn't identify, see `getDevContainerUpErrorCause`. */
	readonly errorCause?: string;
	/** `up`: Whether it ran the lifecycle commands; otherwise, e.g., when user state persists, they run in `userCommands`. */
	readonly lifecycleInUp?: boolean;
	/** The link command's failed step, or the step that skipped linking. */
	readonly step?: string;
	readonly exitCode?: number;
	/** Where the state volume is mounted: `workspaces` or `volume`. */
	readonly target?: string;
	readonly restoredFolders?: number;
	readonly movedFolders?: number;
	readonly createdFolders?: number;
	readonly existingFolders?: number;
	readonly skippedFolders?: number;
	readonly skipReasons?: string;
	/** Whether the link command ran as `root` or as an `other` user. */
	readonly scriptUser?: string;
	/** The link command's effective capabilities. */
	readonly capChown?: boolean;
	readonly capDacOverride?: boolean;
	readonly capDacReadSearch?: boolean;
	readonly capFowner?: boolean;
	/** Who owns the state folder: `root`, `user` (the container user) or `other`. */
	readonly stateOwner?: string;
	/** Who owns the volume's root folder: `root`, `user` (the container user) or `other`. */
	readonly volumeOwner?: string;
	/** The container's security settings, for link failures, see `getDevContainerSecurityOptions`. */
	readonly capDropChown?: boolean;
	readonly privileged?: boolean;
	readonly usernsMode?: boolean;
	readonly readonlyRootfs?: boolean;
	readonly runtime?: string;
	/** Sanitized error message of a failed stage or of the failed operation that `reason` names, see `sanitizeDevContainerStateErrorMessage`. */
	readonly errorMessage?: string;
}

/**
 * What a connection attempt was doing when it failed; `timeout` when waiting for the Agent Host timed out. Only the
 * client reports `host`, when connecting to the SSH, Tunnel or WSL host of a remote container failed.
 */
export type DevContainerConnectStage = 'readConfig' | 'prepare' | 'mount' | 'up' | 'link' | 'userCommands' | 'agentHostStart' | 'connect' | 'timeout' | 'host';

const devContainerConnectFailureCauses = [
	// Recognized in the Dev Container CLI's error result or the container engine's output, see `getDevContainerUpErrorCause`.
	// `daemon` is also a WSLc that a check after an otherwise unknown failure finds not working, see `engineErrorCode`.
	// `noResult` is a Dev Container CLI that exited without an error result.
	'duplicateMount', 'volume', 'mount', 'daemon', 'config', 'lifecycle', 'feature', 'disk', 'memory', 'credentials', 'network',
	'registry', 'platform', 'gpu', 'port', 'nameConflict', 'runtime', 'noContainer', 'build', 'compose', 'noResult',
	// The container was stopped or deleted, or a connection that must not start it found it not running.
	'stopped', 'removed', 'notRunning',
	// The container engine's CLI could not be found, a process could not be spawned, or another system call failed.
	'engineUnavailable', 'spawn', 'system',
	// A command in the container failed, or the shell running them exited.
	'containerCommand', 'shellExited',
	// The container's platform has no VS Code CLI, or installing it failed.
	'unsupportedPlatform', 'cliInstall',
	// The Agent Host's start command failed, or waiting for the Agent Host or its relay timed out.
	'agentHostExit', 'timeout',
	// The relay to the Agent Host closed or failed before connecting.
	'relayClosed', 'relayError',
	// The SSH, Tunnel or WSL host of a remote container could not be connected, was not running, rejected authentication,
	// or is too old for Dev Containers.
	'hostConnection', 'hostNotRunning', 'hostAuthentication', 'hostUnsupported',
	'other',
] as const;

/** Why a connection attempt failed, a fixed identifier rather than the error message, for telemetry. */
export type DevContainerConnectFailureCause = typeof devContainerConnectFailureCauses[number];

export function isDevContainerConnectFailureCause(value: unknown): value is DevContainerConnectFailureCause {
	return devContainerConnectFailureCauses.includes(value as DevContainerConnectFailureCause);
}

const devContainerFolderContainersFailureCauses = [
	// Classified on the host as for connection attempts, see `DevContainerConnectFailureCause`: recognized in the container
	// engine's output, the engine could not be found, a process could not be spawned, another system call failed, or every
	// engine stalled. `daemon` is also a WSLc whose `ps` fails. Other causes are `other`.
	'daemon', 'network', 'engineUnavailable', 'spawn', 'system', 'timeout',
	// Only the client reports these: the request to the SSH, Tunnel or WSL host failed, or the host predates failure causes.
	'hostConnection', 'hostOutdated',
	'other',
] as const satisfies readonly (DevContainerConnectFailureCause | 'hostOutdated')[];

/**
 * Why listing the folder Dev Containers failed, a fixed identifier rather than the error message, for telemetry. A subset
 * of {@link DevContainerConnectFailureCause}, since most connection causes are specific to the stages of connecting.
 */
export type DevContainerFolderContainersFailureCause = typeof devContainerFolderContainersFailureCauses[number];

export function isDevContainerFolderContainersFailureCause(value: unknown): value is DevContainerFolderContainersFailureCause {
	return devContainerFolderContainersFailureCauses.includes(value as DevContainerFolderContainersFailureCause);
}

/** Marks errors with their cause in their name, which shared-process IPC keeps, unlike their type and other properties. */
const folderContainersErrorNamePattern = /^(?<cause>\w+) \(DevContainerFolderContainersError\)$/;

/** {@link IDevContainerAgentHostMainService.listFolderContainers} failed, see {@link getDevContainerFolderContainersFailureCause}. */
export class DevContainerFolderContainersError extends Error {
	constructor(readonly failureCause: DevContainerFolderContainersFailureCause, message: string) {
		super(message);
		this.name = `${failureCause} (DevContainerFolderContainersError)`;
	}
}

/**
 * The cause of a {@link DevContainerFolderContainersError}, also after shared-process IPC rebuilt it as a plain error,
 * `other` for causes this client doesn't know, and undefined for other errors.
 */
export function getDevContainerFolderContainersFailureCause(error: unknown): DevContainerFolderContainersFailureCause | undefined {
	if (error instanceof DevContainerFolderContainersError) {
		return error.failureCause;
	}
	const cause = error instanceof Error ? folderContainersErrorNamePattern.exec(error.name)?.groups?.cause : undefined;
	return cause === undefined ? undefined : isDevContainerFolderContainersFailureCause(cause) ? cause : 'other';
}

/** Recognized in the Dev Container CLI's error result, see `getDevContainerUpConfigErrorCause`. */
const devContainerConnectConfigFailureCauses = [
	'configNotFound', 'configInvalid', 'noConfig', 'composeNoWorkspace', 'dockerfileNotFound', 'serviceNotFound', 'composeConfig',
	'noImage', 'buildKit', 'secrets', 'envVarName',
] as const;

/** Which configuration error a connection attempt with the cause `config` failed with, a fixed identifier, for telemetry. */
export type DevContainerConnectConfigFailureCause = typeof devContainerConnectConfigFailureCauses[number];

export function isDevContainerConnectConfigFailureCause(value: unknown): value is DevContainerConnectConfigFailureCause {
	return devContainerConnectConfigFailureCauses.includes(value as DevContainerConnectConfigFailureCause);
}

/**
 * A container engine's error code, a fixed identifier: a symbol of a Windows or WSL error namespace, such as WSLc's
 * `WSLC_E_SESSION_NOT_FOUND`, `E_UNEXPECTED`, `ERROR_TIMEOUT` or `WSAECONNREFUSED`, or an HRESULT such as `0x80070005`,
 * optionally after the contexts it occurred in, such as `Wsl/Service/CreateInstance/`. Other identifiers, which may be
 * names or paths, are not codes.
 */
export const devContainerEngineErrorCodePattern = String.raw`(?:(?:[A-Z][A-Za-z]*|\?\(\d+\))/){0,10}(?:(?:WSLC?|HCS|HCN|HTTP|WININET|TRUST|VM|REGDB|FVE|CO|CERT)_E_[A-Z0-9_]+|(?:E|ERROR|STATUS|RPC_[A-Z])_[A-Z0-9_]+|WSAE[A-Z]+|0x[0-9a-fA-F]{1,8})`;
const devContainerEngineErrorCodeRegExp = new RegExp(`^${devContainerEngineErrorCodePattern}$`);

/** Whether a value is an {@link IDevContainerAgentHostConnectFailure.engineErrorCode}, which hosts may send. */
export function isDevContainerEngineErrorCode(value: string): boolean {
	return value === 'unknown' || value === 'timeout' || value.length <= 200 && devContainerEngineErrorCodeRegExp.test(value);
}

/**
 * Which step of installing the VS Code CLI in the container failed: preparing its directory, downloading it in the
 * container, downloading it outside the container or copying it in when that failed, extracting it, or running it.
 */
const devContainerCliInstallSteps = ['prepare', 'download', 'localDownload', 'upload', 'extract', 'verify'] as const;

/** Which step of installing the VS Code CLI failed, a fixed identifier, for telemetry. */
export type DevContainerCliInstallStep = typeof devContainerCliInstallSteps[number];

export function isDevContainerCliInstallStep(value: unknown): value is DevContainerCliInstallStep {
	return devContainerCliInstallSteps.includes(value as DevContainerCliInstallStep);
}

/** A connection attempt failed, for telemetry. Not reported for cancelled attempts. */
export interface IDevContainerAgentHostConnectFailure {
	readonly connectionId: string;
	readonly stage: DevContainerConnectStage;
	/** Optional for older hosts. */
	readonly cause?: DevContainerConnectFailureCause;
	/** Which configuration error it was if the cause is `config`; optional for older hosts. */
	readonly configCause?: DevContainerConnectConfigFailureCause;
	/**
	 * The error code of a WSLc that a check after a failure with an otherwise unknown cause found not working, which
	 * makes the cause `daemon`: see {@link devContainerEngineErrorCodePattern}, `unknown` if WSLc printed none, or
	 * `timeout` if it did not answer.
	 */
	readonly engineErrorCode?: string;
	/** Which step failed if the cause is `cliInstall`; optional for older hosts. */
	readonly cliInstallStep?: DevContainerCliInstallStep;
}

export const IDevContainerAgentHostMainService = createDecorator<IDevContainerAgentHostMainService>('devContainerAgentHostMainService');

/** Host-side service that owns Dev Container CLI processes and protocol relays. */
export interface IDevContainerAgentHostMainService extends IRelayChannel {
	readonly _serviceBrand: undefined;

	readonly onDidCloseConnection: Event<string>;
	/** Streaming stdout and stderr from Dev Container CLI processes. */
	readonly onDidOutput: Event<IDevContainerAgentHostOutput>;
	readonly onDidChangeSandboxSupport?: Event<IDevContainerAgentHostSandboxSupport>;
	/** Reports how keeping user state on a volume went, including for failed startup. */
	readonly onDidReportUserState?: Event<IDevContainerAgentHostUserStateReport>;
	/** Reports the stage a connection attempt failed in, before `connect` rejects. */
	readonly onDidFailConnect?: Event<IDevContainerAgentHostConnectFailure>;

	/** Whether Docker can be resolved from the user's shell environment. */
	isDockerAvailable(): Promise<boolean>;
	/**
	 * The container engines that can be resolved from the user's shell environment and, for a source, the engine that
	 * already has its container or volume. Optional for the services of older remote hosts, which only support Docker.
	 */
	getEngines?(source?: DevContainerAgentHostSource): Promise<IDevContainerEngines>;
	connect(config: IDevContainerAgentHostConfig): Promise<IDevContainerAgentHostConnectResult>;
	disconnect(connectionId: string): Promise<void>;
	stopContainer(source: DevContainerAgentHostSource): Promise<boolean>;
	/** Removes the container; an environment's Docker volume is removed with it. */
	removeContainer(source: DevContainerAgentHostSource): Promise<boolean>;
	/**
	 * Whether this service's Docker engine has a volume of the Dev Container environment, false without Docker. Clients ask
	 * the service on their own computer, so it is optional for the services of remote hosts.
	 */
	hasEnvironmentVolume?(environmentId: string): Promise<boolean>;
	/**
	 * The folder Dev Containers on this service's container engines, running or not, empty without an engine. An engine
	 * that fails or stalls is left out; rejects only when every engine does, with a {@link DevContainerFolderContainersError}
	 * or, when every engine stalled, a cancellation, which clients of remote hosts receive as the cause `timeout`. Optional
	 * for the services of remote hosts that predate it, see `supportsAgentHostDevContainerFolderContainers`.
	 */
	listFolderContainers?(): Promise<readonly IDevContainerHostFolderContainer[]>;
}

/** The container engines of a service's host, only Docker for hosts that predate other engines. */
export async function getDevContainerEngines(service: IDevContainerAgentHostMainService, source?: DevContainerAgentHostSource): Promise<IDevContainerEngines> {
	if (service.getEngines) {
		return service.getEngines(source);
	}
	return { available: await service.isDockerAvailable() ? ['docker'] : [] };
}

/** Whether a service's host has any container engine for Dev Containers. */
export async function isDevContainerEngineAvailable(service: IDevContainerAgentHostMainService): Promise<boolean> {
	return (await getDevContainerEngines(service)).available.length > 0;
}

/** How long {@link IDevContainerAgentHostMainService.hasEnvironmentVolume} may take before a stalled Docker engine counts as not having the volume. */
export const DevContainerEnvironmentVolumeLookupTimeoutMs = 10_000;

/** How long {@link IDevContainerAgentHostMainService.listFolderContainers} may take for an engine before that stalled engine is left out. */
export const DevContainerFolderContainersLookupTimeoutMs = 10_000;

/** Whether a host accepts the name of a Dev Container connection, which its messages and log show. */
export function isValidDevContainerConnectionName(name: string): boolean {
	return !!name.trim() && !name.includes('\0');
}
