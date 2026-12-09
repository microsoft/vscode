/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { realpath } from 'fs/promises';
import { raceTimeout } from '../../base/common/async.js';
import { Event } from '../../base/common/event.js';
import { isWindows } from '../../base/common/platform.js';
import { isObject, isStringArray } from '../../base/common/types.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../base/common/lifecycle.js';
import { ProxyChannel } from '../../base/parts/ipc/common/ipc.js';
import { GITHUB_COPILOT_PROTECTED_RESOURCE, GITHUB_REPO_PROTECTED_RESOURCE, IAgentHostConnection, IAgentHostStarter } from '../../platform/agentHost/common/agent.js';
import { reportAgentHostProcessError } from '../../platform/agentHost/common/agentHostProcessTelemetry.js';
import { AgentHostRestartRequestedExitCode, type IAgentHostProcessExitEvent } from '../../platform/agentHost/common/agentHostProcessExit.js';
import { AgentHostLaunchKind } from '../../platform/agentHost/common/agentHostTelemetry.js';
import { AgentHostIpcChannels, IAgentService, IAgentHostManagementService, IMissionControlOptions } from '../../platform/agentHost/common/agentService.js';
import { reviveConnectionDiagnosticError } from '../../platform/agentHost/common/connectionDiagnostics.js';
import { MissionControlPolicyDisabledErrorCode } from '../../platform/agentHost/common/missionControlEnvironment.js';
import { createDecorator } from '../../platform/instantiation/common/instantiation.js';
import { ILogService, ILoggerService } from '../../platform/log/common/log.js';
import { RemoteLoggerChannelClient } from '../../platform/log/common/logIpc.js';
import { ITelemetryService } from '../../platform/telemetry/common/telemetry.js';
import { IServerLifetimeService } from './serverLifetimeService.js';

export const IServerAgentHostManager = createDecorator<IServerAgentHostManager>('serverAgentHostManager');

/**
 * Server-specific agent host manager. Starts the agent host process,
 * handles crash recovery, and tracks active agent sessions plus incoming
 * WebSocket clients to the spawned standalone agent host via
 * {@link IServerLifetimeService}.
 *
 * Renderer-to-agent-host proxy connections handled by `AgentHostChannel`
 * deliberately do not participate here.
 */
export interface IServerAgentHostManager {
	readonly _serviceBrand: undefined;

	/** Starts the agent host if necessary and resolves after its IPC connection is established. */
	ensureStarted(): Promise<void>;
	shutdown(): Promise<void>;
}

export interface IServerAgentHostManagerOptions {
	readonly startMode?: 'eager' | 'lazy';
	readonly githubEnvironment?: IServerGithubEnvironmentOptions;
	readonly onGithubEnvironmentReady?: (environmentId: string) => void;
	/** Enterprise policy prohibits the GitHub environment; restarting the agent host cannot help. */
	readonly onGithubEnvironmentPolicyDisabled?: (reason: string) => void;
	readonly onRestartLimitReached?: () => void;
}

interface IServerGithubEnvironmentOptions extends IMissionControlOptions {
	/** Automatically discovered grants that may be omitted when unavailable. */
	readonly optionalRoots?: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return isObject(value);
}

