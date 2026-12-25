/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import { createHash } from 'crypto';
import { EventEmitter as NodeEventEmitter } from 'events';
import { mkdtemp, rm, stat } from 'fs/promises';
import { Duplex } from 'stream';
import type WebSocket from 'ws';
import { raceCancellationError, SequencerByKey, timeout } from '../../../base/common/async.js';
import { equals } from '../../../base/common/arrays.js';
import type { VSBuffer } from '../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { CancellationError, getErrorMessage, isCancellationError } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Lazy } from '../../../base/common/lazy.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { join, posix, win32 } from '../../../base/common/path.js';
import { extUriBiasedIgnorePathCase } from '../../../base/common/resources.js';
import { StopWatch } from '../../../base/common/stopwatch.js';
import { hasKey } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import { vArray, vLiteral, vObj, vOptionalProp, vString, vUnknown } from '../../../base/common/validation.js';
import { findExecutable } from '../../../base/node/processes.js';
import { localize } from '../../../nls.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { INativeEnvironmentService } from '../../environment/common/environment.js';
import { IGitHubService } from '../../github/common/githubService.js';
import { ILogService } from '../../log/common/log.js';
import { IProductService } from '../../product/common/productService.js';
import { IRequestService } from '../../request/common/request.js';
import { writeCertificatesFile, writeUserDataCertificatesFile } from '../../request/node/certificates.js';
import { getResolvedShellEnv } from '../../shell/node/shellEnv.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { type AgentHostEndpointAddress, selectAgentHostEndpoint } from '../common/agentHostEndpointRegistry.js';
import { telemetryLevelToAgentHostValue } from '../common/agentHostTelemetry.js';
import { DevContainerConnectConfigFailureCause, DevContainerConnectFailureCause, DevContainerConnectStage, DevContainerEnvironmentVolumeLookupTimeoutMs, DevContainerFolderContainersError, DevContainerFolderContainersLookupTimeoutMs, devContainerEngines, IDevContainerAgentHostConfig, IDevContainerAgentHostConnectFailure, IDevContainerAgentHostConnectResult, IDevContainerAgentHostMainService, IDevContainerAgentHostSandboxSupport, IDevContainerAgentHostUserStateReport, IDevContainerEngines, IDevContainerHostFolderContainer, isDevContainerFolderContainersFailureCause, VSCODE_REMOTE_CONTAINERS_SESSION_ENV, type DevContainerAgentHostSource, type DevContainerEngine } from '../common/devContainerAgentHost.js';
import { devContainerEnvironmentScheme, IDevContainerEnvironmentSource } from '../common/devContainerEnvironments.js';
import { DevContainerSample, IDevContainerRepository, devContainerSampleUri, devContainerSamples, getDevContainerSampleFolder } from '../common/devContainerSamples.js';
import { IRelayMessage } from '../common/relayTransport.js';
import { getAppNodeModulesUri } from './appNodeModules.js';
import { findContainerExecutable } from './containerWrapper/appleContainerCli.js';
import { composeProjectLabel, composeServiceLabel, getDevContainerComposeProjectName } from './devContainerCompose.js';
import { canEngineShareVolumes, getContainerWrapperEnvironment, getContainerWrapperPath, getWslcErrorCode, isWslcExecutable, toWslcCommand } from './devContainerEngine.js';
import { hasDevContainerEnvironmentVolume, IPreparedDevContainerEnvironment, prepareDevContainerEnvironment, readDevContainerEnvironmentTestConfiguration, removeDevContainerEnvironment } from './devContainerEnvironments.js';
import { checked, getDevContainerCliErrorResultMessage, getDevContainerSampleVolumeLabel, ICommandResult, IPreparedDevContainerSample, parseDevContainerErrorResult, prepareDevContainerSample } from './devContainerSamples.js';
import { IDevContainerSandboxConfiguration, isDevContainerSandboxSupported, parseDevContainerSandboxConfiguration, prepareDevContainerSandboxConfiguration } from './devContainerSandbox.js';
import { buildCreateDevContainerCacheCommand, buildLinkDevContainerServerCacheCommand, canAddDevContainerServerCacheMount, devContainerServerCacheMount, getDevContainerCliCachePath, getDevContainerServerCachePath } from './devContainerServerCache.js';
import { DevContainerShell, DevContainerShellExitedError, IDevContainerShellResult } from './devContainerShell.js';
import { IDevContainerSecurityOptions, IDevContainerStateErrorValues, IDevContainerStateLinkProgress, buildLinkDevContainerStateCommand, devContainerStateIdLabel, findDevContainerStateMount, getDefaultDevContainerIdLabels, getDevContainerId, getDevContainerSecurityOptions, getDevContainerStateLinkSkippedMessage, getDevContainerStateMount, getDevContainerStateMountTarget, getDevContainerStateTargetKind, getDevContainerStateVolumeLabels, getDevContainerStateVolumeName, getDevContainerUpConfigErrorCause, getDevContainerUpErrorCause, isDevContainerRunning, isDevContainerStateVolumeFor, parseLinkDevContainerStateOutput, sanitizeDevContainerStateErrorMessage } from './devContainerState.js';
import { prepareOwnerOnlyDirectory } from './localAgentHostMetadata.js';
import { downloadRemoteAgentHostCliArchive, ensureRemoteAgentHostCliInstalled, getRemoteAgentHostCliInstallStep } from './remoteAgentHostCliInstaller.js';
import {
	AgentHostStartError,
	COLD_AGENT_HOST_REGISTRATION_TIMEOUT_MS,
	DETECT_MUSL_COMMAND,
	ISshExec,
	buildAgentHostSpawnCommand,
	buildAgentRelayCommand,
	cliVersionSupportsClientForwarding,
	filterLiveAgentHostEndpoints,
	formatAgentHostUrlHost,
	getRemoteCLIDataDir,
	resolveRemotePlatform,
	runAgentEndpoints,
	shellEscape,
	waitForStartedStandaloneEndpoint,
} from './sshRemoteAgentHostHelpers.js';

const LOG_PREFIX = '[DevContainerAgentHost]';
const DEV_CONTAINER_LOG_ARGS = ['--log-level', 'debug'] as const;
const DEV_CONTAINER_RELAY_CONNECTION_TIMEOUT_MS = 30_000;
/** `docker ps` format that prints a container's folder and configuration file id labels and its state as a JSON array. */
const devContainerFolderContainerFormat = '[{{json (.Label "devcontainer.local_folder")}},{{json (.Label "devcontainer.config_file")}},{{json .State}}]';
/** How long looking for a source's container may take before a stalled engine counts as not having one. */
const DEV_CONTAINER_ENGINE_LOOKUP_TIMEOUT_MS = 10_000;
/** Docker's and WSLc's errors for a container that does not exist. */
const missingContainerPattern = /No such container|WSLC_E_CONTAINER_NOT_FOUND/i;
/** How often and how far apart Docker is checked after launching Docker Desktop, as the Dev Containers extension does. */
const DOCKER_START_POLLS = 6;
const DOCKER_START_POLL_INTERVAL_MS = 5_000;
/**
 * Docker's errors when its daemon is not running, which launching Docker Desktop may fix, as the Dev Containers extension
 * matches them, and the missing named pipe of a stopped Docker Desktop on Windows, which Docker's CLI may report without
 * saying that the daemon is not running.
 */
const dockerNotRunningPattern = /cannot connect to the docker daemon|docker daemon is not running|internal server error for api route and version|activate the wsl integration|failed to connect to the docker api|open \/\/\.\/pipe\/[^:]*: the system cannot find the file specified/i;

function getDevContainerShellArgs(workspaceFolder: string | readonly string[]): readonly string[] {
	return ['exec', ...DEV_CONTAINER_LOG_ARGS, ...typeof workspaceFolder === 'string' ? ['--workspace-folder', workspaceFolder] : workspaceFolder, '/bin/sh'];
}

export function getDevContainerExecArgs(workspaceFolder: string | readonly string[], command: string): readonly string[] {
	return [...getDevContainerShellArgs(workspaceFolder), '-c', command];
}

function toDevContainerExec(run: (command: string) => Promise<IDevContainerShellResult>): ISshExec {
	return async (command, options) => {
		const result = await run(command);
		if (result.code !== 0 && !options?.ignoreExitCode) {
			throw tagConnectFailure(new Error(localize('devContainerAgentHost.commandFailed', "Dev Container command failed (exit {0}): {1}\nstderr: {2}", result.code, command, result.stderr)), 'containerCommand');
		}
		return result;
	};
}

/** Causes of errors whose type and message do not identify them, see {@link getConnectFailureCause}. */
const connectFailureCauses = new WeakMap<object, DevContainerConnectFailureCause>();

/** Tags an error with why a connection attempt failed, unless it already has a cause other than `replace`. */
function tagConnectFailure<T>(error: T, cause: DevContainerConnectFailureCause, replace?: DevContainerConnectFailureCause): T {
	if (typeof error === 'object' && error !== null) {
		const existing = connectFailureCauses.get(error);
		if (existing === undefined || existing === replace) {
			connectFailureCauses.set(error, cause);
		}
	}
	return error;
}

/** Classifies why a connection attempt failed with a fixed identifier, for telemetry instead of the error message. */
function getConnectFailureCause(error: unknown): DevContainerConnectFailureCause {
	if (error instanceof DevContainerShellExitedError) {
		return 'shellExited';
	}
	if (error instanceof AgentHostStartError) {
		return 'agentHostExit';
	}
	if (typeof error !== 'object' || error === null) {
		return 'other';
	}
	const tagged = connectFailureCauses.get(error);
	if (tagged) {
		return tagged;
	}
	const message = getErrorMessage(error);
	if (message.startsWith('Timed out waiting for ')) {
		return 'timeout';
	}
	// Errors of engine commands include their output, e.g., when the Docker daemon is not running. Without the CLI's
	// error result, other errors are `noResult`.
	const upErrorCause = getDevContainerUpErrorCause(undefined, message);
	if (upErrorCause !== 'noResult' && upErrorCause !== 'other') {
		return upErrorCause;
	}
	if (isSpawnError(error)) {
		return 'spawn';
	}
	const { code } = error as { readonly code?: unknown };
	if (typeof code === 'string' && /^E[A-Z0-9]+$/.test(code)) {
		return 'system';
	}
	return 'other';
}

/** Whether a process could not be spawned, e.g., because its executable was not found. */
function isSpawnError(error: object): boolean {
	const { syscall } = error as { readonly syscall?: unknown };
	return typeof syscall === 'string' && syscall.startsWith('spawn');
}

function getSourceKey(source: DevContainerAgentHostSource): string {
	if (typeof source === 'string') {
		return extUriBiasedIgnorePathCase.getComparisonKey(URI.file(source));
	}
	if (hasKey(source, { environmentId: true })) {
		return `${devContainerEnvironmentScheme}:${source.environmentId}`;
	}
	const sample = devContainerSamples.find(sample => sample.id === source.sampleId);
	if (!sample) {
		throw new Error(localize('devContainerAgentHost.unknownSample', "Unknown Dev Container sample: {0}", source.sampleId));
	}
	return devContainerSampleUri(sample).toString();
}

function getConfigSource(config: IDevContainerAgentHostConfig): DevContainerAgentHostSource {
	return hasKey(config, { workspaceFolder: true }) ? config.workspaceFolder : config;
}

/** Waits for the relay WebSocket to open while observing every terminal startup condition. */
export function waitForDevContainerRelayConnection(
	webSocket: NodeEventEmitter,
	child: NodeEventEmitter,
	token: CancellationToken,
	timeoutMs = DEV_CONTAINER_RELAY_CONNECTION_TIMEOUT_MS,
): Promise<void> {
	if (token.isCancellationRequested) {
		return Promise.reject(new CancellationError());
	}
	return new Promise((resolve, reject) => {
		let settled = false;
		const finish = (error?: Error) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timeoutHandle);
			cancellationListener.dispose();
			webSocket.off('open', onOpen);
			webSocket.off('error', onError);
			webSocket.off('close', onWebSocketClose);
			child.off('error', onChildError);
			child.off('close', onChildClose);
			if (error) {
				reject(error);
			} else {
				resolve();
			}
		};
		const onOpen = () => finish();
		const onError = (error: Error) => finish(tagConnectFailure(error, 'relayError'));
		// A relay process that could not be spawned reports the spawn cause, see `getConnectFailureCause`.
		const onChildError = (error: Error) => finish(isSpawnError(error) ? error : tagConnectFailure(error, 'relayError'));
		const onWebSocketClose = (code: number) => finish(tagConnectFailure(new Error(`Dev Container relay WebSocket closed before connecting (code ${code})`), 'relayClosed'));
		const onChildClose = (code: number | null, signal: NodeJS.Signals | null) => finish(tagConnectFailure(new Error(`Dev Container relay process exited before connecting (exit code ${code ?? 'unknown'}${signal ? `, signal ${signal}` : ''})`), 'relayClosed'));
		const timeoutHandle = setTimeout(() => finish(tagConnectFailure(new Error(`Timed out waiting for Dev Container relay to connect after ${timeoutMs}ms`), 'timeout')), timeoutMs);
		const cancellationListener = token.onCancellationRequested(() => finish(new CancellationError()));

		webSocket.once('open', onOpen);
		webSocket.once('error', onError);
		webSocket.once('close', onWebSocketClose);
		child.once('error', onChildError);
		child.once('close', onChildClose);
	});
}

interface IDevContainerUpResult {
	readonly containerId: string;
	readonly remoteWorkspaceFolder: string;
	readonly remoteUser?: string;
}

interface IDevContainerMount {
	readonly Type: string;
	readonly Source: string;
	readonly Destination: string;
	readonly Name?: string;
}

export interface IDevContainerShellExec extends IDisposable {
	readonly exec: ISshExec;
}

/** The Docker CLI that the Dev Containers CLI runs for a connection. */
export interface IDevContainerDockerCli {
	readonly path: string;
	/** Apple's `container` CLI, which the Docker CLI wrapper at {@link path} runs. */
	readonly containerExecutable?: string;
}

const devContainerUpResultValidator = vObj({
	outcome: vLiteral('success'),
	containerId: vString(),
	remoteWorkspaceFolder: vString(),
	remoteUser: vOptionalProp(vString()),
});

const devContainerUserCommandsResultValidator = vObj({
	outcome: vLiteral('success'),
});

const devContainerStateConfigurationValidator = vObj({
	configuration: vObj({
		dockerComposeFile: vOptionalProp(vUnknown()),
		workspaceMount: vOptionalProp(vUnknown()),
		mounts: vOptionalProp(vUnknown()),
		runArgs: vOptionalProp(vUnknown()),
	}),
	mergedConfiguration: vOptionalProp(vObj({
		mounts: vOptionalProp(vArray(vUnknown())),
	})),
});

const devContainerMountsValidator = vArray(vObj({
	Type: vString(),
	Source: vString(),
	Destination: vString(),
	Name: vOptionalProp(vString()),
}));

/** The containers that `up` reuses for a folder and its selected configuration file. */
interface IDevContainerFolderContainer {
	readonly idLabels: readonly string[];
	/** Whether the id labels aren't the Dev Container CLI's defaults, so each CLI call for the container passes them. */
	readonly explicitIdLabels: boolean;
	/** The states of the containers with the id labels, see `docker ps --format {{.State}}`. */
	readonly states: readonly string[];
}

/** How to read the container user's HOME as the Agent Host's shell sees it. */
interface IDevContainerUserQuery {
	/** Selects the container for `devcontainer exec`. */
	readonly selectorArgs: readonly string[];
	readonly environment: NodeJS.ProcessEnv | undefined;
	/** Whether `remoteEnv` may set HOME, which only `devcontainer exec` applies. */
	readonly remoteEnvSetsHome: () => Promise<boolean>;
}

/** Whether `remoteEnv` in any of the Dev Container configurations or metadata entries sets HOME. */
export function devContainerRemoteEnvSetsHome(entries: readonly unknown[]): boolean {
	const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
	return entries.some(entry => isRecord(entry) && isRecord(entry.remoteEnv) && Object.hasOwn(entry.remoteEnv, 'HOME'));
}

/** Testable relay abstraction owned by the shared-process launcher. */
export interface IDevContainerRelay extends IDisposable {
	send(message: string): void;
}

class DevContainerRelay extends Disposable implements IDevContainerRelay {
	constructor(
		readonly process: ChildProcessWithoutNullStreams,
		readonly webSocket: WebSocket,
	) {
		super();
		this._register(toDisposable(() => {
			webSocket.close();
			if (!process.killed) {
				process.kill();
			}
		}));
	}

	send(message: string): void {
		if (this.webSocket.readyState === this.webSocket.OPEN) {
			this.webSocket.send(message);
		}
	}
}