/** Consumes the CLI's trusted bootstrap credential before spawning child processes. */
export function readGithubEnvironmentOptions(env: NodeJS.ProcessEnv): IServerGithubEnvironmentOptions | undefined {
	const value = env.VSCODE_CLI_GITHUB_ENVIRONMENT_OPTIONS;
	delete env.VSCODE_CLI_GITHUB_ENVIRONMENT_OPTIONS;
	if (value === undefined) {
		return undefined;
	}
	let options: unknown;
	try {
		options = JSON.parse(value);
	} catch (error) {
		if (error instanceof SyntaxError) {
			throw new Error('Invalid GitHub environment bootstrap options');
		}
		throw error;
	}
	if (!isRecord(options)) {
		throw new Error('Invalid GitHub environment bootstrap options');
	}
	const name = options.name;
	const projects = options.projects;
	const defaultDirectory = options.defaultDirectory;
	const roots = options.roots;
	const optionalRoots = options.optionalRoots;
	if (options.baseUrl !== 'https://api.github.com' || options.live !== true
		|| typeof options.accountId !== 'string' || !/^\d+$/.test(options.accountId)
		|| typeof options.credential !== 'string' || !options.credential.trim()
		|| !isStringArray(roots) || roots.length === 0 || roots.some(root => !root)
		|| (optionalRoots !== undefined && (!isStringArray(optionalRoots) || optionalRoots.some(root => !root)))
		|| (projects !== undefined && (!isStringArray(projects) || projects.some(project => !project)))
		|| (defaultDirectory !== undefined && (typeof defaultDirectory !== 'string' || !defaultDirectory))
		|| (name !== undefined && (typeof name !== 'string' || !name.trim()))) {
		throw new Error('Invalid GitHub environment bootstrap options');
	}
	if (optionalRoots?.some(root => !roots.includes(root) || projects?.includes(root) || root === defaultDirectory)) {
		throw new Error('Invalid optional GitHub environment roots');
	}
	// Node realpath rejects the extended-prefix drive roots produced by Rust canonicalize.
	const normalizeDriveRoot = (path: string) => isWindows && /^\\\\\?\\[a-zA-Z]:\\$/.test(path) ? path.slice(4) : path;
	return {
		baseUrl: options.baseUrl,
		accountId: options.accountId,
		credential: options.credential,
		roots: roots.map(normalizeDriveRoot),
		...(optionalRoots !== undefined ? { optionalRoots: optionalRoots.map(normalizeDriveRoot) } : {}),
		...(projects !== undefined ? { projects: projects.map(normalizeDriveRoot) } : {}),
		...(defaultDirectory !== undefined ? { defaultDirectory: normalizeDriveRoot(defaultDirectory) } : {}),
		name,
		live: true,
	};
}

/**
 * Proxy interface for the connection tracker IPC channel exposed by the agent
 * host process. This is NOT part of the agent host protocol -- it is a
 * server-only process-management concern.
 */
interface IConnectionTrackerService {
	readonly onDidChangeConnectionCount: Event<number>;
	readonly onDidChangeGitHubEnvironmentRegistered: Event<boolean>;
	readonly onDidChangeScheduledWork: Event<boolean>;
	readonly onDidWithdrawGitHubEnvironmentForPolicy: Event<string>;
	waitForConfiguredWebSocketServer(): Promise<void>;
	setAutomationOnly(automationOnly: boolean): Promise<boolean>;
}

enum Constants {
	MaxRestarts = 5,
	ShutdownTimeoutMs = 6000,
}

export class ServerAgentHostManager extends Disposable implements IServerAgentHostManager {
	declare readonly _serviceBrand: undefined;

	private _restartCount = 0;
	private _startPromise: Promise<void> | undefined;
	private _shuttingDown = false;
	private _connection: IAgentHostConnection | undefined;
	private readonly _connectionStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly _startMode: 'eager' | 'lazy';

	/** Lifetime token held while sessions are active, standalone WebSocket clients are connected, a client registered a GitHub environment, or scheduled Automation work remains. */
	private readonly _lifetimeToken = this._register(new MutableDisposable());

	private _hasActiveSessions = false;
	private _connectionCount = 0;
	private _githubEnvironmentRegistered = false;
	private _hasScheduledWork = false;

	/** Whether the lazy host was last asked to advertise that scheduled Automations are its only work. */
	private _automationOnlyRequested = false;
	/** Whether the lazy host's registry entry carries that marker, so another server may replace it. */
	private _automationOnlyMarked = false;
	constructor(
		private readonly _starter: IAgentHostStarter,
		private readonly _options: IServerAgentHostManagerOptions = {},
		@ILogService private readonly _logService: ILogService,
		@ILoggerService private readonly _loggerService: ILoggerService,
		@IServerLifetimeService private readonly _serverLifetimeService: IServerLifetimeService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
	) {
		super();
		this._startMode = _options.startMode ?? 'eager';
		this._register(this._starter);
		this._register(this._serverLifetimeService.onWillShutdown(event => {
			this._shuttingDown = true;
			event.join(this.shutdown());
		}));
		this._register(this._serverLifetimeService.onDidAbortShutdown(() => {
			if (this._startMode === 'eager') {
				void this.ensureStarted().catch(error => this._logService.error('ServerAgentHostManager: failed to restart after aborted server shutdown', error));
			} else if (!this._startPromise && this._hasScheduledWork) {
				// A lazy host starts only for a client, so scheduled work reported by the host that just stopped waits for the next one.
				this._logService.info('ServerAgentHostManager: scheduled Automation work no longer keeps the server alive because its agent host stopped');
				this._hasScheduledWork = false;
				this._updateLifetimeToken();
			}
		}));
		if (this._startMode === 'eager') {
			void this.ensureStarted().catch(() => undefined);
		}
	}