/** Launches Dev Containers and relays their Agent Host protocol on the owning host. */
export abstract class DevContainerAgentHostService extends Disposable implements IDevContainerAgentHostMainService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidRelayMessage = this._register(new Emitter<IRelayMessage>());
	readonly onDidRelayMessage = this._onDidRelayMessage.event;

	readonly onDidRelayActivity: Event<string> = Event.None;

	private readonly _onDidRelayClose = this._register(new Emitter<string>());
	readonly onDidRelayClose = this._onDidRelayClose.event;

	private readonly _onDidCloseConnection = this._register(new Emitter<string>());
	readonly onDidCloseConnection = this._onDidCloseConnection.event;

	private readonly _onDidOutput = this._register(new Emitter<{ readonly connectionId: string; readonly data: string }>());
	readonly onDidOutput = this._onDidOutput.event;
	private readonly _onDidChangeSandboxSupport = this._register(new Emitter<IDevContainerAgentHostSandboxSupport>());
	readonly onDidChangeSandboxSupport = this._onDidChangeSandboxSupport.event;
	private readonly _onDidReportUserState = this._register(new Emitter<IDevContainerAgentHostUserStateReport>());
	readonly onDidReportUserState = this._onDidReportUserState.event;
	private readonly _onDidFailConnect = this._register(new Emitter<IDevContainerAgentHostConnectFailure>());
	readonly onDidFailConnect = this._onDidFailConnect.event;

	private readonly _connections = this._register(new DisposableMap<string, IDevContainerRelay>());
	private readonly _connectionStores = this._register(new DisposableMap<string, DisposableStore>());
	/** What each connection attempt is doing, and why it failed if the stage knows, for telemetry when it fails. */
	private readonly _connectStages = new Map<string, { readonly stage: DevContainerConnectStage; readonly cause?: DevContainerConnectFailureCause; readonly configCause?: DevContainerConnectConfigFailureCause }>();
	private readonly _connectionTokenSources = new Map<string, CancellationTokenSource>();
	private readonly _connectionWorkspaces = new Map<string, string>();
	/** The container engine of each connection, see {@link IDevContainerAgentHostConfig.engine}. */
	private readonly _connectionEngines = new Map<string, DevContainerEngine>();
	private readonly _containers = new Map<string, { readonly id: string; readonly engine: DevContainerEngine }>();
	private readonly _suspendedWorkspaces = new Set<string>();
	/** Environment identifiers are never reused, so no client, even when resuming, may recreate a deleted environment. */
	private readonly _removedEnvironments = new Set<string>();
	private readonly _containerOperations = new SequencerByKey<string>();
	private _nativeRequire: NodeJS.Require | undefined;
	private _shellEnvironment: Promise<typeof process.env> | undefined;
	private _dockerExecutable: { path: string; executable: Promise<string | undefined> } | undefined;
	private _wslcExecutable: Promise<string | undefined> | undefined;
	private _appleContainerExecutable: Promise<string | undefined> | undefined;
	/** The start of Apple container's services in progress, which all connections wait for, see {@link _startAppleContainerServices}. */
	private _appleContainerServicesStart: Promise<{ stdout: string; stderr: string; code: number }> | undefined;
	/** The launch of Docker Desktop in progress, which all connections wait for, see {@link _ensureDockerRunning}. Resolves to Docker's last failure, or `undefined` once Docker runs. */
	private _dockerStart: Promise<ICommandResult | undefined> | undefined;
	private _certificatesFile: Promise<string | undefined> | undefined;
	/** Windows paths of WSL folders by their Linux paths, see {@link _getWslWindowsPath}. */
	private readonly _wslWindowsPaths = new Map<string, string | undefined>();

	constructor(
		@ILogService private readonly _logService: ILogService,
		@IProductService private readonly _productService: IProductService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@INativeEnvironmentService private readonly _environmentService: INativeEnvironmentService,
		@IRequestService private readonly _requestService: IRequestService,
		@IGitHubService private readonly _gitHubService: IGitHubService,
	) {
		super();
	}

	connect(config: IDevContainerAgentHostConfig): Promise<IDevContainerAgentHostConnectResult> {
		this._disconnect(config.connectionId);
		const tokenSource = new CancellationTokenSource();
		this._connectionTokenSources.set(config.connectionId, tokenSource);
		return this._containerOperations.queue(getSourceKey(getConfigSource(config)), async () => {
			try {
				if (tokenSource.token.isCancellationRequested) {
					throw new CancellationError();
				}
				return await this._connect(config, tokenSource);
			} finally {
				if (!this._connectionStores.has(config.connectionId) && this._connectionTokenSources.get(config.connectionId) === tokenSource) {
					this._connectionTokenSources.delete(config.connectionId);
					tokenSource.dispose();
				}
			}
		});
	}

	private async _connect(config: IDevContainerAgentHostConfig, tokenSource: CancellationTokenSource): Promise<IDevContainerAgentHostConnectResult> {
		const source = getConfigSource(config);
		const workspaceKey = getSourceKey(source);
		const initialStage = hasKey(config, { workspaceFolder: true }) ? 'readConfig' : 'prepare';
		if (this._suspendedWorkspaces.has(workspaceKey) && config.resume !== true) {
			this._onDidFailConnect.fire({ connectionId: config.connectionId, stage: initialStage, cause: 'stopped' });
			throw new Error(localize('devContainerAgentHost.containerSuspended', "Dev Container for '{0}' is stopped.", config.name));
		}
		if (this._removedEnvironments.has(workspaceKey)) {
			this._onDidFailConnect.fire({ connectionId: config.connectionId, stage: initialStage, cause: 'removed' });
			throw new Error(localize('devContainerAgentHost.environmentRemoved', "Dev Container '{0}' was deleted.", config.name));
		}
		const store = new DisposableStore();
		store.add(tokenSource);
		store.add(toDisposable(() => {
			if (this._connectionTokenSources.get(config.connectionId) === tokenSource) {
				this._connectionTokenSources.delete(config.connectionId);
			}
		}));
		this._connectionStores.set(config.connectionId, store);
		const engine = config.engine ?? 'docker';
		this._connectionEngines.set(config.connectionId, engine);
		store.add(toDisposable(() => this._connectionEngines.delete(config.connectionId)));
		// Only Docker has the security options and devices to permit nested sandboxing.
		const sandboxEnabled = config.sandboxEnabled && engine === 'docker';
		let sampleContainerStarted = false;
		const registerContainer = (containerId: string) => {
			this._containers.set(workspaceKey, { id: containerId, engine });
			this._connectionWorkspaces.set(config.connectionId, workspaceKey);
			store.add(toDisposable(() => this._connectionWorkspaces.delete(config.connectionId)));
		};
		this._connectStages.set(config.connectionId, { stage: initialStage });

		try {
			this._logService.info(`${LOG_PREFIX} Starting Dev Container for ${config.name} with ${engine}`);
			if (config.sandboxEnabled && !sandboxEnabled) {
				this._reportOutput(config.connectionId, engine === 'appleContainer'
					? localize('devContainerAgentHost.appleContainerSandboxUnsupported', "Sandboxing is not supported in Apple containers.\n")
					: localize('devContainerAgentHost.wslcSandboxUnsupported', "Sandboxing is not supported in WSL containers.\n"));
			}
			if (hasKey(config, { workspaceFolder: true }) && config.requireRunning) {
				// A connection without user action must not start the engine, and finds no running container while it is stopped.
				if (!await this._isEngineRunning(engine, tokenSource.token)) {
					throw tagConnectFailure(new Error(localize('devContainerAgentHost.containerNotRunning', "The Dev Container for '{0}' is not running.", config.name)), 'notRunning');
				}
			} else if (engine === 'appleContainer') {
				await this._startAppleContainerServices(config.connectionId, tokenSource.token);
			} else if (engine === 'docker') {
				await this._ensureDockerRunning(config.connectionId, tokenSource.token);
			}
			let upResult: IDevContainerUpResult;
			let workspaceSelector: string | readonly string[];
			let sandboxEnvironment: NodeJS.ProcessEnv | undefined;
			let repository: IDevContainerRepository | undefined;
			if (hasKey(config, { sampleId: true })) {
				const sample = devContainerSamples.find(sample => sample.id === config.sampleId)!;
				const prepared = await this._prepareSample(config.connectionId, sample, tokenSource.token, containerId => {
					sampleContainerStarted = true;
					registerContainer(containerId);
				}, sandboxEnabled, config.persistUserState);
				upResult = prepared;
				workspaceSelector = prepared.cliArgs;
				repository = prepared.repository;
			} else if (hasKey(config, { environmentId: true })) {
				const prepared = await this._prepareEnvironment(config.connectionId, config, tokenSource.token, registerContainer, sandboxEnabled, config.persistUserState);
				upResult = prepared;
				workspaceSelector = prepared.cliArgs;
			} else {
				workspaceSelector = config.workspaceFolder;
				let configuration: Promise<string>;
				let folderContainer: Lazy<Promise<IDevContainerFolderContainer>>;
				let idLabelArgs: readonly string[] = [];
				if (this._isWsl()) {
					// The CLI merges the configuration of an existing container from its metadata, rather than resolving its
					// Features and image again, only if the read selects the container, which may have the WSL labels. So the
					// container is found with the configuration file of a read without the merged configuration first.
					const configurationFile = this._readDevContainerConfiguration(config.connectionId, config.workspaceFolder, [], tokenSource.token);
					folderContainer = new Lazy(() => this._findFolderContainer(config.workspaceFolder, configurationFile, engine, tokenSource.token));
					idLabelArgs = await this._getIdLabelArgs(folderContainer);
					configuration = this._readDevContainerConfiguration(config.connectionId, config.workspaceFolder, [...idLabelArgs, '--include-merged-configuration'], tokenSource.token);
				} else {
					configuration = this._readDevContainerConfiguration(config.connectionId, config.workspaceFolder, ['--include-merged-configuration'], tokenSource.token);
					folderContainer = new Lazy(() => this._findFolderContainer(config.workspaceFolder, configuration, engine, tokenSource.token));
				}
				const cacheMountArgs = await this._getServerCacheMountArgs(config.connectionId, configuration, tokenSource.token);
				if (sandboxEnabled) {
					const directory = await mkdtemp(join(this._environmentService.tmpDir.fsPath, 'vscode-dev-container-sandbox-'));
					store.add(toDisposable(() => {
						void rm(directory, { recursive: true, force: true }).catch(error => this._logService.error(`${LOG_PREFIX} Failed to remove sandbox override`, error));
					}));
					const sandbox = await this._prepareSandboxConfiguration(configuration, config.workspaceFolder, directory, tokenSource.token);
					workspaceSelector = ['--workspace-folder', config.workspaceFolder, ...sandbox.args];
					sandboxEnvironment = sandbox.environment;
				}
				const userStateMount = config.persistUserState ? await this._getUserStateMountArgs(config.connectionId, config.workspaceFolder, configuration, folderContainer, tokenSource.token) : { args: [], keepExistingFolders: true };
				const selectorArgs = [...typeof workspaceSelector === 'string' ? ['--workspace-folder', workspaceSelector] : workspaceSelector, ...idLabelArgs];
				if (idLabelArgs.length) {
					workspaceSelector = selectorArgs;
				}
				// `up` starts a stopped container, which a connection without user action must not do, so this checks right before it.
				if (config.requireRunning && !await this._isFolderContainerRunning(folderContainer, engine, tokenSource.token)) {
					throw tagConnectFailure(new Error(localize('devContainerAgentHost.containerNotRunning', "The Dev Container for '{0}' is not running.", config.name)), 'notRunning');
				}
				const up = await this._runDevContainerStage(
					config.connectionId,
					'up',
					!!config.persistUserState,
					// Lifecycle commands run after linking user state, so their changes to it persist.
					['up', ...DEV_CONTAINER_LOG_ARGS, ...selectorArgs, ...cacheMountArgs, ...userStateMount.args, ...config.persistUserState ? ['--skip-post-create'] : [], ...config.requireRunning ? ['--expect-existing-container'] : []],
					tokenSource.token,
					sandboxEnvironment,
					parseDevContainerUpResult,
				);
				if (!up.parsed) {
					throw new Error(getDevContainerCliErrorResultMessage(up.stdout) ?? localize('devContainerAgentHost.invalidUpResult', "Dev Container CLI returned an invalid result: {0}", up.stdout.trim() || up.stderr.trim()));
				}
				upResult = up.parsed;
				registerContainer(upResult.containerId);
				this._setConnectStage(config.connectionId, 'link');
				// Containers created with the setting on keep their volume, so they are linked even if it is off now.
				const homeFolder = await this._linkUserState(config.connectionId, upResult.containerId, upResult.remoteUser, !!config.persistUserState, userStateMount.keepExistingFolders, tokenSource.token, {
					selectorArgs,
					environment: sandboxEnvironment,
					remoteEnvSetsHome: async () => {
						try {
							return devContainerRemoteEnvSetsHome([JSON.parse(await configuration).mergedConfiguration]);
						} catch {
							return true;
						}
					},
				});
				if (config.persistUserState) {
					await this._runUserCommands(config.connectionId, [...selectorArgs, '--container-id', upResult.containerId], tokenSource.token, sandboxEnvironment, { homeFolder, user: upResult.remoteUser });
				}
			}

			this._setConnectStage(config.connectionId, 'agentHostStart');
			// Only Docker has the security options and devices for nested sandboxing, and the inspect output with its fields for them.
			const sandboxSupported = engine === 'docker' && await this._getSandboxSupported(config.connectionId, upResult.containerId, tokenSource.token);
			this._onDidChangeSandboxSupport.fire({ connectionId: config.connectionId, supported: sandboxSupported });
			// The container ID skips the CLI's container lookup.
			const execSelector = [...typeof workspaceSelector === 'string' ? ['--workspace-folder', workspaceSelector] : workspaceSelector, '--container-id', upResult.containerId];
			const shell = store.add(await this._startShell(config.connectionId, execSelector, tokenSource.token, sandboxEnvironment));
			const exec = shell.exec;
			const safeDirectoryStopWatch = StopWatch.create(false);
			try {
				await this._configureGitSafeDirectory(config.connectionId, upResult.containerId, upResult.remoteWorkspaceFolder, exec, tokenSource.token);
				safeDirectoryStopWatch.stop();
				this._logService.info(`${LOG_PREFIX} Git safe.directory configuration completed in ${safeDirectoryStopWatch.elapsed()}ms`);
			} catch (error) {
				safeDirectoryStopWatch.stop();
				this._logService.warn(`${LOG_PREFIX} Failed to configure Git safe.directory after ${safeDirectoryStopWatch.elapsed()}ms`, error);
			}
			const [{ stdout: unameS }, { stdout: unameM }, { stdout: libc }] = await Promise.all([
				exec('uname -s'),
				exec('uname -m'),
				exec(DETECT_MUSL_COMMAND),
			]);
			const platform = resolveRemotePlatform(unameS, unameM, libc);
			if (!platform) {
				throw tagConnectFailure(new Error(localize('devContainerAgentHost.unsupportedPlatform', "Unsupported Dev Container platform: {0} {1}", unameS.trim(), unameM.trim())), 'unsupportedPlatform');
			}

			const serverDataFolderName = this._productService.serverDataFolderName ?? '.vscode-server-oss';
			const quality = this._productService.quality || 'insider';
			const cliCacheDir = await this._configureCaches(config.connectionId, upResult.containerId, serverDataFolderName, platform, exec, tokenSource.token);
			const cliInstallation = await ensureRemoteAgentHostCliInstalled(exec, platform, {
				serverDataFolderName,
				quality,
				commit: this._productService.commit,
				reportInstalling: () => this._logService.info(`${LOG_PREFIX} Installing VS Code CLI in Dev Container...`),
				logService: this._logService,
				logPrefix: LOG_PREFIX,
				cliCacheDir,
				reportCacheStatus: message => this._reportOutput(config.connectionId, `${message}\n`),
				archiveFallback: {
					download: url => {
						this._reportOutput(config.connectionId, localize('devContainerAgentHost.downloadingCliOutside', "The Dev Container could not download the Velocity CLI. Downloading it outside the container...\n"));
						return this._downloadCliArchive(url, tokenSource.token);
					},
					upload: async (path, archive) => {
						const { code, stderr } = await this._runDevContainer(config.connectionId, getDevContainerExecArgs(execSelector, `cat > ${path}`), tokenSource.token, sandboxEnvironment, archive);
						if (code !== 0) {
							throw new Error(localize('devContainerAgentHost.cliUploadFailed', "Failed to copy the Velocity CLI into the Dev Container (exit {0}): {1}", code, stderr.trim()));
						}
					},
				},
			}).catch(error => {
				// Failed download and install commands are reported as the installation's.
				throw tagConnectFailure(error, 'cliInstall', 'containerCommand');
			});
			const { cliBin } = cliInstallation;
			const cliDataDir = getRemoteCLIDataDir(serverDataFolderName);
			const initial = await runAgentEndpoints(exec, cliBin, cliDataDir);
			const live = await filterLiveAgentHostEndpoints(exec, initial.endpoints);
			let endpoint = selectAgentHostEndpoint(live, this._productService.quality, undefined);
			if (!endpoint) {
				// The Agent Host keeps this command running, so it cannot share the startup shell.
				const start = (forwarding: boolean) => this._createExec(config.connectionId, execSelector, tokenSource.token, sandboxEnvironment)(`${VSCODE_REMOTE_CONTAINERS_SESSION_ENV}=${shellEscape(this._telemetryService.sessionId)} ${buildAgentHostSpawnCommand(
					cliBin,
					serverDataFolderName,
					initial.userDataPath,
					telemetryLevelToAgentHostValue(this._telemetryService.telemetryLevel),
					{ clientForwarding: forwarding },
				)}`, { ignoreExitCode: true });
				const waitForRegistration = (started: ReturnType<typeof start>) => {
					this._logService.info(`${LOG_PREFIX} Waiting for the new agent host to register...`);
					return waitForStartedStandaloneEndpoint(started, exec, cliBin, cliDataDir, initial.userDataPath, live, {
						timeoutMs: COLD_AGENT_HOST_REGISTRATION_TIMEOUT_MS,
						token: tokenSource.token,
						progress: elapsedMs => this._logService.info(`${LOG_PREFIX} Waiting for the new agent host to register... (${Math.floor(elapsedMs / 1000)} seconds elapsed)`),
					});
				};
				// The client's own CLI and the latest one dev builds use have the option; an older fallback CLI does not.
				const clientForwarding = cliInstallation.fallbackVersion === undefined || cliVersionSupportsClientForwarding(cliInstallation.fallbackVersion);
				if (!clientForwarding) {
					this._logService.warn(`${LOG_PREFIX} Fallback CLI ${cliInstallation.fallbackVersion} cannot start an Agent Host that forwards Git credentials and agents`);
				}
				try {
					endpoint = await waitForRegistration(start(clientForwarding));
				} catch (error) {
					if (!clientForwarding || !(error instanceof AgentHostStartError) || !error.rejectsClientForwarding) {
						throw error;
					}
					this._logService.warn(`${LOG_PREFIX} The CLI does not support --client-forwarding; starting an Agent Host that does not forward Git credentials and agents`);
					endpoint = await waitForRegistration(start(false));
				}
			}

			const relayCommand = `${VSCODE_REMOTE_CONTAINERS_SESSION_ENV}=${shellEscape(this._telemetryService.sessionId)} ${buildAgentRelayCommand(cliBin, cliDataDir, endpoint.instanceId, initial.userDataPath)}`;
			store.delete(shell);
			this._setConnectStage(config.connectionId, 'connect');
			const relay = await this._createRelay(
				config.connectionId,
				execSelector,
				relayCommand,
				endpoint.endpoint,
				endpoint.connectionToken,
				tokenSource.token,
				sandboxEnvironment,
			);
			if (tokenSource.token.isCancellationRequested) {
				relay.dispose();
				throw new CancellationError();
			}
			this._connections.set(config.connectionId, relay);
			store.add(toDisposable(() => this._connections.deleteAndDispose(config.connectionId)));
			if (config.resume === true) {
				this._suspendedWorkspaces.delete(workspaceKey);
			}

			return {
				connectionId: config.connectionId,
				address: `devcontainer:${upResult.containerId}`,
				name: config.name,
				remoteWorkspaceFolder: upResult.remoteWorkspaceFolder,
				sandboxSupported,
				...await this._sharesClientNetwork(tokenSource.token, engine) ? { sharesClientNetwork: true } : {},
				...(repository ? { repository } : {}),
				...(hasKey(config, { workspaceFolder: true }) ? { hostWorkspaceFolder: config.workspaceFolder } : {}),
			};
		} catch (error) {
			const attempt = this._connectStages.get(config.connectionId);
			if (attempt && !isCancellationError(error) && !tokenSource.token.isCancellationRequested) {
				let cause = attempt.cause ?? getConnectFailureCause(error);
				// The Dev Containers CLI doesn't print the output of the engine commands it runs, e.g., `wslc ps` when WSLc's
				// session doesn't start, so these failures have no known cause.
				const engineErrorCode = engine === 'wslc' && cause === 'other' ? await this._checkWslc(config.connectionId, tokenSource.token) : undefined;
				if (engineErrorCode !== undefined) {
					cause = 'daemon';
				}
				if (!tokenSource.token.isCancellationRequested) {
					const cliInstallStep = cause === 'cliInstall' ? getRemoteAgentHostCliInstallStep(error) : undefined;
					// Waiting for the Agent Host to register or its relay to connect timed out.
					this._onDidFailConnect.fire({ connectionId: config.connectionId, stage: cause === 'timeout' ? 'timeout' : attempt.stage, cause, ...cause === 'config' && attempt.configCause ? { configCause: attempt.configCause } : {}, ...engineErrorCode !== undefined ? { engineErrorCode } : {}, ...cliInstallStep ? { cliInstallStep } : {} });
				}
			}
			if (sampleContainerStarted) {
				try {
					await this._changeContainerState(source, 'stop');
				} catch (cleanupError) {
					this._logService.error(`${LOG_PREFIX} Failed to stop sample container after preparation failed`, cleanupError);
					this._reportOutput(config.connectionId, localize('devContainerAgentHost.sampleCleanupFailed', "Failed to stop the sample container after preparation failed: {0}\n", getErrorMessage(cleanupError)));
				}
			}
			if (this._connectionStores.get(config.connectionId) === store) {
				this._connectionStores.deleteAndDispose(config.connectionId);
			}
			throw error;
		} finally {
			this._connectStages.delete(config.connectionId);
		}
	}

	/** Sets what a connection attempt is doing, with why it failed if it is known before the attempt throws. */
	private _setConnectStage(connectionId: string, stage: DevContainerConnectStage, cause?: DevContainerConnectFailureCause, configCause?: DevContainerConnectConfigFailureCause): void {
		if (this._connectStages.has(connectionId)) {
			this._connectStages.set(connectionId, { stage, cause, configCause });
		}
	}

	/**
	 * Checks whether WSLc works by listing its containers. If it doesn't, reports WSLc's error and returns its error code,
	 * `unknown` if it printed none, or `timeout` if it didn't answer in time. Returns `undefined` if WSLc works, if the
	 * check could not run, or if the connection was cancelled.
	 */
	private async _checkWslc(connectionId: string, token: CancellationToken): Promise<string | undefined> {
		const tokenSource = new CancellationTokenSource(token);
		const timer = setTimeout(() => tokenSource.cancel(), DEV_CONTAINER_ENGINE_LOOKUP_TIMEOUT_MS);
		try {
			const result = await this._runDocker(['ps', '--quiet'], tokenSource.token, 'wslc');
			if (result.code === 0) {
				return undefined;
			}
			this._reportOutput(connectionId, localize('devContainerAgentHost.wslcNotWorking', "WSL containers (wslc) are not working (exit {0}): {1}\n", result.code, result.stderr.trim() || result.stdout.trim()));
			return getWslcErrorCode(result.stderr) ?? 'unknown';
		} catch (error) {
			if (token.isCancellationRequested) {
				return undefined;
			}
			if (isCancellationError(error)) {
				this._reportOutput(connectionId, localize('devContainerAgentHost.wslcNotResponding', "WSL containers (wslc) did not respond within {0} seconds.\n", DEV_CONTAINER_ENGINE_LOOKUP_TIMEOUT_MS / 1000));
				return 'timeout';
			}
			this._logService.warn(`${LOG_PREFIX} Cannot check whether WSL containers work`, error);
			return undefined;
		} finally {
			clearTimeout(timer);
			tokenSource.dispose();
		}
	}

	protected _prepareEnvironment(connectionId: string, source: IDevContainerEnvironmentSource, token: CancellationToken, onContainerStarted: (containerId: string) => void, sandboxEnabled?: boolean, persistUserState?: boolean): Promise<IPreparedDevContainerEnvironment> {
		let errorValues: IDevContainerStateErrorValues | undefined;
		return prepareDevContainerEnvironment(source, this._getEnvironmentCacheDirectory(source.environmentId), {
			onContainerStarted,
			docker: args => this._runReportedDocker(connectionId, args, token),
			devcontainer: async args => {
				const stage = args[0] === 'up' ? 'up' : args[0] === 'run-user-commands' ? 'userCommands' : undefined;
				if (!stage) {
					return this._runDevContainer(connectionId, args, token);
				}
				const { stdout, stderr, code, parsed } = await this._runDevContainerStage<unknown>(connectionId, stage, !!persistUserState, args, token, undefined, stage === 'up' ? parseDevContainerUpResult : parseDevContainerUserCommandsResult, errorValues);
				if (stage === 'up' && parsed !== undefined) {
					// Steps after `up`, e.g., cloning a sample, are preparation.
					this._setConnectStage(connectionId, 'prepare');
				}
				return { stdout, stderr, code };
			},
			linkUserState: async (containerId, remoteUser, selectorArgs, keepExistingFolders) => {
				this._setConnectStage(connectionId, 'link');
				errorValues = {
					// The override configuration has no remoteEnv, so only the image's metadata can set HOME.
					homeFolder: await this._linkUserState(connectionId, containerId, remoteUser, !!persistUserState, keepExistingFolders, token, {
						selectorArgs,
						environment: undefined,
						remoteEnvSetsHome: () => this._containerMetadataSetsHome(containerId, token, this._getConnectionEngine(connectionId)),
					}),
					user: remoteUser,
				};
			},
			reportUserStateMount: error => this._reportPreparedUserStateMount(connectionId, error),
			testConfiguration: readDevContainerEnvironmentTestConfiguration(process.env),
			shareServerCache: canEngineShareVolumes(this._getConnectionEngine(connectionId)),
		}, sandboxEnabled, persistUserState);
	}

	private _getEnvironmentCacheDirectory(environmentId: string): string {
		return join(this._environmentService.userDataPath, 'devContainerEnvironments', environmentId);
	}

	/** Reports a sample's or environment's state volume, whose failure also fails the connection. */
	protected _reportPreparedUserStateMount(connectionId: string, error: unknown): void {
		if (error !== undefined) {
			this._setConnectStage(connectionId, 'mount');
		}
		this._onDidReportUserState.fire(error === undefined
			? { connectionId, stage: 'mount', outcome: 'added', target: 'volume' }
			: { connectionId, stage: 'mount', outcome: 'failed', reason: 'volume', target: 'volume', errorMessage: sanitizeDevContainerStateErrorMessage([getErrorMessage(error)]) });
	}

	private async _runReportedDocker(connectionId: string, args: readonly string[], token: CancellationToken): Promise<{ stdout: string; stderr: string; code: number }> {
		const engine = this._getConnectionEngine(connectionId);
		const command = engine === 'docker' ? this._getDockerPath() : engine === 'appleContainer' ? 'docker (Apple container)' : engine;
		this._reportOutput(connectionId, `$ ${command} ${args.map(arg => JSON.stringify(arg)).join(' ')}\n`);
		const result = await this._runDocker(args, token, engine);
		this._reportOutput(connectionId, result.stdout + result.stderr);
		return result;
	}

	/** The container engine of a connection, Docker for connections that ended. */
	protected _getConnectionEngine(connectionId: string): DevContainerEngine {
		return this._connectionEngines.get(connectionId) ?? 'docker';
	}

	protected _prepareSample(connectionId: string, sample: DevContainerSample, token: CancellationToken, onContainerStarted: (containerId: string) => void, sandboxEnabled?: boolean, persistUserState?: boolean): Promise<IPreparedDevContainerSample> {
		let errorValues: IDevContainerStateErrorValues | undefined;
		return prepareDevContainerSample(sample, join(this._environmentService.userDataPath, 'devContainerSamples', sample.id), {
			onContainerStarted,
			docker: args => this._runReportedDocker(connectionId, args, token),
			devcontainer: async args => {
				const stage = args[0] === 'up' ? 'up' : args[0] === 'run-user-commands' ? 'userCommands' : undefined;
				if (!stage) {
					return this._runDevContainer(connectionId, args, token);
				}
				const { stdout, stderr, code, parsed } = await this._runDevContainerStage<unknown>(connectionId, stage, !!persistUserState, args, token, undefined, stage === 'up' ? parseDevContainerUpResult : parseDevContainerUserCommandsResult, errorValues);
				if (stage === 'up' && parsed !== undefined) {
					// Steps after `up`, e.g., cloning a sample, are preparation.
					this._setConnectStage(connectionId, 'prepare');
				}
				return { stdout, stderr, code };
			},
			linkUserState: async (containerId, remoteUser, selectorArgs, configuration, keepExistingFolders) => {
				this._setConnectStage(connectionId, 'link');
				errorValues = {
					homeFolder: await this._linkUserState(connectionId, containerId, remoteUser, !!persistUserState, keepExistingFolders, token, {
						selectorArgs,
						environment: undefined,
						remoteEnvSetsHome: async () => devContainerRemoteEnvSetsHome([configuration]) || this._containerMetadataSetsHome(containerId, token, this._getConnectionEngine(connectionId)),
					}),
					user: remoteUser,
				};
			},
			reportUserStateMount: error => this._reportPreparedUserStateMount(connectionId, error),
			shareServerCache: canEngineShareVolumes(this._getConnectionEngine(connectionId)),
			readSource: async () => {
				const lifetime = new DisposableStore();
				try {
					const cancellationToken = token;
					CancellationToken.throwIfCanceled(cancellationToken);
					const client = lifetime.add(this._gitHubService.acquireAnonymousClient());
					const repository = { owner: 'microsoft', repo: getDevContainerSampleFolder(sample) };
					const commitSha = await client.content.resolveRef(repository, 'HEAD', cancellationToken, { caller: 'agentHost.devContainerSample' });
					const content = await client.content.getRawFile(repository, commitSha, '.devcontainer/devcontainer.json', cancellationToken, { caller: 'agentHost.devContainerSample' });
					return { commitSha, content };
				} finally {
					lifetime.dispose();
				}
			},
		}, sandboxEnabled, persistUserState);
	}

	private async _readDevContainerConfiguration(connectionId: string, workspaceFolder: string, args: readonly string[], token: CancellationToken): Promise<string> {
		const result = await this._runDevContainer(connectionId, ['read-configuration', ...DEV_CONTAINER_LOG_ARGS, '--workspace-folder', workspaceFolder, ...args], token);
		if (result.code !== 0) {
			const error = new Error(`Cannot read Dev Container configuration (exit ${result.code}): ${result.stderr}`);
			// `read-configuration` writes no error result, so its other errors are `noResult`.
			const cause = getDevContainerUpErrorCause(parseDevContainerErrorResult(result.stdout), result.stderr);
			throw cause !== 'noResult' && cause !== 'other' ? tagConnectFailure(error, cause) : error;
		}
		return result.stdout;
	}

	protected async _prepareSandboxConfiguration(configuration: Promise<string>, workspaceFolder: string, directory: string, token: CancellationToken): Promise<IDevContainerSandboxConfiguration> {
		return prepareDevContainerSandboxConfiguration(await configuration, directory, workspaceFolder, await this._resolveDevContainerEnvironment(), token);
	}

	protected async _getSandboxSupported(_connectionId: string, containerId: string, token: CancellationToken): Promise<boolean> {
		const result = await this._runDocker(['inspect', '--format', '{{json .}}', containerId], token);
		if (result.code !== 0) {
			throw new Error(`Cannot inspect Dev Container sandbox options (exit ${result.code}): ${result.stderr}`);
		}
		return isDevContainerSandboxSupported(result.stdout);
	}

	private async _getServerCacheMountArgs(connectionId: string, configuration: Promise<string>, token: CancellationToken): Promise<readonly string[]> {
		if (!canEngineShareVolumes(this._getConnectionEngine(connectionId))) {
			// Nothing else may wait for the configuration; the Dev Container CLI reports its errors when starting the container.
			configuration.catch(error => this._logService.trace(`${LOG_PREFIX} Cannot read the Dev Container configuration`, error));
			return [];
		}
		try {
			if (canAddDevContainerServerCacheMount(await configuration)) {
				return ['--mount', devContainerServerCacheMount];
			}
			this._logService.info(`${LOG_PREFIX} Keeping configured container mounts; server cache sharing requires an existing vscode volume mount`);
		} catch (error) {
			if (isCancellationError(error) || token.isCancellationRequested) {
				throw error;
			}
			this._logService.warn(`${LOG_PREFIX} Cannot add optional shared server cache mount`, error);
			this._reportOutput(connectionId, `Cannot add optional shared server cache mount: ${getErrorMessage(error)}\n`);
		}
		return [];
	}

	/**
	 * Mount arguments for a new container's user state volume. Existing folders in the home folders are kept when linking
	 * unless the container is new or was stopped, so no process may be using them.
	 */
	private async _getUserStateMountArgs(connectionId: string, workspaceFolder: string, configuration: Promise<string>, folderContainer: Lazy<Promise<IDevContainerFolderContainer>>, token: CancellationToken): Promise<{ readonly args: readonly string[]; readonly keepExistingFolders: boolean }> {
		this._setConnectStage(connectionId, 'mount');
		let output: string;
		try {
			output = await configuration;
		} catch (error) {
			if (isCancellationError(error) || token.isCancellationRequested) {
				throw error;
			}
			// The Dev Container CLI reports the error when starting the container.
			this._logService.info(`${LOG_PREFIX} Not keeping user state on a volume: cannot read the configuration`, error);
			this._reportOutput(connectionId, 'Not keeping user state on a volume: cannot read the configuration.\n');
			this._onDidReportUserState.fire({ connectionId, stage: 'mount', outcome: 'skipped', reason: 'configUnreadable' });
			return { args: [], keepExistingFolders: true };
		}
		let reason = 'config';
		let target: string | undefined;
		let keepExistingFolders = true;
		try {
			const { content, error } = devContainerStateConfigurationValidator.validate(JSON.parse(output));
			if (error) {
				throw new Error(`Invalid Dev Container configuration: ${error.message}`);
			}
			const mountTarget = getDevContainerStateMountTarget(content.configuration, content.mergedConfiguration?.mounts);
			target = getDevContainerStateTargetKind(mountTarget);
			// Only new containers get the mount; adding it to an existing Compose container could recreate it.
			reason = 'listContainers';
			// `--mount` does not substitute ${devcontainerId}, so compute the id from the labels `up` gives a new container.
			const engine = this._getConnectionEngine(connectionId);
			const { idLabels, states: folderStates } = await this._getFolderContainerStates(folderContainer, engine, token);
			let states = folderStates;
			let composeLookupError: unknown;
			if (!states.length && content.configuration.dockerComposeFile !== undefined) {
				try {
					states = await this._listComposeContainerStates(workspaceFolder, output, engine, token);
				} catch (error) {
					if (isCancellationError(error) || token.isCancellationRequested) {
						throw error;
					}
					// The CLI runs `initializeCommand` first, which may create the Compose files or their env files. Without the lookup, add the mount as before.
					composeLookupError = error;
					this._logService.info(`${LOG_PREFIX} Cannot look up an existing Compose container, adding the user state volume`, error);
					this._reportOutput(connectionId, `Cannot look up an existing Compose container, adding the user state volume: ${getErrorMessage(error)}\n`);
				}
			}
			keepExistingFolders = states.some(isDevContainerRunning);
			if (states.length) {
				this._logService.info(`${LOG_PREFIX} Keeping existing container mounts; only new containers keep user state on a volume`);
				this._onDidReportUserState.fire({ connectionId, stage: 'mount', outcome: 'existingContainer', target });
				return { args: [], keepExistingFolders };
			}
			reason = 'volume';
			await this._ensureUserStateVolume(idLabels, token, engine);
			this._onDidReportUserState.fire({ connectionId, stage: 'mount', outcome: 'added', target, ...composeLookupError ? { reason: 'composeContainer', errorMessage: sanitizeDevContainerStateErrorMessage([getErrorMessage(composeLookupError)]) } : {} });
			return { args: ['--mount', getDevContainerStateMount(idLabels, mountTarget)], keepExistingFolders };
		} catch (error) {
			if (isCancellationError(error) || token.isCancellationRequested) {
				throw error;
			}
			this._logService.warn(`${LOG_PREFIX} Cannot add user state volume mount`, error);
			this._reportOutput(connectionId, `Cannot add user state volume mount: ${getErrorMessage(error)}\n`);
			this._onDidReportUserState.fire({ connectionId, stage: 'mount', outcome: 'failed', reason, target, errorMessage: sanitizeDevContainerStateErrorMessage([getErrorMessage(error)]) });
			return { args: [], keepExistingFolders };
		}
	}

	private async _ensureUserStateVolume(idLabels: readonly string[], token: CancellationToken, engine: DevContainerEngine): Promise<void> {
		const name = getDevContainerStateVolumeName(idLabels);
		const volumes = await this._runDocker(['volume', 'ls', '--format', '{{.Name}}'], token, engine);
		if (volumes.code !== 0) {
			throw new Error(`Cannot list Docker volumes (exit ${volumes.code}): ${volumes.stderr}`);
		}
		if (volumes.stdout.split(/\r?\n/).includes(name)) {
			const inspected = await this._runDocker(['volume', 'inspect', '--format', '{{json .Labels}}', name], token, engine);
			if (inspected.code !== 0) {
				throw new Error(`Cannot inspect Docker volume ${name} (exit ${inspected.code}): ${inspected.stderr}`);
			}
			if (!isDevContainerStateVolumeFor(JSON.parse(inspected.stdout), idLabels)) {
				throw new Error(`Docker volume ${name} is not the state volume of this dev container`);
			}
			return;
		}
		const created = await this._runDocker(['volume', 'create', ...getDevContainerStateVolumeLabels(idLabels).flatMap(label => ['--label', label]), name], token, engine);
		if (created.code !== 0) {
			throw new Error(`Cannot create Docker volume ${name} (exit ${created.code}): ${created.stderr}`);
		}
	}

	/**
	 * Links user state folders to the container's user state volume, if it has one. `enabled` is whether the setting is on.
	 * `keepExistingFolders` is whether the container was running before `up`, so its processes may be using the folders.
	 * Returns the container user's home folder if it was read.
	 */
	private async _linkUserState(connectionId: string, containerId: string, remoteUser: string | undefined, enabled: boolean, keepExistingFolders: boolean, token: CancellationToken, userQuery: IDevContainerUserQuery): Promise<string | undefined> {
		let reason = 'inspect';
		let target: string | undefined;
		let exitCode: number | undefined;
		let homeFolder: string | undefined;
		let progress: IDevContainerStateLinkProgress | undefined;
		const getProgress = () => progress && {
			restoredFolders: progress.restoredFolders,
			movedFolders: progress.movedFolders,
			createdFolders: progress.createdFolders,
			existingFolders: progress.existingFolders,
			skippedFolders: progress.skippedFolders,
			skipReasons: progress.skipReasons,
			...(progress.scriptUser ? { scriptUser: progress.scriptUser } : {}),
			...(progress.capChown !== undefined ? { capChown: progress.capChown, capDacOverride: progress.capDacOverride, capDacReadSearch: progress.capDacReadSearch, capFowner: progress.capFowner } : {}),
			...(progress.stateOwner ? { stateOwner: progress.stateOwner } : {}),
			...(progress.volumeOwner ? { volumeOwner: progress.volumeOwner } : {}),
		};
		try {
			const mount = findDevContainerStateMount(await this._getContainerMounts(connectionId, containerId, token));
			if (!mount) {
				if (enabled) {
					this._onDidReportUserState.fire({ connectionId, stage: 'link', outcome: 'noMount' });
				}
				return undefined;
			}
			target = getDevContainerStateTargetKind(mount.Destination);
			reason = 'remoteUser';
			if (!remoteUser) {
				throw new Error('The Dev Container CLI did not report the remote user');
			}
			reason = 'user';
			const engine = this._getConnectionEngine(connectionId);
			const userScript = 'id -u; id -g; printf "%s\\n" "$HOME"';
			// The Agent Host's shell gets `remoteEnv`, which can set another HOME. Only the slower `devcontainer exec` resolves it.
			const user = await userQuery.remoteEnvSetsHome()
				? await this._runDevContainer(connectionId, getDevContainerExecArgs([...userQuery.selectorArgs, '--container-id', containerId], userScript), token, userQuery.environment)
				: await this._runDocker(['exec', '--user', remoteUser, containerId, '/bin/sh', '-c', userScript], token, engine);
			const [uid, gid, home] = user.stdout.trim().split(/\r?\n/);
			homeFolder = home;
			if (user.code !== 0 || !uid || !gid || !homeFolder) {
				exitCode = user.code;
				throw new Error(`Cannot read the Dev Container user (exit ${user.code}): ${user.stderr}`);
			}
			reason = 'options';
			const command = buildLinkDevContainerStateCommand({
				volumePath: mount.Destination,
				homeFolder,
				uid,
				gid,
				serverDataFolderName: this._productService.serverDataFolderName ?? '.vscode-server-oss',
				keepExistingFolders,
			});
			reason = 'script';
			const linked = await this._runDocker(['exec', '--user', 'root', containerId, '/bin/sh', '-c', command], token, engine);
			this._reportOutput(connectionId, linked.stderr);
			exitCode = linked.code;
			progress = parseLinkDevContainerStateOutput(linked.stdout);
			if (linked.code !== 0) {
				throw new Error(`Cannot link user state (exit ${linked.code}): ${linked.stderr}`);
			}
			const skippedMessage = getDevContainerStateLinkSkippedMessage(progress);
			this._logService.info(skippedMessage ? `${LOG_PREFIX} Not keeping user state on volume ${mount.Name}: ${skippedMessage}` : `${LOG_PREFIX} Keeping user state on volume ${mount.Name}`);
			this._onDidReportUserState.fire({ connectionId, stage: 'link', outcome: progress.skipped ?? (progress.homeFound ? 'linked' : 'homeNotFound'), ...(progress.skipped ? { step: progress.step } : {}), target, ...getProgress() });
		} catch (error) {
			if (isCancellationError(error) || token.isCancellationRequested) {
				throw error;
			}
			if (!enabled && reason === 'inspect') {
				// With the setting off, only containers known to have a state volume are linked.
				this._logService.trace(`${LOG_PREFIX} Cannot check for a user state volume`, error);
				return undefined;
			}
			this._logService.warn(`${LOG_PREFIX} Cannot keep user state on its volume`, error);
			this._reportOutput(connectionId, `Cannot keep user state on its volume: ${getErrorMessage(error)}\n`);
			const errorMessage = sanitizeDevContainerStateErrorMessage([getErrorMessage(error)], { homeFolder, user: remoteUser });
			const security = reason === 'inspect' ? {} : await this._getContainerSecurityOptions(containerId, token, this._getConnectionEngine(connectionId));
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			this._onDidReportUserState.fire({ connectionId, stage: 'link', outcome: 'failed', reason, step: progress?.step, exitCode, target, ...getProgress(), ...security, errorMessage });
		}
		return homeFolder;
	}

	/** Whether the container's Dev Container metadata, which includes the image's, sets HOME in `remoteEnv`. */
	private async _containerMetadataSetsHome(containerId: string, token: CancellationToken, engine: DevContainerEngine): Promise<boolean> {
		const result = await this._runDocker(['inspect', '--format', '{{index .Config.Labels "devcontainer.metadata"}}', containerId], token, engine);
		try {
			const metadata: unknown = JSON.parse(result.stdout);
			return devContainerRemoteEnvSetsHome(Array.isArray(metadata) ? metadata : [metadata]);
		} catch {
			// `devcontainer exec` resolves HOME without the metadata.
			return true;
		}
	}

	private async _runUserCommands(connectionId: string, selectorArgs: readonly string[], token: CancellationToken, environment: NodeJS.ProcessEnv | undefined, errorValues: IDevContainerStateErrorValues): Promise<void> {
		const result = await this._runDevContainerStage(connectionId, 'userCommands', true, ['run-user-commands', ...DEV_CONTAINER_LOG_ARGS, ...selectorArgs], token, environment, parseDevContainerUserCommandsResult, errorValues);
		if (!result.parsed) {
			throw new Error(getDevContainerCliErrorResultMessage(result.stdout) ?? localize('devContainerAgentHost.lifecycleFailed', "Dev Container lifecycle commands failed: {0}", result.stdout.trim() || result.stderr.trim()));
		}
	}

	/**
	 * Runs a Dev Container CLI command and reports its outcome for user state telemetry; `parsed` is set only if it succeeded.
	 * Reports the outcome and the fixed error cause with the setting on and off, to compare, but error messages only with it on.
	 */
	private async _runDevContainerStage<T>(connectionId: string, stage: 'up' | 'userCommands', persistUserState: boolean, args: readonly string[], token: CancellationToken, environment: NodeJS.ProcessEnv | undefined, parse: (stdout: string) => T | undefined, errorValues?: IDevContainerStateErrorValues): Promise<{ stdout: string; stderr: string; code: number; parsed: T | undefined }> {
		this._setConnectStage(connectionId, stage);
		const lifecycle = stage === 'up' ? { lifecycleInUp: !args.includes('--skip-post-create') } : {};
		let result: { stdout: string; stderr: string; code: number };
		try {
			result = await this._runDevContainer(connectionId, args, token, environment);
		} catch (error) {
			if (!isCancellationError(error) && !token.isCancellationRequested) {
				const errorCause = getDevContainerUpErrorCause(undefined, getErrorMessage(error));
				this._onDidReportUserState.fire({ connectionId, stage, outcome: 'failed', reason: 'run', errorCause, ...lifecycle, ...persistUserState ? { errorMessage: sanitizeDevContainerStateErrorMessage([getErrorMessage(error)], errorValues) } : {} });
			}
			throw error;
		}
		const parsed = parse(result.stdout);
		const succeeded = result.code === 0 && parsed !== undefined;
		if (succeeded) {
			this._onDidReportUserState.fire({ connectionId, stage, outcome: 'succeeded', ...lifecycle });
		} else {
			const errorResult = parseDevContainerErrorResult(result.stdout);
			const errorCause = getDevContainerUpErrorCause(errorResult, result.stderr);
			// The connection attempt fails with an error that no longer has the CLI's error result.
			this._setConnectStage(connectionId, stage, errorCause, getDevContainerUpConfigErrorCause(errorResult));
			this._onDidReportUserState.fire({ connectionId, stage, outcome: 'failed', reason: result.code !== 0 ? 'exitCode' : 'result', exitCode: result.code, errorCause, ...lifecycle, ...persistUserState ? { errorMessage: getDevContainerCliErrorMessage(result.stdout, result.stderr, errorValues) } : {} });
		}
		return { stdout: result.stdout, stderr: result.stderr, code: result.code, parsed: succeeded ? parsed : undefined };
	}

	private async _configureCaches(connectionId: string, containerId: string, serverDataFolderName: string, platform: { os: string; arch: string }, exec: ISshExec, token: CancellationToken): Promise<string | undefined> {
		if (!canEngineShareVolumes(this._getConnectionEngine(connectionId))) {
			this._logService.info(`${LOG_PREFIX} Keeping the container's own CLI cache; its engine cannot share the vscode volume between containers`);
			return undefined;
		}
		const reportError = (kind: string, error: Error) => {
			this._logService.warn(`${LOG_PREFIX} Shared ${kind} cache unavailable; keeping the existing CLI cache`, error);
			this._reportOutput(connectionId, `Shared ${kind} cache unavailable; keeping the existing CLI cache: ${getErrorMessage(error)}\n`);
		};
		try {
			const mounts = await this._getContainerMounts(connectionId, containerId, token);
			if (!mounts.some(mount => mount.Type === 'volume' && mount.Name === 'vscode' && mount.Destination === '/vscode')
				|| mounts.some(mount => mount.Destination.startsWith('/vscode/'))) {
				throw new Error('The shared vscode volume is not mounted at /vscode without nested mounts');
			}
			const { stdout } = await exec('id -u; id -g');
			const [uid, gid] = stdout.trim().split(/\r?\n/);
			let cliCacheDir: string | undefined;
			for (const kind of ['server', 'CLI'] as const) {
				if (kind === 'CLI' && !this._productService.commit) {
					continue;
				}
				try {
					const cachePath = kind === 'server' ? getDevContainerServerCachePath(serverDataFolderName, platform) : getDevContainerCliCachePath(serverDataFolderName, platform);
					const created = await this._runDocker([
						'exec', '--user', 'root', containerId, '/bin/sh', '-c', buildCreateDevContainerCacheCommand(cachePath, uid, gid),
					], token, this._getConnectionEngine(connectionId));
					if (created.code !== 0) {
						throw new Error(`Unable to prepare shared ${kind} cache (exit ${created.code}): ${created.stderr}`);
					}
					if (kind === 'server') {
						await exec(buildLinkDevContainerServerCacheCommand(serverDataFolderName, cachePath));
						this._logService.info(`${LOG_PREFIX} Using shared server cache at ${cachePath}`);
						this._reportOutput(connectionId, `Using shared server cache at ${cachePath}\n`);
					} else {
						cliCacheDir = cachePath;
					}
				} catch (error) {
					if (isCancellationError(error) || token.isCancellationRequested) {
						throw error;
					}
					reportError(kind, error);
				}
			}
			return cliCacheDir;
		} catch (error) {
			if (isCancellationError(error) || token.isCancellationRequested) {
				throw error;
			}
			reportError('server', error);
			return undefined;
		}
	}

	private async _configureGitSafeDirectory(connectionId: string, containerId: string, remoteWorkspaceFolder: string, exec: ISshExec, token: CancellationToken): Promise<void> {
		const rootResult = await exec(
			`command -v git >/dev/null 2>&1 && ROOT_FOLDER="$(git -C ${shellEscape(remoteWorkspaceFolder)} rev-parse --show-toplevel)" && test "$(stat -c %u "$ROOT_FOLDER")" != "$(id -u)" && printf '%s' "$ROOT_FOLDER"`,
			{ ignoreExitCode: true },
		);
		const rootFolder = rootResult.stdout.trim()
			|| /dubious ownership in repository at '(?<root>.+)'/.exec(rootResult.stderr)?.groups?.root;
		if (!rootFolder || !posix.isAbsolute(rootFolder)) {
			return;
		}

		const mounts = await this._getContainerMounts(connectionId, containerId, token);
		const mount = findContainingBindMount(mounts, rootFolder);
		if (!mount) {
			this._logService.trace(`${LOG_PREFIX} Git root '${rootFolder}' is not within a bind mount`);
			return;
		}

		const relativePath = posix.relative(mount.Destination, rootFolder);
		const hostRootFolder = join(mount.Source, relativePath);
		if (!await this._isHostDirectoryOwnedByCurrentUser(hostRootFolder, token)) {
			this._logService.trace(`${LOG_PREFIX} Git root '${hostRootFolder}' is not owned by the current host user`);
			return;
		}

		const configured = await exec('git config --global --get-all safe.directory', { ignoreExitCode: true });
		if (configured.stdout.split(/\r?\n/).includes(rootFolder)) {
			return;
		}
		await exec(`git config --global --add safe.directory ${shellEscape(rootFolder)}`);
		this._logService.info(`${LOG_PREFIX} Added Git root '${rootFolder}' to the Dev Container user's safe.directory list`);
	}

	protected async _getContainerMounts(connectionId: string, containerId: string, token: CancellationToken): Promise<readonly IDevContainerMount[]> {
		const result = await this._runDocker(
			['inspect', '--format', '{{json .Mounts}}', containerId],
			token,
			this._getConnectionEngine(connectionId),
		);
		if (result.code !== 0) {
			throw new Error(localize('devContainerAgentHost.dockerInspectFailed', "Docker inspect failed (exit {0}): {1}", result.code, result.stderr));
		}
		const mounts = parseDevContainerMounts(result.stdout);
		this._logService.trace(`${LOG_PREFIX} Inspected container mounts for ${connectionId}`);
		return mounts;
	}

	/** Reads the container's security settings for link failure telemetry, if Docker can inspect it. */
	protected async _getContainerSecurityOptions(containerId: string, token: CancellationToken, engine: DevContainerEngine = 'docker'): Promise<IDevContainerSecurityOptions> {
		try {
			const result = await this._runDocker(['inspect', '--format', '{{json .HostConfig}}', containerId], token, engine);
			return result.code === 0 ? getDevContainerSecurityOptions(JSON.parse(result.stdout)) : {};
		} catch (error) {
			if (isCancellationError(error)) {
				throw error;
			}
			this._logService.trace(`${LOG_PREFIX} Cannot inspect the container's security settings`, error);
			return {};
		}
	}

	protected async _isHostDirectoryOwnedByCurrentUser(path: string, token: CancellationToken): Promise<boolean> {
		if (process.platform !== 'win32') {
			const userId = process.getuid?.();
			return userId !== undefined && (await stat(path)).uid === userId;
		}

		const result = await this._runLocalCommand(
			'powershell',
			[
				'-NoProfile',
				'-NonInteractive',
				'-Command',
				'(Get-Acl .).Owner; [System.Security.Principal.WindowsIdentity]::GetCurrent().Name',
			],
			await this._resolveShellEnvironment(),
			token,
			path,
		);
		if (result.code !== 0) {
			throw new Error(localize('devContainerAgentHost.ownerLookupFailed', "Unable to check the owner of {0}: {1}", path, result.stderr));
		}
		const [owner, user] = result.stdout.trim().split(/\r?\n/);
		return !!owner && owner === user;
	}

	protected _createExec(connectionId: string, workspaceFolder: string | readonly string[], token: CancellationToken, environment?: NodeJS.ProcessEnv): ISshExec {
		return toDevContainerExec(command => this._runDevContainer(connectionId, getDevContainerExecArgs(workspaceFolder, command), token, environment));
	}

	/** Downloads the CLI archive outside the container, for a container that cannot download it. */
	protected _downloadCliArchive(url: string, token: CancellationToken): Promise<VSBuffer> {
		return downloadRemoteAgentHostCliArchive(this._requestService, url, 'devContainerAgentHost.downloadCLI', token);
	}

	/** Starts one container shell for all startup commands; each separate Dev Container CLI exec takes seconds to start. */
	protected async _startShell(connectionId: string, workspaceFolder: string | readonly string[], token: CancellationToken, environmentOverride?: NodeJS.ProcessEnv): Promise<IDevContainerShellExec> {
		const environment = environmentOverride ?? await this._resolveDevContainerEnvironment();
		const dockerCli = await this._getDevContainerDockerCli(connectionId);
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const args = getDevContainerShellArgs(workspaceFolder);
		this._reportOutput(connectionId, `$ devcontainer ${args.map(arg => JSON.stringify(arg)).join(' ')}\n`);
		const shell = new DevContainerShell(this._spawnDevContainer(args, environment, dockerCli), token, text => this._reportOutput(connectionId, text));
		return { exec: toDevContainerExec(command => shell.run(command)), dispose: () => shell.dispose() };
	}

	protected _runLocalCommand(command: string, args: readonly string[], environment: NodeJS.ProcessEnv, token: CancellationToken, cwd?: string): Promise<{ stdout: string; stderr: string; code: number }> {
		return new Promise((resolve, reject) => {
			if (token.isCancellationRequested) {
				reject(new CancellationError());
				return;
			}
			const child = spawn(command, args, {
				cwd,
				env: environment,
				stdio: ['ignore', 'pipe', 'pipe'],
				windowsHide: true,
			});
			let stdout = '';
			let stderr = '';
			let settled = false;
			const finish = (error: Error | undefined, code: number | null) => {
				if (settled) {
					return;
				}
				settled = true;
				cancellationListener.dispose();
				if (error) {
					reject(error);
				} else if (token.isCancellationRequested) {
					reject(new CancellationError());
				} else {
					resolve({ stdout, stderr, code: code ?? -1 });
				}
			};
			const cancellationListener = token.onCancellationRequested(() => {
				if (!child.killed) {
					child.kill();
				}
			});
			child.stdout.on('data', data => stdout += data.toString());
			child.stderr.on('data', data => stderr += data.toString());
			child.once('error', error => finish(error, null));
			child.once('close', code => finish(undefined, code));
		});
	}

	protected async _createRelay(
		connectionId: string,
		workspaceFolder: string | readonly string[],
		command: string,
		endpoint: AgentHostEndpointAddress,
		connectionToken: string | undefined,
		token: CancellationToken,
		environmentOverride?: NodeJS.ProcessEnv,
	): Promise<IDevContainerRelay> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const [environment, nativeRequire, dockerCli] = await Promise.all([
			environmentOverride ?? this._resolveDevContainerEnvironment(),
			this._getNativeRequire(),
			this._getDevContainerDockerCli(connectionId),
		]);
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const child = this._spawnDevContainer(getDevContainerExecArgs(workspaceFolder, command), environment, dockerCli);
		const cancellationListener = token.onCancellationRequested(() => {
			if (!child.killed) {
				child.kill();
			}
		});
		child.stderr.on('data', data => {
			const text = data.toString();
			this._reportOutput(connectionId, text);
			this._logService.trace(`${LOG_PREFIX} relay stderr: ${text.trimEnd()}`);
		});
		const duplex = Duplex.from({ readable: child.stdout, writable: child.stdin });
		const WS = nativeRequire('ws') as typeof WebSocket;
		const urlHost = endpoint.type === 'tcp' ? formatAgentHostUrlHost(endpoint.host) : '127.0.0.1';
		const urlPort = endpoint.type === 'tcp' ? endpoint.port : 80;
		let url = `ws://${urlHost}:${urlPort}`;
		if (connectionToken) {
			url += `?tkn=${encodeURIComponent(connectionToken)}`;
		}
		const webSocket = new WS(url, { createConnection: () => duplex });

		try {
			await waitForDevContainerRelayConnection(webSocket, child, token);
		} catch (error) {
			webSocket.once('error', closeError => this._logService.trace(`${LOG_PREFIX} relay WebSocket close error: ${getErrorMessage(closeError)}`));
			webSocket.close();
			if (!child.killed) {
				child.kill();
			}
			throw error;
		} finally {
			cancellationListener.dispose();
		}

		const relay = new DevContainerRelay(child, webSocket);
		webSocket.on('error', error => this._logService.warn(`${LOG_PREFIX} relay WebSocket error`, error));
		webSocket.on('message', data => {
			const message = Array.isArray(data)
				? Buffer.concat(data).toString()
				: data instanceof ArrayBuffer
					? Buffer.from(new Uint8Array(data)).toString()
					: data.toString();
			this._onDidRelayMessage.fire({ connectionId, data: message });
		});
		const close = (source: string) => {
			if (this._connections.get(connectionId) === relay) {
				this._logService.info(`${LOG_PREFIX} Relay ${connectionId} closed: ${source}.`);
				this._connections.deleteAndDispose(connectionId);
				this._connectionStores.deleteAndDispose(connectionId);
				this._onDidRelayClose.fire(connectionId);
				this._onDidCloseConnection.fire(connectionId);
			}
		};
		webSocket.once('close', (code: number, reason: Buffer | undefined) => close(`the Agent Host WebSocket closed (code ${code}${reason?.length ? `, ${reason.toString()}` : ''})`));
		child.once('close', (code: number | null, signal: NodeJS.Signals | null) => close(`the relay process exited (${signal ? `signal ${signal}` : `code ${code}`})`));
		return relay;
	}

	/** Runs the Dev Container CLI, with `input` written to its stdin. */
	protected async _runDevContainer(connectionId: string, args: readonly string[], token: CancellationToken, environmentOverride?: NodeJS.ProcessEnv, input?: VSBuffer): Promise<{ stdout: string; stderr: string; code: number }> {
		const environment = environmentOverride ?? await this._resolveDevContainerEnvironment();
		const dockerCli = await this._getDevContainerDockerCli(connectionId);
		return new Promise((resolve, reject) => {
			if (token.isCancellationRequested) {
				reject(new CancellationError());
				return;
			}
			this._reportOutput(connectionId, `$ devcontainer ${args.map(arg => JSON.stringify(arg)).join(' ')}\n`);
			const child = this._spawnDevContainer(args, environment, dockerCli);
			let stdout = '';
			let stderr = '';
			let settled = false;
			const finish = (error: Error | undefined, code: number | null) => {
				if (settled) {
					return;
				}
				settled = true;
				cancellationListener.dispose();
				if (error) {
					reject(error);
				} else if (token.isCancellationRequested) {
					reject(new CancellationError());
				} else {
					resolve({ stdout, stderr, code: code ?? -1 });
				}
			};
			const cancellationListener = token.onCancellationRequested(() => {
				if (!child.killed) {
					child.kill();
				}
			});
			child.stdout.on('data', data => {
				const text = data.toString();
				stdout += text;
				this._reportOutput(connectionId, text);
			});
			child.stderr.on('data', data => {
				const text = data.toString();
				stderr += text;
				this._reportOutput(connectionId, text);
			});
			child.once('error', error => {
				finish(error, null);
			});
			child.once('close', code => finish(undefined, code));
			if (input) {
				// A command that exits before reading its input fails with its exit code.
				child.stdin.on('error', error => this._logService.trace(`${LOG_PREFIX} Failed to write the input of a Dev Container command`, error));
				child.stdin.end(input.buffer);
			}
		});
	}

	private async _getNativeRequire(): Promise<NodeJS.Require> {
		if (!this._nativeRequire) {
			const nodeModule = await import('node:module');
			this._nativeRequire = nodeModule.createRequire(import.meta.url);
		}
		return this._nativeRequire;
	}

	protected abstract _resolveUserShellEnvironment(): Promise<typeof process.env>;

	protected _useSystemCertificates(): boolean {
		return true;
	}

	protected async _sharesClientNetwork(_token: CancellationToken, _engine: DevContainerEngine): Promise<boolean> {
		return false;
	}

	/** Whether a connection may launch Docker Desktop when Docker's daemon is not running, see {@link _ensureDockerRunning}. */
	protected async _canLaunchDocker(_token: CancellationToken): Promise<boolean> {
		return false;
	}

	/** Launches Docker Desktop without waiting for Docker, and returns whether it launched. */
	protected async _launchDockerDesktop(_environment: typeof process.env): Promise<boolean> {
		return false;
	}

	protected _resolveShellEnvironment(): Promise<typeof process.env> {
		this._shellEnvironment ??= this._doResolveShellEnvironment();
		return this._shellEnvironment;
	}

	protected async _doResolveShellEnvironment(inheritedEnvironment = process.env, platform = process.platform): Promise<typeof process.env> {
		let shellEnvironment: typeof process.env = {};
		try {
			shellEnvironment = await this._resolveUserShellEnvironment();
		} catch (error) {
			this._logService.error(`${LOG_PREFIX} Unable to resolve shell environment; using inherited environment`, error);
		}
		const environment = { ...inheritedEnvironment, ...shellEnvironment };
		const path = environment.PATH || '';
		// Match Remote Containers' macOS fallback when shell resolution leaves Docker off PATH.
		if (platform === 'darwin' && !/(^|:)\/usr\/local\/bin(:|$)/i.test(path)) {
			environment.PATH = path ? `${path}:/usr/local/bin` : '/usr/local/bin';
			this._logService.trace(`${LOG_PREFIX} Adding /usr/local/bin to PATH for macOS Docker discovery`);
		}
		return environment;
	}

	protected async _resolveDevContainerEnvironment(): Promise<typeof process.env> {
		const environment = await this._resolveShellEnvironment();
		const path = await this._resolveCertificatesFile(environment);
		return path ? { ...environment, NODE_EXTRA_CA_CERTS: path } : environment;
	}

	/** Matches Remote Containers: a supplied bundle is used as-is; otherwise system roots are written once when enabled. */
	protected _resolveCertificatesFile(environment: typeof process.env): Promise<string | undefined> {
		this._certificatesFile ??= this._doResolveCertificatesFile(environment);
		return this._certificatesFile;
	}

	private async _doResolveCertificatesFile(environment: typeof process.env): Promise<string | undefined> {
		if (environment.NODE_EXTRA_CA_CERTS && await this._isFile(environment.NODE_EXTRA_CA_CERTS)) {
			return environment.NODE_EXTRA_CA_CERTS;
		}
		if (!this._useSystemCertificates()) {
			return undefined;
		}
		const certificates = await this._requestService.loadCertificates();
		return certificates.length ? this._writeCertificatesFile(certificates) : undefined;
	}

	protected async _isFile(path: string): Promise<boolean> {
		try {
			return (await stat(path)).isFile();
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === 'ENOENT' || code === 'ENOTDIR') {
				return false;
			}
			throw error;
		}
	}

	/** The configuration file that `up --workspace-folder` selects, as the Dev Containers CLI does. */
	private async _getDefaultConfigFile(workspaceFolder: string): Promise<string> {
		const nested = join(workspaceFolder, '.devcontainer', 'devcontainer.json');
		return await this._isFile(nested) ? nested : join(workspaceFolder, '.devcontainer.json');
	}

	protected async _writeCertificatesFile(certificates: readonly string[]): Promise<string | undefined> {
		const directory = this._getCertificatesDirectory();
		await prepareOwnerOnlyDirectory(directory);
		return writeCertificatesFile(certificates, directory, this._logService);
	}

	protected _getCertificatesDirectory(): string {
		const owner = process.getuid?.().toString()
			?? createHash('sha256').update(this._environmentService.userDataPath).digest('hex').slice(0, 12);
		return join(this._environmentService.tmpDir.fsPath, `vscode-dev-container-${owner}`);
	}

	protected _reportOutput(connectionId: string, data: string): void {
		this._onDidOutput.fire({ connectionId, data });
	}

	isDockerAvailable(): Promise<boolean> {
		return this._resolveDockerExecutable().then(executable => executable !== undefined);
	}

	/**
	 * Lists the folder containers of every available engine. An engine that fails or stalls is left out, so it can't hide
	 * the others' containers; the listing only fails when every engine does, with a cancellation only when every engine
	 * stalled. A folder with containers in several engines is listed once, with the first engine that runs one, or else
	 * that has one, in the order of {@link devContainerEngines}.
	 */
	async listFolderContainers(): Promise<readonly IDevContainerHostFolderContainer[]> {
		// The shared process reloads dev.containers.dockerPath for the engines, see `DevContainerAgentHostMainService`.
		const { available } = await this.getEngines();
		const listings = await Promise.allSettled(available.map(engine => this._listFolderContainers(engine)));
		const folders = new Map<string, IDevContainerHostFolderContainer>();
		for (const [i, listing] of listings.entries()) {
			if (listing.status === 'rejected') {
				// For example, the Docker engine is not running or did not answer in time.
				this._logService.trace(`${LOG_PREFIX} Could not list the folder containers of ${available[i]}`, listing.reason);
				continue;
			}
			for (const container of listing.value) {
				const folder = URI.file(container.workspaceFolder).toString();
				const listed = folders.get(folder);
				if (!listed || container.running && !listed.running) {
					folders.set(folder, { folder, running: container.running, engine: available[i] });
				}
			}
		}
		const failures = listings.filter((listing): listing is PromiseRejectedResult => listing.status === 'rejected');
		if (failures.length && failures.length === listings.length) {
			// The first failure in the order of `devContainerEngines` decides the cause, so it is deterministic when engines
			// fail differently, e.g., Docker's daemon is not running and WSLc fails otherwise. Clients report a cancellation,
			// which a stalled engine's timeout causes, as the listing timing out, so it only decides when every engine stalled.
			const failure = failures.find(failure => !isCancellationError(failure.reason));
			if (!failure) {
				throw failures[0].reason;
			}
			const cause = getConnectFailureCause(failure.reason);
			throw new DevContainerFolderContainersError(isDevContainerFolderContainersFailureCause(cause) ? cause : 'other', getErrorMessage(failure.reason));
		}
		return [...folders.values()];
	}

	/** Lists an engine's folder containers, see {@link parseDevContainerFolderContainers}. Rejects when the engine fails or stalls. */
	private async _listFolderContainers(engine: DevContainerEngine): Promise<readonly { readonly workspaceFolder: string; readonly running: boolean }[]> {
		// A stalled engine must not keep the caller waiting.
		const tokenSource = new CancellationTokenSource();
		const timer = setTimeout(() => tokenSource.cancel(), DevContainerFolderContainersLookupTimeoutMs);
		try {
			const filters = ['--filter', 'label=devcontainer.local_folder', '--filter', 'label=devcontainer.config_file'];
			if (engine === 'wslc') {
				// WSLc's `ps` prints JSON with all labels joined by commas, which label values may contain, so `inspect` reads them.
				const listed = await this._runDocker(['ps', '--all', '--quiet', ...filters], tokenSource.token, engine);
				if (listed.code !== 0) {
					// WSLc doesn't work, e.g., its session doesn't start, which failed connections find with `_checkWslc` and also report as `daemon`.
					throw tagConnectFailure(new Error(`Cannot list WSLc containers (exit ${listed.code}): ${listed.stderr || listed.stdout}`), 'daemon');
				}
				const ids = listed.stdout.split(/\s+/).filter(id => id);
				if (!ids.length) {
					return [];
				}
				// A container removed since `ps` fails `inspect`, which still prints the others.
				const inspected = await this._runDocker(['inspect', '--format', 'json', ...ids], tokenSource.token, engine);
				const containers = parseWslcFolderContainers(inspected.stdout, process.platform);
				if (!containers) {
					throw new Error(`Cannot inspect WSLc containers (exit ${inspected.code}): ${inspected.stderr}`);
				}
				return containers;
			}
			const result = await this._runDocker(['ps', '--all', ...filters, '--format', devContainerFolderContainerFormat], tokenSource.token, engine);
			if (result.code !== 0) {
				throw new Error(`Cannot list Docker containers (exit ${result.code}): ${result.stderr}`);
			}
			const wslWindowsPaths = this._isWsl() ? new Map<string, string>() : undefined;
			if (wslWindowsPaths) {
				await Promise.all(getWslFolderContainerCandidates(result.stdout).map(async folder => {
					try {
						const windowsPath = await this._getWslWindowsPath(folder, tokenSource.token);
						if (windowsPath !== undefined) {
							wslWindowsPaths.set(folder, windowsPath);
						}
					} catch (error) {
						if (isCancellationError(error)) {
							throw error;
						}
						// The folder's containers with the extension's labels aren't listed, while its others are.
						this._logService.warn(`${LOG_PREFIX} Cannot list a WSL folder's containers that Dev Containers labeled with its Windows path`, getErrorMessage(error));
					}
				}));
			}
			return parseDevContainerFolderContainers(result.stdout, process.platform, wslWindowsPaths);
		} finally {
			clearTimeout(timer);
			tokenSource.dispose();
		}
	}

	/**
	 * Finds the containers that `up` reuses for the folder and its selected configuration file. In WSL, Dev Containers
	 * labels the container of a folder that it opens from a WSL window with the folder's Windows path, so that container
	 * is shared with such windows. A container with the CLI's default labels, which earlier versions created, is used
	 * until one with the extension's labels exists, and a new container gets the extension's labels.
	 */
	private async _findFolderContainer(workspaceFolder: string, configuration: Promise<string>, engine: DevContainerEngine, token: CancellationToken): Promise<IDevContainerFolderContainer> {
		const { configPath } = parseDevContainerSandboxConfiguration(await configuration);
		const defaultIdLabels = getDefaultDevContainerIdLabels(process.platform, workspaceFolder, configPath);
		const windowsFolder = await this._getWslWindowsPath(workspaceFolder, token);
		if (windowsFolder === undefined) {
			return { idLabels: defaultIdLabels, explicitIdLabels: false, states: await this._listContainerStates(defaultIdLabels, engine, token) };
		}
		const wslIdLabels = getWslDevContainerIdLabels(windowsFolder, configPath);
		const states = await this._listContainerStates(wslIdLabels, engine, token);
		const defaultStates = states.length ? [] : await this._listContainerStates(defaultIdLabels, engine, token);
		return defaultStates.length
			? { idLabels: defaultIdLabels, explicitIdLabels: false, states: defaultStates }
			: { idLabels: wslIdLabels, explicitIdLabels: true, states };
	}

	private async _listContainerStates(idLabels: readonly string[], engine: DevContainerEngine, token: CancellationToken): Promise<string[]> {
		const result = await this._runDocker(['ps', '-a', '--format', '{{.State}}', ...idLabels.flatMap(label => ['--filter', `label=${label}`])], token, engine);
		if (result.code !== 0) {
			throw new Error(`Cannot list Docker containers (exit ${result.code}): ${result.stderr}`);
		}
		return result.stdout.split(/\r?\n/).filter(state => state.trim());
	}

	/**
	 * States of the container that `up` reuses for a Compose configuration's service. The CLI finds it by its Compose
	 * project and service labels, so it also reuses a container without the id labels, e.g., from `docker compose up`.
	 */
	private async _listComposeContainerStates(workspaceFolder: string, configuration: string, engine: DevContainerEngine, token: CancellationToken): Promise<string[]> {
		const { configPath, service, dockerComposeFile } = parseDevContainerSandboxConfiguration(configuration);
		if (!service || dockerComposeFile === undefined) {
			return [];
		}
		const serviceLabel = `${composeServiceLabel}=${service}`;
		// Avoids reading the Compose configuration when no container has the service.
		if (!(await this._listContainerStates([serviceLabel], engine, token)).length) {
			return [];
		}
		const project = await getDevContainerComposeProjectName(workspaceFolder, configPath, dockerComposeFile, await this._resolveShellEnvironment(), async (files, envFile) => {
			// Like the CLI, from the workspace folder. The `docker compose` plugin is Compose v2+, which supports `--profile '*'`.
			const result = await this._runDocker(['compose', ...files.flatMap(file => ['-f', file]), ...envFile ? ['--env-file', envFile] : [], '--profile', '*', 'config'], token, engine, workspaceFolder);
			if (result.code !== 0) {
				throw new Error(`Cannot read the Docker Compose configuration (exit ${result.code}): ${result.stderr}`);
			}
			return result.stdout;
		});
		return this._listContainerStates([`${composeProjectLabel}=${project}`, serviceLabel], engine, token);
	}

	/**
	 * `--id-label` arguments selecting the folder's container for each CLI call, unless it has the CLI's default labels.
	 * Failing to find the container, including when its configuration can't be read, fails the connection, as `up` with
	 * other labels could create a second container.
	 */
	private async _getIdLabelArgs(folderContainer: Lazy<Promise<IDevContainerFolderContainer>>): Promise<readonly string[]> {
		const { idLabels, explicitIdLabels } = await folderContainer.value;
		return explicitIdLabels ? idLabels.flatMap(label => ['--id-label', label]) : [];
	}

	/**
	 * Whether this host runs in WSL for windows on Windows, whose Dev Containers extension labels the containers of the
	 * host's folders with their Windows paths. A desktop's shared process doesn't, even in WSL: its windows run there.
	 */
	protected _isWsl(): boolean {
		return false;
	}

	/**
	 * The Windows path with which Dev Containers labels the container of a folder in the WSL distribution's file system
	 * that it opens from a WSL window: `wslpath -w` output, such as `\\wsl.localhost\Ubuntu\home\me\project`. Undefined
	 * outside WSL and for folders on Windows drives, such as `/mnt/c/project`, whose containers Dev Containers labels like
	 * those of Windows folders. Throws if `wslpath` fails, as the folder's container could then not be found.
	 */
	private async _getWslWindowsPath(folder: string, token: CancellationToken): Promise<string | undefined> {
		if (!this._isWsl()) {
			return undefined;
		}
		const linuxFolder = posix.resolve(folder);
		if (this._wslWindowsPaths.has(linuxFolder)) {
			return this._wslWindowsPaths.get(linuxFolder);
		}
		const result = await this._runLocalCommand('wslpath', ['-w', linuxFolder], process.env, token);
		const windowsPath = result.stdout.trim();
		if (result.code !== 0 || !windowsPath) {
			throw new Error(`Cannot get the Windows path of a WSL folder (exit ${result.code}): ${result.stderr.trim()}`);
		}
		// Like `isWslPath` in Dev Containers.
		const labelPath = /^\\\\wsl(?:\.localhost|\$)?\\/i.test(windowsPath) ? windowsPath : undefined;
		this._wslWindowsPaths.set(linuxFolder, labelPath);
		return labelPath;
	}

	/**
	 * The folder's container, with current states: states from an earlier lookup, such as the one that selects its labels
	 * in WSL, are queried again, as another client may have started or stopped the container since.
	 */
	private async _getFolderContainerStates(folderContainer: Lazy<Promise<IDevContainerFolderContainer>>, engine: DevContainerEngine, token: CancellationToken): Promise<IDevContainerFolderContainer> {
		const lookedUp = folderContainer.hasValue;
		const container = await folderContainer.value;
		return lookedUp ? { ...container, states: await this._listContainerStates(container.idLabels, engine, token) } : container;
	}

	/**
	 * Whether the containers that `up` reuses for the folder and its selected configuration file run. Another
	 * configuration file's container may run while that one is stopped, and `up` would start it.
	 */
	private async _isFolderContainerRunning(folderContainer: Lazy<Promise<IDevContainerFolderContainer>>, engine: DevContainerEngine, token: CancellationToken): Promise<boolean> {
		const { states } = await this._getFolderContainerStates(folderContainer, engine, token);
		return states.length > 0 && states.every(isDevContainerRunning);
	}

	async getEngines(source?: DevContainerAgentHostSource): Promise<IDevContainerEngines> {
		const available = await this._getAvailableEngines();
		// With Docker alone, there is no other engine to keep using. A WSLc or Apple container is reported even without
		// Docker, since clients that do not create new containers with that engine still keep using existing ones.
		const existing = source !== undefined && available.some(engine => engine !== 'docker') ? (await this._findExistingEngine(source, available)).existing : undefined;
		return { available, ...(existing ? { existing } : {}) };
	}

	private async _getAvailableEngines(): Promise<DevContainerEngine[]> {
		const resolved = await Promise.all(devContainerEngines.map(async engine => await this._resolveEngineExecutable(engine) ? engine : undefined));
		return resolved.filter((engine): engine is DevContainerEngine => engine !== undefined);
	}

	/**
	 * The first engine with a container or volume of the source. Without one, `error` is the first lookup that failed or stalled,
	 * which leaves open whether that engine has one.
	 */
	private async _findExistingEngine(source: DevContainerAgentHostSource, engines: readonly DevContainerEngine[]): Promise<{ readonly existing?: DevContainerEngine; readonly error?: unknown }> {
		const known = this._containers.get(getSourceKey(source))?.engine;
		if (known && engines.includes(known)) {
			return { existing: known };
		}
		let firstError: { readonly error: unknown } | undefined;
		for (const engine of engines) {
			const tokenSource = new CancellationTokenSource();
			const timer = setTimeout(() => tokenSource.cancel(), DEV_CONTAINER_ENGINE_LOOKUP_TIMEOUT_MS);
			try {
				if (await this._hasSourceContainer(source, engine, tokenSource.token)) {
					return { existing: engine };
				}
			} catch (error) {
				// For example, the Docker engine is not running or did not answer in time.
				this._logService.trace(`${LOG_PREFIX} Could not look for an existing container in ${engine}`, error);
				firstError ??= { error };
			} finally {
				clearTimeout(timer);
				tokenSource.dispose();
			}
		}
		return firstError ?? {};
	}

	/**
	 * Whether the engine has the container or state volume of a workspace's selected configuration, or an environment's
	 * or a sample's volume, which outlive their containers. Another configuration's container is not the one `up` reuses.
	 */
	private async _hasSourceContainer(source: DevContainerAgentHostSource, engine: DevContainerEngine, token: CancellationToken): Promise<boolean> {
		const docker = (args: readonly string[]) => this._runDocker(args, token, engine);
		if (typeof source === 'string') {
			const idLabels = getDefaultDevContainerIdLabels(process.platform, source, await this._getDefaultConfigFile(source));
			return !!checked(await docker(['ps', '--all', '--quiet', ...idLabels.flatMap(label => ['--filter', `label=${label}`])]), 'docker ps').trim()
				|| !!checked(await docker(['volume', 'ls', '--quiet', '--filter', `label=${devContainerStateIdLabel}=${getDevContainerId(idLabels)}`]), 'docker volume ls').trim();
		}
		if (hasKey(source, { environmentId: true })) {
			return hasDevContainerEnvironmentVolume(source.environmentId, docker);
		}
		const sample = devContainerSamples.find(sample => sample.id === source.sampleId);
		if (!sample) {
			throw new Error(localize('devContainerAgentHost.unknownSample', "Unknown Dev Container sample: {0}", source.sampleId));
		}
		return !!checked(await docker(['volume', 'ls', '--quiet', '--filter', `label=${getDevContainerSampleVolumeLabel(sample)}`]), 'docker volume ls').trim();
	}

	async stopContainer(source: DevContainerAgentHostSource): Promise<boolean> {
		return this._containerOperations.queue(getSourceKey(source), () => this._changeContainerState(source, 'stop'));
	}

	async hasEnvironmentVolume(environmentId: string): Promise<boolean> {
		if (!await this.isDockerAvailable()) {
			return false;
		}
		// A stalled Docker engine must not keep the caller's connection waiting.
		const tokenSource = new CancellationTokenSource();
		const timer = setTimeout(() => tokenSource.cancel(), DevContainerEnvironmentVolumeLookupTimeoutMs);
		try {
			return await hasDevContainerEnvironmentVolume(environmentId, args => this._runDocker(args, tokenSource.token));
		} catch (error) {
			// For example, the Docker engine is not running or did not answer in time.
			this._logService.trace(`${LOG_PREFIX} Could not list the volumes of environment ${environmentId}`, error);
			return false;
		} finally {
			clearTimeout(timer);
			tokenSource.dispose();
		}
	}

	async removeContainer(source: DevContainerAgentHostSource): Promise<boolean> {
		if (typeof source !== 'string' && hasKey(source, { environmentId: true })) {
			const environmentId = source.environmentId;
			return this._containerOperations.queue(getSourceKey(source), () => this._removeEnvironment(environmentId));
		}
		return this._containerOperations.queue(getSourceKey(source), () => this._changeContainerState(source, 'rm'));
	}

	/** Deletes an environment on request, including its workspace volume, even while other windows use it. */
	private async _removeEnvironment(environmentId: string): Promise<boolean> {
		const key = getSourceKey({ environmentId });
		// Connections queued behind this removal must not recreate the environment, unless the removal fails and the client keeps it.
		this._removedEnvironments.add(key);
		try {
			const connectionIds = [...this._connectionWorkspaces]
				.filter(([, workspace]) => workspace === key)
				.map(([connectionId]) => connectionId);
			// Other clients' relays are closed on their behalf, so they learn it rather than wait for their requests to time out.
			for (const connectionId of connectionIds) {
				this._closeConnection(connectionId);
			}
			const engine = await this._getEnvironmentEngine(environmentId);
			await removeDevContainerEnvironment(environmentId, this._getEnvironmentCacheDirectory(environmentId), args => this._runDocker(args, CancellationToken.None, engine));
		} catch (error) {
			this._removedEnvironments.delete(key);
			throw error;
		}
		this._containers.delete(key);
		return true;
	}

	/**
	 * The engine with the environment's volume, or the preferred available engine, which only removes its cached configuration.
	 * Throws when an engine could not be checked, rather than reporting the environment removed while its volume may remain.
	 */
	private async _getEnvironmentEngine(environmentId: string): Promise<DevContainerEngine> {
		const available = await this._getAvailableEngines();
		if (available.length <= 1) {
			// Removing the environment with the only engine reports that engine's errors.
			return available[0] ?? 'docker';
		}
		const { existing, error } = await this._findExistingEngine({ environmentId }, available);
		if (existing) {
			return existing;
		}
		if (error !== undefined) {
			throw new Error(localize('devContainerAgentHost.environmentEngineUnknown', "Could not check the container engines for the environment's volume: {0}", getErrorMessage(error)));
		}
		return available[0];
	}

	private async _changeContainerState(source: DevContainerAgentHostSource, operation: 'stop' | 'rm'): Promise<boolean> {
		const workspaceKey = getSourceKey(source);
		const container = this._containers.get(workspaceKey);
		if (!container) {
			return true;
		}
		const { id: containerId, engine } = container;
		const sessionIds = await this._findContainerSessionIds(containerId, engine);
		const foreignSessionIds = sessionIds.filter(sessionId => sessionId !== this._telemetryService.sessionId);
		if (foreignSessionIds.length > 0) {
			this._logService.info(`${LOG_PREFIX} Skipping container ${operation === 'rm' ? 'removal' : 'stop'} for ${workspaceKey}: ${foreignSessionIds.length} other VS Code session(s) are active.`);
			return false;
		}
		this._suspendedWorkspaces.add(workspaceKey);
		const connectionIds = [...this._connectionWorkspaces]
			.filter(([, workspace]) => workspace === workspaceKey)
			.map(([connectionId]) => connectionId);
		await Promise.all(connectionIds.map(connectionId => this.disconnect(connectionId)));
		const operationLabel = operation === 'rm' ? 'removal' : 'stop';
		this._logService.info(`${LOG_PREFIX} Requesting container ${operationLabel} for ${workspaceKey} (container ${containerId}, ${engine}).`);
		const args = operation === 'rm' ? ['rm', '--force', containerId] : ['stop', containerId];
		const result = await this._runDocker(args, CancellationToken.None, engine);
		const missing = missingContainerPattern.test(result.stderr);
		if (result.code !== 0 && !missing) {
			throw new Error(localize('devContainerAgentHost.containerLifecycleFailed', "Docker failed to {0} Dev Container '{1}' (exit {2}): {3}", operation === 'rm' ? 'remove' : 'stop', containerId, result.code, result.stderr.trim()));
		}
		this._logService.info(`${LOG_PREFIX} Completed container ${operationLabel} for ${workspaceKey} (container ${containerId}${missing ? ', which no longer existed' : ''}).`);
		if (operation === 'rm' || missing) {
			this._containers.delete(workspaceKey);
		}
		return true;
	}

	private async _findContainerSessionIds(containerId: string, engine: DevContainerEngine): Promise<readonly string[]> {
		const script = `for env in /proc/[0-9]*/environ; do [ -r "$env" ] || continue; tr '\\0' '\\n' < "$env" 2>/dev/null | sed -n 's/^${VSCODE_REMOTE_CONTAINERS_SESSION_ENV}=//p'; done`;
		const result = await this._runDocker(['exec', containerId, '/bin/sh', '-c', script], CancellationToken.None, engine);
		if (result.code !== 0) {
			if (/is not running/i.test(result.stderr) || missingContainerPattern.test(result.stderr)) {
				return [];
			}
			throw new Error(localize('devContainerAgentHost.containerSessionCheckFailed', "Unable to check active Velocity sessions in Dev Container '{0}' (exit {1}): {2}", containerId, result.code, result.stderr.trim()));
		}
		return [...new Set(result.stdout.split('\n').map(value => value.trim()).filter(value => value.length > 0))];
	}

	/** Runs a Docker CLI command with the engine's CLI, see {@link toWslcCommand} for WSLc and {@link getContainerWrapperPath} for Apple's container. */
	protected async _runDocker(args: readonly string[], token: CancellationToken = CancellationToken.None, engine: DevContainerEngine = 'docker', cwd?: string): Promise<{ stdout: string; stderr: string; code: number }> {
		const executable = await this._getEngineExecutable(engine);
		const environment = await this._resolveShellEnvironment();
		if (engine === 'wslc') {
			const command = toWslcCommand(args);
			return command.transformResult(await this._runLocalCommand(executable, command.args, environment, token, cwd));
		}
		if (engine === 'appleContainer') {
			return this._runLocalCommand(executable, args, getContainerWrapperEnvironment(environment, await this._resolveEngineExecutable(engine) ?? 'container'), token, cwd);
		}
		return this._runLocalCommand(executable, args, environment, token, cwd);
	}

	private _resolveDockerExecutable(): Promise<string | undefined> {
		const path = this._getDockerPath();
		if (this._dockerExecutable?.path !== path) {
			this._dockerExecutable = {
				path,
				executable: this._resolveShellEnvironment().then(environment => findExecutable(path, undefined, undefined, environment)),
			};
		}
		return this._dockerExecutable.executable;
	}

	protected _getDockerPath(): string {
		return 'docker';
	}

	/** The Docker CLI of an engine: Docker's, WSLc, or for Apple's container the wrapper that runs Apple's CLI. */
	private async _getEngineExecutable(engine: DevContainerEngine): Promise<string> {
		const executable = await this._resolveEngineExecutable(engine);
		if (!executable) {
			throw tagConnectFailure(new Error(engine === 'wslc'
				? localize('devContainerAgentHost.wslcUnavailable', "WSL containers (wslc) are not available.")
				: engine === 'appleContainer'
					? localize('devContainerAgentHost.appleContainerUnavailable', "Apple container is not available.")
					: localize('devContainerAgentHost.dockerUnavailable', "Docker is not available.")), 'engineUnavailable');
		}
		return engine === 'appleContainer' ? getContainerWrapperPath() : executable;
	}

	/**
	 * Resolves an engine's CLI from the shell environment. Only Windows hosts resolve WSLc, a Windows CLI that hosts in WSL
	 * could not pass their Linux paths to, and only macOS hosts resolve Apple's `container` CLI. A missing Apple CLI is
	 * looked up again next time, so that installing it, e.g. with the Install Apple Container command, needs no restart.
	 */
	protected _resolveEngineExecutable(engine: DevContainerEngine): Promise<string | undefined> {
		if (engine === 'docker') {
			return this._resolveDockerExecutable();
		}
		if (engine === 'appleContainer') {
			if (process.platform !== 'darwin') {
				return Promise.resolve(undefined);
			}
			this._appleContainerExecutable ??= this._lookUpAppleContainerExecutable();
			return this._appleContainerExecutable;
		}
		this._wslcExecutable ??= process.platform === 'win32'
			? this._resolveShellEnvironment().then(environment => findExecutable('wslc', undefined, undefined, environment))
			: Promise.resolve(undefined);
		return this._wslcExecutable;
	}

	/**
	 * Found as the wrapper finds it, also at the path of its environment variable, and passed to the wrapper, see
	 * `getContainerWrapperEnvironment`, so the services start and all commands run with the same CLI.
	 */
	private async _lookUpAppleContainerExecutable(): Promise<string | undefined> {
		const executable = await findContainerExecutable(await this._resolveShellEnvironment());
		if (!executable) {
			this._appleContainerExecutable = undefined;
		}
		return executable;
	}

	/**
	 * Starts the services of Apple's container, which its CLI needs and which don't start with macOS, unless they run.
	 * Starting installs Apple's recommended Linux kernel if there is none yet.
	 */
	private async _startAppleContainerServices(connectionId: string, token: CancellationToken): Promise<void> {
		const executable = await this._resolveEngineExecutable('appleContainer');
		if (!executable) {
			// Running a Docker command reports that Apple container is not available.
			return;
		}
		const environment = await this._resolveShellEnvironment();
		// `system start` makes Apple's API available, which `system status` checks, before it installs the kernel, so a
		// connection waits for a start in progress, also one that began while it checked the status.
		if (!this._appleContainerServicesStart) {
			if (await this._isAppleContainerRunning(executable, token) && !this._appleContainerServicesStart) {
				return;
			}
		}
		this._reportOutput(connectionId, localize('devContainerAgentHost.appleContainerStarting', "Starting Apple container's services...\n"));
		if (!this._appleContainerServicesStart) {
			// Not cancelled with the connection, since other connections wait for it, and stopping it could interrupt the kernel's installation.
			const start = this._runLocalCommand(executable, ['system', 'start', '--enable-kernel-install'], environment, CancellationToken.None);
			this._appleContainerServicesStart = start;
			const done = () => {
				if (this._appleContainerServicesStart === start) {
					this._appleContainerServicesStart = undefined;
				}
			};
			start.then(done, done);
		}
		const result = await raceCancellationError(this._appleContainerServicesStart, token);
		this._reportOutput(connectionId, result.stdout + result.stderr);
		if (result.code !== 0) {
			throw tagConnectFailure(new Error(localize('devContainerAgentHost.appleContainerStartFailed', "Could not start Apple container's services (exit {0}): {1}", result.code, result.stderr.trim() || result.stdout.trim())), 'daemon');
		}
	}

	private async _isAppleContainerRunning(executable: string, token: CancellationToken): Promise<boolean> {
		const status = await this._runLocalCommand(executable, ['system', 'status'], await this._resolveShellEnvironment(), token);
		return status.code === 0;
	}

	/** Whether an engine runs, without starting it, so that its containers can be listed. */
	private async _isEngineRunning(engine: DevContainerEngine, token: CancellationToken): Promise<boolean> {
		if (engine === 'docker') {
			return !await this._checkDocker(token);
		}
		if (engine === 'appleContainer') {
			const executable = await this._resolveEngineExecutable(engine);
			// Without Apple's CLI, running a Docker command reports that Apple container is not available.
			return !executable || await this._isAppleContainerRunning(executable, token);
		}
		return true;
	}

	/**
	 * Checks that Docker runs with `docker version`, as the Dev Containers extension does. Returns Docker's failure, or
	 * `undefined` if Docker runs, or if the check could not run or did not answer in time, which leaves it to the
	 * commands that need Docker to report a failure.
	 */
	private async _checkDocker(token: CancellationToken): Promise<ICommandResult | undefined> {
		const tokenSource = new CancellationTokenSource(token);
		const timer = setTimeout(() => tokenSource.cancel(), DEV_CONTAINER_ENGINE_LOOKUP_TIMEOUT_MS);
		try {
			const result = await this._runDocker(['version'], tokenSource.token);
			// As in the Dev Containers extension, a connection error in the output fails the check too.
			return result.code !== 0 || /cannot connect/i.test(result.stdout) ? result : undefined;
		} catch (error) {
			if (token.isCancellationRequested || getConnectFailureCause(error) === 'engineUnavailable') {
				throw error;
			}
			this._logService.warn(`${LOG_PREFIX} Cannot check whether Docker runs`, error);
			return undefined;
		} finally {
			clearTimeout(timer);
			tokenSource.dispose();
		}
	}

	/**
	 * Checks that Docker runs, so that a connection fails with the Dev Containers extension's message rather than the first
	 * command that needs Docker. If Docker's daemon is not running and Docker Desktop may be launched, see
	 * {@link _canLaunchDocker}, launches it and waits for Docker as the extension does.
	 */
	private async _ensureDockerRunning(connectionId: string, token: CancellationToken): Promise<void> {
		// A connection waits for a launch in progress, also one that began while it checked Docker.
		if (!this._dockerStart) {
			const failure = await this._checkDocker(token);
			if (!failure) {
				return;
			}
			if (!this._dockerStart && (!dockerNotRunningPattern.test(failure.stdout + failure.stderr) || !await this._canLaunchDocker(token))) {
				throw this._getDockerFailure(connectionId, failure);
			}
			// A connection cancelled while checking whether Docker Desktop may be launched does not launch it.
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			if (!this._dockerStart) {
				// Not cancelled with the connection, since other connections wait for it.
				const start = this._launchDocker(failure);
				this._dockerStart = start;
				const done = () => {
					if (this._dockerStart === start) {
						this._dockerStart = undefined;
					}
				};
				start.then(done, done);
			}
		}
		this._reportOutput(connectionId, localize('devContainerAgentHost.dockerStarting', "Starting Docker...\n"));
		const failure = await raceCancellationError(this._dockerStart, token);
		if (failure) {
			throw this._getDockerFailure(connectionId, failure);
		}
	}

	/** Launches Docker Desktop and checks Docker until it runs. Returns Docker's last failure, or `undefined` once it runs. */
	private async _launchDocker(failure: ICommandResult): Promise<ICommandResult | undefined> {
		try {
			if (!await this._launchDockerDesktop(await this._resolveShellEnvironment())) {
				return failure;
			}
		} catch (error) {
			this._logService.warn(`${LOG_PREFIX} Cannot launch Docker Desktop`, error);
			return failure;
		}
		for (let poll = 0; poll < DOCKER_START_POLLS; poll++) {
			await timeout(DOCKER_START_POLL_INTERVAL_MS);
			const result = await this._checkDocker(CancellationToken.None);
			if (!result) {
				return undefined;
			}
			failure = result;
			if (!dockerNotRunningPattern.test(failure.stdout + failure.stderr)) {
				break;
			}
		}
		return failure;
	}

	/** Reports Docker's failure and returns the error with the Dev Containers extension's message for it. */
	private _getDockerFailure(connectionId: string, failure: ICommandResult): Error {
		this._reportOutput(connectionId, failure.stdout + failure.stderr);
		const output = (failure.stderr || failure.stdout).toLowerCase();
		const message = !output.includes('permission denied')
			? localize('devContainerAgentHost.dockerNotRunning', "Docker returned an error. Make sure the Docker daemon is running.")
			: output.includes('ssh')
				? localize('devContainerAgentHost.dockerSshPermissionDenied', "Cannot connect to Docker daemon using 'ssh'. Make sure public/private keys are set up for connecting without keyboard interaction.")
				: localize('devContainerAgentHost.dockerPermissionDenied', "Current user does not have permission to run 'docker'. Try adding the user to the 'docker' group.");
		return tagConnectFailure(new Error(message), 'daemon');
	}

	/** The Docker CLI that the Dev Containers CLI runs for a connection, see {@link _spawnDevContainer}. */
	protected async _getDevContainerDockerCli(connectionId: string): Promise<IDevContainerDockerCli> {
		const engine = this._getConnectionEngine(connectionId);
		if (engine === 'docker') {
			return { path: this._getDockerPath() };
		}
		const path = await this._getEngineExecutable(engine);
		return engine === 'appleContainer' ? { path, containerExecutable: await this._resolveEngineExecutable(engine) } : { path };
	}

	protected _spawnDevContainer(
		args: readonly string[],
		environment: NodeJS.ProcessEnv,
		dockerCli: IDevContainerDockerCli = { path: this._getDockerPath() },
	): ChildProcessWithoutNullStreams {
		const dockerArgs = dockerCli.path !== 'docker' ? ['--docker-path', dockerCli.path] : [];
		const spawnEnvironment = this._getDevContainerSpawnEnvironment(environment);
		return spawn(process.execPath, [getDevContainerCliPath(), args[0], ...dockerArgs, ...args.slice(1)], {
			stdio: ['pipe', 'pipe', 'pipe'],
			// The wrapper runs the Apple CLI that the host found, see `_resolveEngineExecutable`.
			env: dockerCli.containerExecutable ? getContainerWrapperEnvironment(spawnEnvironment, dockerCli.containerExecutable) : spawnEnvironment,
		});
	}

	protected _getDevContainerSpawnEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
		const spawnEnvironment: NodeJS.ProcessEnv = { ...environment, ELECTRON_RUN_AS_NODE: '1' };
		delete spawnEnvironment.NODE_OPTIONS;
		delete spawnEnvironment.VSCODE_INSPECTOR_OPTIONS;
		return spawnEnvironment;
	}

	async relaySend(connectionId: string, message: string): Promise<void> {
		const relay = this._connections.get(connectionId);
		if (!relay) {
			throw new Error(`Dev Container Agent Host connection '${connectionId}' is not available.`);
		}
		relay.send(message);
	}

	async disconnect(connectionId: string): Promise<void> {
		this._disconnect(connectionId);
	}

	private _disconnect(connectionId: string): void {
		this._connectionTokenSources.get(connectionId)?.cancel();
		this._connectionStores.deleteAndDispose(connectionId);
		this._connections.deleteAndDispose(connectionId);
	}

	/** Disconnects a relay, which `_disconnect` does silently, and reports that it closed. */
	private _closeConnection(connectionId: string): void {
		const connected = this._connections.has(connectionId);
		this._disconnect(connectionId);
		if (connected) {
			this._onDidRelayClose.fire(connectionId);
			this._onDidCloseConnection.fire(connectionId);
		}
	}

	override dispose(): void {
		for (const tokenSource of this._connectionTokenSources.values()) {
			tokenSource.cancel();
		}
		super.dispose();
	}
}