	ensureStarted(): Promise<void> {
		if (this._shuttingDown || this._store.isDisposed) {
			return Promise.reject(new Error('Server Agent Host manager is shutting down.'));
		}
		if (!this._startPromise) {
			const startPromise = this._start();
			this._startPromise = startPromise;
			void startPromise.catch(() => {
				if (this._startPromise === startPromise) {
					this._startPromise = undefined;
				}
			});
		}

		return this._startPromise;
	}

	/**
	 * Retries startup in-place until it succeeds or the crash-retry budget is
	 * exhausted, so the caller's `ensureStarted()` stays pending across
	 * automatic retries instead of rejecting while a retry is still in flight.
	 * A rejection here therefore means "no agent host, and we stopped trying".
	 */
	private async _start(): Promise<void> {
		while (true) {
			try {
				await this._startOnce();
				return;
			} catch (error) {
				if (this._store.isDisposed) {
					return;
				}
				if (this._options.githubEnvironment && error instanceof Error && (error as { code?: unknown }).code === MissionControlPolicyDisabledErrorCode) {
					this._logService.error(`ServerAgentHostManager: ${error.message}`);
					this._options.onGithubEnvironmentPolicyDisabled?.(error.message);
					throw error;
				}

				const willRestart = this._restartCount < Constants.MaxRestarts;
				reportAgentHostProcessError(this._telemetryService, {
					hostLaunchKind: AgentHostLaunchKind.VSCodeCLI,
					kind: 'startFailed',
					restartCount: this._restartCount,
					willRestart,
				}, error);
				if (!willRestart) {
					this._logService.error(`ServerAgentHostManager: agent host failed to start, giving up after ${Constants.MaxRestarts} restarts`, error);
					// A future explicit request gets a fresh crash-retry budget.
					this._restartCount = 0;
					this._options.onRestartLimitReached?.();
					throw error;
				}

				this._logService.error('ServerAgentHostManager: agent host failed to start', error);
				this._restartCount++;
			}
		}
	}