/** Docker Desktop's app on macOS and executable on Windows, which the Dev Containers extension launches. */
function getDockerDesktopPath(): string | undefined {
	if (process.platform === 'darwin') {
		return '/Applications/Docker.app';
	}
	if (process.platform === 'win32') {
		return join(process.env.ProgramW6432 || 'C:\\Program Files', 'Docker', 'Docker', 'Docker Desktop.exe');
	}
	return undefined;
}

/** Shared-process adapter that preserves the desktop's shell and certificate settings. */
export class DevContainerAgentHostMainService extends DevContainerAgentHostService {
	constructor(
		@ILogService private readonly _mainLogService: ILogService,
		@IProductService productService: IProductService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@INativeEnvironmentService private readonly _nativeEnvironmentService: INativeEnvironmentService,
		@IRequestService requestService: IRequestService,
		@IGitHubService gitHubService: IGitHubService,
	) {
		super(_mainLogService, productService, telemetryService, _nativeEnvironmentService, requestService, gitHubService);
	}

	override async isDockerAvailable(): Promise<boolean> {
		// The renderer can observe setting changes before the shared process reloads them.
		await this._configurationService.reloadConfiguration();
		return super.isDockerAvailable();
	}

	override async getEngines(source?: DevContainerAgentHostSource): Promise<IDevContainerEngines> {
		// As for isDockerAvailable, dev.containers.dockerPath may have changed.
		await this._configurationService.reloadConfiguration();
		return super.getEngines(source);
	}

	protected override _resolveUserShellEnvironment(): Promise<typeof process.env> {
		return getResolvedShellEnv(this._configurationService, this._mainLogService, { ...this._nativeEnvironmentService.args, 'force-user-env': true }, process.env);
	}

	protected override _useSystemCertificates(): boolean {
		return this._configurationService.getValue<boolean>('http.systemCertificates') !== false;
	}

	/** WSLc is an engine of its own, so a Docker path naming it is ignored, which keeps Docker available next to it. */
	protected override _getDockerPath(): string {
		const dockerPath = this._configurationService.getValue<string>('dev.containers.dockerPath');
		return dockerPath && !isWslcExecutable(dockerPath) ? dockerPath : 'docker';
	}

	protected override async _sharesClientNetwork(token: CancellationToken, engine: DevContainerEngine): Promise<boolean> {
		if (engine === 'wslc' || engine === 'appleContainer') {
			// WSLc runs containers in a WSL virtual machine and Apple's container each in its own virtual machine on this computer.
			return true;
		}
		try {
			const environment = await this._resolveShellEnvironment();
			if (environment.VSCODE_DOCKER_HOST) {
				return false;
			}
			// Docker resolves DOCKER_HOST before DOCKER_CONTEXT and the active context.
			let host = environment.DOCKER_HOST;
			if (!host) {
				const result = await this._runDocker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], token);
				if (result.code !== 0 || !result.stdout.trim()) {
					this._mainLogService.warn(`${LOG_PREFIX} Cannot determine whether Docker is local; treating it as remote`, result.stderr);
					return false;
				}
				host = result.stdout.trim();
			}
			return host.startsWith('unix://') || host.startsWith('npipe://');
		} catch (error) {
			if (isCancellationError(error)) {
				throw error;
			}
			this._mainLogService.warn(`${LOG_PREFIX} Cannot determine whether Docker is local; treating it as remote`, getErrorMessage(error));
			return false;
		}
	}

	/** As the Dev Containers extension does unless `dev.containers.optimisticallyLaunchDocker` is off, for a Docker on this computer. */
	protected override async _canLaunchDocker(token: CancellationToken): Promise<boolean> {
		await this._configurationService.reloadConfiguration();
		return this._configurationService.getValue<boolean>('dev.containers.optimisticallyLaunchDocker') !== false
			&& await this._isDockerDesktopInstalled()
			&& await this._sharesClientNetwork(token, 'docker');
	}

	/** Whether Docker Desktop is installed where the Dev Containers extension launches it from. */
	protected async _isDockerDesktopInstalled(): Promise<boolean> {
		const path = getDockerDesktopPath();
		if (!path) {
			return false;
		}
		try {
			const stats = await stat(path);
			return process.platform === 'darwin' ? stats.isDirectory() : stats.isFile();
		} catch {
			return false;
		}
	}

	protected override async _launchDockerDesktop(environment: typeof process.env): Promise<boolean> {
		const path = getDockerDesktopPath();
		if (!path) {
			return false;
		}
		// Docker Desktop is an Electron app, which would run as Node with the variable that may run this process as Node.
		const launchEnvironment = { ...environment };
		delete launchEnvironment.ELECTRON_RUN_AS_NODE;
		if (process.platform === 'darwin') {
			return (await this._runLocalCommand('open', ['-g', '-a', 'Docker'], launchEnvironment, CancellationToken.None)).code === 0;
		}
		return new Promise<boolean>(resolve => {
			const child = spawn(path, [], { env: launchEnvironment, detached: true, stdio: 'ignore' });
			child.once('spawn', () => {
				child.unref();
				resolve(true);
			});
			child.once('error', error => {
				this._mainLogService.warn(`${LOG_PREFIX} Cannot launch Docker Desktop`, getErrorMessage(error));
				resolve(false);
			});
		});
	}
}