	private async _startOnce(): Promise<void> {
		const connection = await this._starter.start();

		if (this._store.isDisposed || this._shuttingDown) {
			connection.store.dispose();
			return;
		}

		this._trackActiveSessions(connection);
		try {
			await this._trackClientConnections(connection);
			if (this._options.githubEnvironment) {
				const options = await this._getGithubEnvironmentOptions(this._options.githubEnvironment);
				const management = ProxyChannel.toService<IAgentHostManagementService>(connection.client.getChannel(AgentHostIpcChannels.Management));
				await management.setHostExecutionCredentials([GITHUB_COPILOT_PROTECTED_RESOURCE, GITHUB_REPO_PROTECTED_RESOURCE].map(resource => ({
					resource: resource.resource,
					scopes: resource.scopes_supported,
					token: options.credential,
				})));
				const result = await management.configureMissionControl(options);
				if (result) {
					throw reviveConnectionDiagnosticError(result.error);
				}
				const environmentId = await management.getMissionControlEnvironmentId();
				if (!environmentId) {
					throw new Error('GitHub environment registration did not return an environment ID');
				}
				this._options.onGithubEnvironmentReady?.(environmentId);
			}
		} catch (error) {
			connection.store.dispose();
			throw error;
		}
		if (this._store.isDisposed || connection.store.isDisposed) {
			connection.store.dispose();
			return;
		}

		this._logService.info('ServerAgentHostManager: agent host started');

		// Connect logger channel so agent host logs appear in the output channel
		connection.store.add(new RemoteLoggerChannelClient(this._loggerService, connection.client.getChannel(AgentHostIpcChannels.Logger)));

		// Subscribed only after startup succeeds, so a failed start leaves no hold; the channel buffers earlier reports.
		const connectionTracker = ProxyChannel.toService<IConnectionTrackerService>(connection.client.getChannel(AgentHostIpcChannels.ConnectionTracker));
		connection.store.add(connectionTracker.onDidChangeScheduledWork(hasScheduledWork => {
			if (this._hasScheduledWork !== hasScheduledWork) {
				this._logService.info(`ServerAgentHostManager: scheduled Automation work ${hasScheduledWork ? 'keeps the server alive' : 'no longer keeps the server alive'}`);
			}
			this._hasScheduledWork = hasScheduledWork;
			this._updateLifetimeToken();
		}));

		// Only watch for crashes once startup has fully succeeded. An exit during
		// startup already surfaces as a rejection of the readiness request above,
		// so the retry loop owns that case exclusively and the two paths can never
		// both restart the same failure.
		connection.store.add(connection.onDidProcessExit(e => this._handleUnexpectedExit(connection, e)));

		this._connection = connection;
		this._connectionStore.value = connection.store;
		this._updateAutomationOnlyMarker();
	}

	private async _getGithubEnvironmentOptions(options: IServerGithubEnvironmentOptions): Promise<IMissionControlOptions> {
		const { optionalRoots, ...configuration } = options;
		const roots: string[] = [];
		for (const root of configuration.roots) {
			if (optionalRoots?.includes(root)) {
				try {
					await realpath(root);
				} catch (error) {
					this._logService.warn('ServerAgentHostManager: skipping unavailable automatic GitHub environment root', root, error);
					continue;
				}
			}
			roots.push(root);
		}
		return { ...configuration, roots, useLocalCredentials: true };
	}

	private _handleUnexpectedExit(connection: IAgentHostConnection, e: IAgentHostProcessExitEvent): void {
		if (this._store.isDisposed || this._connection !== connection) {
			return;
		}

		const replaced = this._startMode === 'lazy' && this._automationOnlyMarked;
		this._hasActiveSessions = false;
		this._connectionCount = 0;
		this._githubEnvironmentRegistered = false;
		this._hasScheduledWork = false;
		this._automationOnlyRequested = false;
		this._automationOnlyMarked = false;
		this._lifetimeToken.clear();

		if (e.code === AgentHostRestartRequestedExitCode) {
			this._logService.info('ServerAgentHostManager: agent host exited to restart at a client\'s request; starting it again');
			this._connection = undefined;
			this._connectionStore.clear();
			this._startPromise = undefined;
			void this.ensureStarted().catch(() => undefined);
			return;
		}

		if (replaced) {
			// Another server ended this host to take over its scheduled Automations; restarting it would run them twice.
			this._logService.info(`ServerAgentHostManager: agent host exited with code ${e.code} while it stayed alive only for scheduled Automations; another server took over that work, so it is not restarted`);
			this._connection = undefined;
			this._connectionStore.clear();
			this._startPromise = undefined;
			return;
		}

		const willRestart = this._restartCount < Constants.MaxRestarts;
		reportAgentHostProcessError(this._telemetryService, {
			hostLaunchKind: AgentHostLaunchKind.VSCodeCLI,
			kind: 'unexpectedExit',
			code: e.code,
			restartCount: this._restartCount,
			willRestart,
			exitDiagnostics: e.diagnostics,
		});
		this._connection = undefined;
		this._connectionStore.clear();
		this._startPromise = undefined;
		if (willRestart) {
			this._logService.error(`ServerAgentHostManager: agent host terminated unexpectedly with code ${e.code}`);
			this._restartCount++;
			void this.ensureStarted().catch(() => undefined);
		} else {
			this._logService.error(`ServerAgentHostManager: agent host terminated with code ${e.code}, giving up after ${Constants.MaxRestarts} restarts`);
			// A future explicit request gets a fresh crash-retry budget.
			this._restartCount = 0;
			this._options.onRestartLimitReached?.();
		}
	}