/** Standalone hosts inherit the environment of their SSH, tunnel, or CLI launcher. */
export class RemoteDevContainerAgentHostService extends DevContainerAgentHostService {
	constructor(
		@ILogService private readonly _remoteLogService: ILogService,
		@IProductService productService: IProductService,
		@ITelemetryService telemetryService: ITelemetryService,
		@INativeEnvironmentService private readonly _remoteEnvironmentService: INativeEnvironmentService,
		@IRequestService private readonly _remoteRequestService: IRequestService,
		@IGitHubService gitHubService: IGitHubService,
	) {
		super(_remoteLogService, productService, telemetryService, _remoteEnvironmentService, _remoteRequestService, gitHubService);
	}

	protected override _resolveUserShellEnvironment(): Promise<typeof process.env> {
		return Promise.resolve(process.env);
	}

	protected override _isWsl(): boolean {
		return process.platform === 'linux' && !!process.env.WSL_DISTRO_NAME;
	}

	/**
	 * Refreshes Copilot's shared bundle before each CLI run. Agent Host roots include its `NODE_EXTRA_CA_CERTS` file;
	 * native roots are loaded once and client roots once per connection.
	 */
	protected override async _resolveCertificatesFile(): Promise<string | undefined> {
		try {
			return await writeUserDataCertificatesFile(await this._remoteRequestService.loadCertificates(), this._remoteEnvironmentService.userDataPath, this._remoteLogService);
		} catch (error) {
			this._remoteLogService.warn(`${LOG_PREFIX} Failed to configure CA certificates for the Dev Container CLI`, getErrorMessage(error));
			return undefined;
		}
	}
}

export function getDevContainerCliPath(): string {
	return join(getAppNodeModulesUri().fsPath, '@devcontainers', 'cli', 'devcontainer.js');
}

export function parseDevContainerUpResult(output: string): IDevContainerUpResult | undefined {
	const lines = output.trim().split('\n').reverse();
	for (const line of lines) {
		try {
			const value: unknown = JSON.parse(line);
			const { content, error } = devContainerUpResultValidator.validate(value);
			if (!error) {
				return {
					containerId: content.containerId,
					remoteWorkspaceFolder: content.remoteWorkspaceFolder,
					...(content.remoteUser ? { remoteUser: content.remoteUser } : {}),
				};
			}
		} catch {
			// Continue scanning earlier output lines.
		}
	}
	return undefined;
}

/** Whether `run-user-commands` output ends in a success result. */
function parseDevContainerUserCommandsResult(output: string): true | undefined {
	return output.trim().split('\n').reverse().some(line => {
		try {
			return !devContainerUserCommandsResultValidator.validate(JSON.parse(line)).error;
		} catch {
			return false;
		}
	}) || undefined;
}

/** A failed Dev Container CLI command's error result and Docker daemon error, or its stderr, for telemetry. */
export function getDevContainerCliErrorMessage(stdout: string, stderr: string, values?: IDevContainerStateErrorValues): string | undefined {
	const result = parseDevContainerErrorResult(stdout);
	// Docker daemon errors, e.g., for invalid mounts, only appear in the logs.
	const daemonError = stderr.split('\n').reverse().find(line => line.includes('Error response from daemon:'));
	const parts = result
		? [result.description, result.message, daemonError?.substring(daemonError.indexOf('Error response from daemon:'))]
		: [stderr];
	return sanitizeDevContainerStateErrorMessage(parts, values);
}