	async shutdown(): Promise<void> {
		this._shuttingDown = true;
		try {
			const shutdownTimeout = this._options.githubEnvironment ? 20_000 : Constants.ShutdownTimeoutMs;
			await raceTimeout(this._shutdownGracefully(), shutdownTimeout, () => {
				this._logService.warn(`ServerAgentHostManager: agent host did not shut down within ${shutdownTimeout}ms; terminating it`);
			});
		} catch (error) {
			this._logService.error('ServerAgentHostManager: failed to shut down agent host gracefully', error);
		} finally {
			const connection = this._connection;
			this._startPromise = undefined;
			this._shuttingDown = false;
			this._automationOnlyRequested = false;
			this._automationOnlyMarked = false;
			if (connection) {
				if (this._connection === connection) {
					this._connection = undefined;
					this._connectionStore.clear();
				} else {
					connection.store.dispose();
				}
			}
		}
	}

	private async _shutdownGracefully(): Promise<void> {
		try {
			await this._startPromise;
		} catch {
			return;
		}
		await this._connection?.shutdown();
	}

	private _trackActiveSessions(connection: IAgentHostConnection): void {
		const agentService = ProxyChannel.toService<IAgentService>(connection.client.getChannel(AgentHostIpcChannels.AgentHost));
		connection.store.add(agentService.onDidAction(envelope => {
			if (envelope.action.type === 'root/activeSessionsChanged') {
				this._hasActiveSessions = envelope.action.activeSessions > 0;
				this._updateLifetimeToken();
			}
		}));
	}

	private async _trackClientConnections(connection: IAgentHostConnection): Promise<void> {
		const connectionTracker = ProxyChannel.toService<IConnectionTrackerService>(connection.client.getChannel(AgentHostIpcChannels.ConnectionTracker));
		connection.store.add(connectionTracker.onDidChangeConnectionCount(count => {
			this._connectionCount = count;
			this._updateLifetimeToken();
		}));
		connection.store.add(connectionTracker.onDidChangeGitHubEnvironmentRegistered(registered => {
			this._githubEnvironmentRegistered = registered;
			this._updateLifetimeToken();
		}));
		if (this._options.githubEnvironment) {
			connection.store.add(connectionTracker.onDidWithdrawGitHubEnvironmentForPolicy(reason => {
				this._logService.error(`ServerAgentHostManager: ${reason}`);
				this._options.onGithubEnvironmentPolicyDisabled?.(reason);
			}));
		}
		await connectionTracker.waitForConfiguredWebSocketServer();
	}

	private _updateLifetimeToken(): void {
		if (this._hasActiveSessions || this._connectionCount > 0 || this._githubEnvironmentRegistered || this._hasScheduledWork) {
			this._lifetimeToken.value ??= this._serverLifetimeService.active('AgentHost');
		} else {
			this._lifetimeToken.clear();
		}
		this._updateAutomationOnlyMarker();
	}

	/**
	 * A lazy host that stays alive only for scheduled Automations advertises
	 * that in its registry entry, so a newly starting server replaces it rather
	 * than sharing it. Any other activity clears the marker.
	 */
	private _updateAutomationOnlyMarker(): void {
		const connection = this._connection;
		if (this._startMode !== 'lazy' || !connection || this._shuttingDown) {
			return;
		}
		const automationOnly = this._hasScheduledWork && !this._hasActiveSessions && this._connectionCount === 0 && !this._githubEnvironmentRegistered;
		if (automationOnly === this._automationOnlyRequested) {
			return;
		}
		this._automationOnlyRequested = automationOnly;
		const connectionTracker = ProxyChannel.toService<IConnectionTrackerService>(connection.client.getChannel(AgentHostIpcChannels.ConnectionTracker));
		connectionTracker.setAutomationOnly(automationOnly).then(marked => {
			if (this._connection === connection) {
				this._automationOnlyMarked = marked === true;
			}
		}, error => this._logService.warn('ServerAgentHostManager: failed to update the agent host automation-only marker', error));
	}
}