export function parseDevContainerMounts(output: string): readonly IDevContainerMount[] {
	let value: unknown;
	try {
		value = JSON.parse(output);
	} catch (error) {
		throw new Error(localize('devContainerAgentHost.invalidMountJson', "Unable to parse Docker mount information: {0}", getErrorMessage(error)));
	}
	const { content, error } = devContainerMountsValidator.validate(value);
	if (error) {
		throw new Error(localize('devContainerAgentHost.invalidMounts', "Docker returned invalid mount information: {0}", error.message));
	}
	return content;
}

/**
 * The id labels Dev Containers gives the container of a WSL folder that it opens from a WSL window: the folder's Windows
 * path and the configuration file's Linux path.
 */
function getWslDevContainerIdLabels(windowsFolder: string, configFile: string): string[] {
	return [`devcontainer.local_folder=${windowsFolder}`, `devcontainer.config_file=${configFile}`];
}

/** Reads the folder and configuration file id labels and the state of each container listed with {@link devContainerFolderContainerFormat}. */
function parseDevContainerFolderContainerLabels(output: string): (readonly [localFolder: string, configFile: string, state: string])[] {
	const containers: (readonly [string, string, string])[] = [];
	for (const line of output.split(/\r?\n/)) {
		let value: unknown;
		try {
			value = JSON.parse(line);
		} catch {
			continue;
		}
		if (Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'string')) {
			containers.push([value[0], value[1], value[2]]);
		}
	}
	return containers;
}

/** The Linux folder whose default configuration file a `devcontainer.config_file` label names. */
function getDefaultConfigFileFolder(configFile: string): string | undefined {
	if (!posix.isAbsolute(configFile)) {
		return undefined;
	}
	const folder = posix.basename(configFile) === '.devcontainer.json' ? posix.dirname(configFile) : posix.dirname(posix.dirname(configFile));
	return [posix.join(folder, '.devcontainer', 'devcontainer.json'), posix.join(folder, '.devcontainer.json')].includes(configFile) ? folder : undefined;
}

/** The Linux folders of listed containers that Dev Containers may have labeled with the folders' Windows paths. */
function getWslFolderContainerCandidates(output: string): string[] {
	const folders = parseDevContainerFolderContainerLabels(output)
		.filter(([localFolder]) => !posix.isAbsolute(localFolder))
		.map(([, configFile]) => getDefaultConfigFileFolder(configFile));
	return [...new Set(folders.filter(folder => folder !== undefined))];
}

/** Reads the folder containers listed with {@link devContainerFolderContainerFormat}, see {@link getDevContainerFolders}. */
export function parseDevContainerFolderContainers(output: string, platform: string, wslWindowsPaths?: ReadonlyMap<string, string>): { readonly workspaceFolder: string; readonly running: boolean }[] {
	return getDevContainerFolders(parseDevContainerFolderContainerLabels(output), platform, wslWindowsPaths);
}

const wslcFolderContainersValidator = vArray(vObj({
	Config: vObj({ Labels: vObj({ 'devcontainer.local_folder': vString(), 'devcontainer.config_file': vString() }) }),
	State: vObj({ Status: vString() }),
}));

/**
 * Reads WSLc's `inspect --format json` output of folder containers like {@link parseDevContainerFolderContainers},
 * undefined when it is not their JSON array.
 */
function parseWslcFolderContainers(output: string, platform: string): { readonly workspaceFolder: string; readonly running: boolean }[] | undefined {
	let value: unknown;
	try {
		value = JSON.parse(output);
	} catch {
		return undefined;
	}
	const { content, error } = wslcFolderContainersValidator.validate(value);
	return error ? undefined : getDevContainerFolders(content.map(({ Config: { Labels: labels }, State }) => [labels['devcontainer.local_folder'], labels['devcontainer.config_file'], State.Status] as const), platform);
}

/**
 * Keeps the folder containers whose id labels are the defaults for their folder and one of its default configuration
 * files, which a connection with the folder's path reuses. Others would get a container of their own. In WSL, given the
 * Windows paths of folders, this also keeps those with the id labels Dev Containers gives the containers of WSL folders,
 * which a connection with the same configuration file prefers, so only their states count when a configuration file has
 * both. A folder runs if any of its counted containers runs.
 */
function getDevContainerFolders(containers: readonly (readonly [localFolder: string, configFile: string, state: string])[], platform: string, wslWindowsPaths?: ReadonlyMap<string, string>): { readonly workspaceFolder: string; readonly running: boolean }[] {
	const path = platform === 'win32' ? win32 : posix;
	const configs = new Map<string, { readonly workspaceFolder: string; running: boolean; wsl: boolean }>();
	for (const [localFolder, configFile, state] of containers) {
		const labels = [`devcontainer.local_folder=${localFolder}`, `devcontainer.config_file=${configFile}`];
		const usesDefaults = !!localFolder && path.isAbsolute(localFolder)
			&& [path.join(localFolder, '.devcontainer', 'devcontainer.json'), path.join(localFolder, '.devcontainer.json')]
				.some(defaultConfigFile => equals(getDefaultDevContainerIdLabels(platform, localFolder, defaultConfigFile), labels));
		const wslFolder = !usesDefaults && wslWindowsPaths ? getDefaultConfigFileFolder(configFile) : undefined;
		const wsl = wslFolder !== undefined && wslWindowsPaths?.get(wslFolder) === localFolder;
		const workspaceFolder = usesDefaults ? localFolder : wsl ? wslFolder : undefined;
		if (workspaceFolder === undefined) {
			continue;
		}
		const running = state.trim().toLowerCase() === 'running';
		// The folder and which of its default configuration files the container is for.
		const key = JSON.stringify([workspaceFolder, /[\\/]\.devcontainer\.json$/.test(configFile)]);
		const config = configs.get(key);
		if (!config || (wsl && !config.wsl)) {
			configs.set(key, { workspaceFolder, running, wsl });
		} else if (wsl === config.wsl) {
			config.running ||= running;
		}
	}
	const folders = new Map<string, boolean>();
	for (const { workspaceFolder, running } of configs.values()) {
		folders.set(workspaceFolder, folders.get(workspaceFolder) || running);
	}
	return [...folders].map(([workspaceFolder, running]) => ({ workspaceFolder, running }));
}

function findContainingBindMount(mounts: readonly IDevContainerMount[], path: string): IDevContainerMount | undefined {
	let result: IDevContainerMount | undefined;
	for (const mount of mounts) {
		const relativePath = posix.relative(mount.Destination, path);
		const containsPath = relativePath === '' || (!relativePath.startsWith(`..${posix.sep}`) && relativePath !== '..' && !posix.isAbsolute(relativePath));
		if (mount.Type === 'bind' && containsPath && (!result || mount.Destination.length > result.Destination.length)) {
			result = mount;
		}
	}
	return result;
}
