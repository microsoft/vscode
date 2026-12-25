/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { X509Certificate } from 'crypto';
import { rootCertificates } from 'tls';
import { EventEmitter as NodeEventEmitter, once } from 'events';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'child_process';
import { existsSync } from 'fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { basename, delimiter, dirname, join, resolve } from '../../../../base/common/path.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Schemas } from '../../../../base/common/network.js';
import { isLinux, isWindows } from '../../../../base/common/platform.js';
import { getCaseInsensitive } from '../../../../base/common/objects.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { mock } from '../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { IProductService } from '../../../product/common/productService.js';
import { NullLogService } from '../../../log/common/log.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { IConfigurationService } from '../../../configuration/common/configuration.js';
import { ConfigurationService } from '../../../configuration/common/configurationService.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { createInMemoryFileService } from '../../../files/test/common/inMemoryFileService.js';
import { NullPolicyService } from '../../../policy/common/policy.js';
import { DevContainerEngine, IDevContainerAgentHostUserStateReport, VSCODE_REMOTE_CONTAINERS_SESSION_ENV } from '../../common/devContainerAgentHost.js';
import { devContainerEnvironmentImage, IDevContainerEnvironmentSource } from '../../common/devContainerEnvironments.js';
import { IPreparedDevContainerEnvironment } from '../../node/devContainerEnvironments.js';
import { IAgentHostEndpointMetadata } from '../../common/agentHostEndpointRegistry.js';
import { IRequestService } from '../../../request/common/request.js';
import { writeUserDataCertificatesFile } from '../../../request/node/certificates.js';
import { IGitHubService } from '../../../github/common/githubService.js';
import { URI } from '../../../../base/common/uri.js';
import { DevContainerAgentHostMainService, getDevContainerCliPath, getDevContainerExecArgs, IDevContainerDockerCli, IDevContainerRelay, IDevContainerShellExec, parseDevContainerFolderContainers, parseDevContainerMounts, parseDevContainerUpResult, RemoteDevContainerAgentHostService, waitForDevContainerRelayConnection } from '../../node/devContainerAgentHostService.js';
import { getDefaultDevContainerIdLabels, getDevContainerSecurityOptions, getDevContainerStateVolumeLabels, getDevContainerStateVolumeName, IDevContainerSecurityOptions } from '../../node/devContainerState.js';
import { ISshExec, shellEscape } from '../../node/sshRemoteAgentHostHelpers.js';
import { AgentHostClientForwardingEnvVar } from '../../common/agentService.js';
import { devContainerServerCacheMount } from '../../node/devContainerServerCache.js';
import { DevContainerSample } from '../../common/devContainerSamples.js';
import { IPreparedDevContainerSample } from '../../node/devContainerSamples.js';
import { IDevContainerSandboxConfiguration } from '../../node/devContainerSandbox.js';

class TestRelay implements IDevContainerRelay {
	readonly sent: string[] = [];
	disposed = false;

	send(message: string): void {
		this.sent.push(message);
	}

	dispose(): void {
		this.disposed = true;
	}
}

class TestLogService extends NullLogService {
	readonly infoMessages: string[] = [];
	readonly warnings: { readonly message: string; readonly args: readonly unknown[] }[] = [];

	override info(message: string): void {
		this.infoMessages.push(message);
	}

	override warn(message: string, ...args: unknown[]): void {
		this.warnings.push({ message, args });
	}
}

class TestDevContainerAgentHostMainService extends DevContainerAgentHostMainService {
	readonly relay = new TestRelay();
	readonly relayStarted = new DeferredPromise<void>();
	relayResult: Promise<IDevContainerRelay> | undefined;
	readonly execCommands: string[] = [];
	readonly dockerCommands: string[][] = [];
	/** The engine of each of {@link dockerCommands}. */
	readonly dockerEngines: DevContainerEngine[] = [];
	/**
	 * The engines' resolved executables: Docker by default, independent of the test machine, whose WSLc is never used.
	 * Tests of resolving the Docker executable set this to `undefined` to resolve it as on a host.
	 */
	engineExecutables: Partial<Record<DevContainerEngine, string>> | undefined = { docker: 'docker' };
	/** Whether Apple's container CLI resolves as on a host without {@link engineExecutables}, rather than never. */
	lookUpAppleContainer = false;
	dockerEndpoint = 'unix:///var/run/docker.sock';
	dockerContextExitCode = 0;
	dockerContextError: Error | undefined;
	/** Results of `docker version`, which checks that Docker runs; it runs once the results are used up. */
	readonly dockerVersionResults: { stdout: string; stderr: string; code: number }[] = [];
	dockerVersionChecks = 0;
	/** Whether Docker Desktop is installed, see {@link dockerDesktopLaunches}. */
	dockerDesktopInstalled = true;
	/** Launches of Docker Desktop, which leave Docker as {@link dockerVersionResults} have it. */
	dockerDesktopLaunches = 0;
	readonly devContainerArgs: string[][] = [];
	readonly devContainerEnvironments: (NodeJS.ProcessEnv | undefined)[] = [];
	execEnvironment: NodeJS.ProcessEnv | undefined;
	readonly shellSelectors: (string | readonly string[])[] = [];
	readonly separateExecs: { readonly selector: string | readonly string[]; readonly command: string }[] = [];
	shellDisposed = false;
	unameM = 'x86_64';
	shellDisposedBeforeRelay: boolean | undefined;
	relaySelector: string | readonly string[] | undefined;
	relayEnvironment: NodeJS.ProcessEnv | undefined;
	sandboxEnvironment: NodeJS.ProcessEnv | undefined;
	sandboxConfigurationOutput: string | undefined;
	useRealSandboxConfiguration = false;
	preparedSandboxConfiguration: IDevContainerSandboxConfiguration | undefined;
	environmentGate: Promise<void> | undefined;
	readonly environmentEntered = new DeferredPromise<void>();
	configurationReadError: Error | undefined;
	configurationReadExitCode = 0;
	readonly localCommands: { readonly command: string; readonly args: readonly string[] }[] = [];
	relayCommand: string | undefined;
	failDevContainerUp = false;
	sandboxSupported = false;
	sandboxConfigurationPrepared = false;
	endpoints: readonly IAgentHostEndpointMetadata[] = [{
		schemaVersion: 2,
		type: 'standalone',
		pid: 42,
		instanceId: 'instance',
		protocolVersion: '1',
		connectionToken: 'token',
		endpoint: { type: 'tcp', host: '127.0.0.1', port: 1234 },
	}];
	containerSessionIds: string[] = [NullTelemetryService.sessionId];
	endpointPollsBeforeAvailable = 0;
	endpointPolls = 0;
	loadedCertificates = 0;
	writtenCertificates: readonly string[] | undefined;
	private _spawnedAgentHost = false;
	inheritedEnvironment: typeof process.env = process.env;
	platform: NodeJS.Platform = process.platform;
	remoteWorkspaceFolder = '/workspaces/project';
	gitRootFolder: string | undefined;
	gitRootReportedAsDubiousOwnership = false;
	safeDirectories: readonly string[] = [];
	containerMounts: readonly { readonly Type: string; readonly Source: string; readonly Destination: string; readonly Name?: string }[] = [
		{ Type: 'volume', Source: '/volumes/vscode', Destination: '/vscode', Name: 'vscode' },
	];
	containerMountsError: Error | undefined;
	/** The container's `HostConfig` from `docker inspect`. */
	containerHostConfig: unknown;
	/** States of existing containers, see `docker ps --format {{.State}}`. */
	existingContainerStates: readonly string[] = [];
	/** Containers with Compose project and service labels, but without the id labels. */
	composeContainers: readonly { readonly project: string; readonly service: string; readonly state: string }[] = [];
	/** Output of `docker compose config`. */
	composeConfigOutput = '';
	/** Exit code of `docker compose config`. */
	composeConfigExitCode = 0;
	/** Working folders of `docker compose` commands. */
	readonly composeConfigCwds: (string | undefined)[] = [];
	/** If set, states of existing containers by their `devcontainer.local_folder` label instead. */
	containerStatesByFolder: ReadonlyMap<string, readonly string[]> | undefined;
	/** Exit code of listing the states of existing containers. */
	containerStatesExitCode = 0;
	/** Exit code of `wslpath -w`. */
	wslpathExitCode = 0;
	/** Whether the service runs in WSL, where `wslpath -w` maps `/folder` to `\\wsl.localhost\Ubuntu\folder` and `/mnt/c/folder` to `C:\folder`. */
	wsl = false;
	/** Folder containers listed with `docker ps --all`, as their folder, configuration file and state. */
	folderContainers: readonly (readonly [string, string, string])[] = [];
	/** Whether `up` must not create a container. */
	expectExistingContainer = false;
	/** Docker volumes and their labels. */
	readonly volumes = new Map<string, Record<string, string>>();
	volumeCreateExitCode = 0;
	linkStateResult: { stdout: string; stderr?: string; code: number } = { stdout: '', code: 0 };
	userCommandsExitCode = 0;
	upExitCode = 0;
	upErrorDescription: string | undefined = 'An error occurred setting up the container.';
	upErrorMessage: string | undefined = 'Command failed: docker run -e API_KEY=secret image';
	userStateUpArgs: readonly string[] | undefined;
	linkedBeforeLifecycle: boolean | undefined;
	cacheSetupError: Error | undefined;
	cliCacheSetupError: Error | undefined;
	/** The `--version` output of a fallback CLI, used because installing the client's own CLI fails. */
	fallbackCliVersion: string | undefined;
	/** Whether downloading the CLI in the container fails, as without `curl` and `wget`. */
	containerCliDownloadFails = false;
	/** The CLI archive downloaded outside the container, which fails if unset. */
	hostCliArchive: VSBuffer | undefined;
	readonly hostCliDownloads: string[] = [];
	/** The input of each of {@link devContainerArgs}. */
	readonly devContainerInputs: (string | undefined)[] = [];
	/** The exit code and error output of a failing Agent Host start command. */
	startFailure: ((command: string) => { readonly code: number; readonly stderr: string } | undefined) | undefined;
	cacheMountConfigured = false;
	/** Whether `up` mounts the shared server cache volume, which an engine that can't share volumes between containers doesn't. */
	sharesServerCache = true;
	hostDirectoryOwnedByCurrentUser = true;
	readonly checkedHostDirectories: string[] = [];

	constructor(
		private readonly _libc = '',
		private readonly _forceCliInstall = false,
		private readonly _shellEnvironmentError?: Error,
		private readonly _testShellEnvironment: typeof process.env = process.env,
		systemCertificates = true,
		_certificates: readonly string[] = [],
		private readonly _existingCertificateFiles: ReadonlySet<string> = new Set(),
		testTmpDir = '/tmp',
		logService: NullLogService = new NullLogService(),
		commit?: string,
		configurationService: IConfigurationService = new TestConfigurationService({ 'http.systemCertificates': systemCertificates }),
	) {
		super(
			logService,
			new class extends mock<IProductService>() {
				override readonly quality = 'insider';
				override readonly serverDataFolderName = '.vscode-server-oss';
				override readonly commit = commit;
			}(),
			NullTelemetryService,
			configurationService,
			new class extends mock<INativeEnvironmentService>() {
				override readonly args = Object.create(null);
				override readonly tmpDir = URI.file(testTmpDir);
				override readonly userDataPath = '/user-data';
			}(),
			new class extends mock<IRequestService>() {
				override async loadCertificates(): Promise<string[]> {
					return [..._certificates];
				}
			}(),
			new class extends mock<IGitHubService>() { }(),
		);
	}

	protected override _resolveUserShellEnvironment(): Promise<typeof process.env> {
		if (this._shellEnvironmentError) {
			return Promise.reject(this._shellEnvironmentError);
		}
		return Promise.resolve(this._testShellEnvironment);
	}

	protected override _doResolveShellEnvironment(): Promise<typeof process.env> {
		return super._doResolveShellEnvironment(this.inheritedEnvironment, this.platform);
	}

	resolveShellEnvironment(): Promise<typeof process.env> {
		return this._resolveShellEnvironment();
	}

	protected override _resolveEngineExecutable(engine: DevContainerEngine): Promise<string | undefined> {
		if (this.engineExecutables) {
			return Promise.resolve(this.engineExecutables[engine]);
		}
		return engine === 'docker' || engine === 'appleContainer' && this.lookUpAppleContainer ? super._resolveEngineExecutable(engine) : Promise.resolve(undefined);
	}

	protected override async _isDockerDesktopInstalled(): Promise<boolean> {
		return this.dockerDesktopInstalled;
	}

	protected override async _launchDockerDesktop(): Promise<boolean> {
		this.dockerDesktopLaunches++;
		return true;
	}

	protected override _runDocker(args: readonly string[], _token?: CancellationToken, engine: DevContainerEngine = 'docker', cwd?: string): Promise<{ stdout: string; stderr: string; code: number }> {
		if (args[0] === 'exec' && args[1] === '--user') {
			return this._runLocalCommand(engine, args);
		}
		if (args[0] === 'version') {
			this.dockerVersionChecks++;
			return Promise.resolve(this.dockerVersionResults.shift() ?? { stdout: 'Server: Docker Engine\n', stderr: '', code: 0 });
		}
		this.dockerCommands.push([...args]);
		this.dockerEngines.push(engine);
		if (args[0] === 'compose') {
			this.composeConfigCwds.push(cwd);
		}
		if (args[0] === 'context') {
			if (this.dockerContextError) {
				return Promise.reject(this.dockerContextError);
			}
			return Promise.resolve({ stdout: this.dockerEndpoint, stderr: '', code: this.dockerContextExitCode });
		}
		if (args[0] === 'exec') {
			return Promise.resolve({ stdout: `${this.containerSessionIds.join('\n')}\n`, stderr: '', code: 0 });
		}
		if (args[0] === 'ps' && args[1] === '--all') {
			return Promise.resolve({ stdout: this.folderContainers.map(container => `${JSON.stringify(container)}\n`).join(''), stderr: '', code: 0 });
		}
		if (args[0] === 'ps') {
			if (this.containerStatesExitCode) {
				return Promise.resolve({ stdout: '', stderr: 'Cannot connect to the Docker daemon', code: this.containerStatesExitCode });
			}
			const composeFilters = args.filter(arg => arg.startsWith('label=com.docker.compose.'));
			if (composeFilters.length) {
				const containers = this.composeContainers.filter(({ project, service }) => composeFilters.every(filter => filter === `label=com.docker.compose.project=${project}` || filter === `label=com.docker.compose.service=${service}`));
				return Promise.resolve({ stdout: containers.map(({ state }) => `${state}\n`).join(''), stderr: '', code: 0 });
			}
			const localFolder = args.find(arg => arg.startsWith('label=devcontainer.local_folder='))?.substring('label=devcontainer.local_folder='.length);
			const states = this.containerStatesByFolder ? this.containerStatesByFolder.get(localFolder ?? '') ?? [] : this.existingContainerStates;
			return Promise.resolve({ stdout: states.map(state => `${state}\n`).join(''), stderr: '', code: 0 });
		}
		if (args[0] === 'volume' && args[1] === 'ls') {
			return Promise.resolve({ stdout: [...this.volumes.keys()].map(name => `${name}\n`).join(''), stderr: '', code: 0 });
		}
		if (args[0] === 'compose') {
			return Promise.resolve({ stdout: this.composeConfigExitCode ? '' : this.composeConfigOutput, stderr: this.composeConfigExitCode ? 'env file app.env not found' : '', code: this.composeConfigExitCode });
		}
		if (args[0] === 'volume' && args[1] === 'inspect') {
			return Promise.resolve({ stdout: `${JSON.stringify(this.volumes.get(args.at(-1)!) ?? null)}\n`, stderr: '', code: 0 });
		}
		if (args[0] === 'volume' && args[1] === 'create' && this.volumeCreateExitCode) {
			return Promise.resolve({ stdout: '', stderr: 'volume create failed', code: this.volumeCreateExitCode });
		}
		if (args[0] === 'volume' && args[1] === 'create') {
			const labels = args.flatMap((arg, i) => args[i - 1] === '--label' ? [arg] : []);
			this.volumes.set(args.at(-1)!, Object.fromEntries(labels.map(label => [label.substring(0, label.indexOf('=')), label.substring(label.indexOf('=') + 1)])));
		}
		return Promise.resolve({ stdout: `${args.at(-1)}\n`, stderr: '', code: 0 });
	}

	runDocker(args: readonly string[]): Promise<{ stdout: string; stderr: string; code: number }> {
		return super._runDocker(args);
	}

	protected override _isWsl(): boolean {
		return this.wsl;
	}

	async spawnDevContainer(args: readonly string[]): Promise<readonly string[]> {
		const child = super._spawnDevContainer(args, { ...process.env });
		child.stdout.resume();
		child.stderr.resume();
		const [code] = await once(child, 'close');
		assert.strictEqual(code, 0);
		return child.spawnargs.slice(1);
	}

	resolveDevContainerEnvironment(): Promise<typeof process.env> {
		return this._resolveDevContainerEnvironment();
	}

	protected override async _resolveDevContainerEnvironment(): Promise<typeof process.env> {
		if (this.environmentGate) {
			this.environmentEntered.complete();
			await this.environmentGate;
		}
		return super._resolveDevContainerEnvironment();
	}

	getDevContainerSpawnEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
		return this._getDevContainerSpawnEnvironment(environment);
	}

	protected override _isFile(path: string): Promise<boolean> {
		return Promise.resolve(this._existingCertificateFiles.has(path));
	}

	protected override _writeCertificatesFile(certificates: readonly string[]): Promise<string> {
		this.loadedCertificates++;
		this.writtenCertificates = certificates;
		return Promise.resolve('/tmp/vscode-dev-container/certificates.pem');
	}

	writeCertificatesFile(certificates: readonly string[]): Promise<string | undefined> {
		return super._writeCertificatesFile(certificates);
	}

	getCertificatesDirectory(): string {
		return this._getCertificatesDirectory();
	}

	protected override _runDevContainer(connectionId: string, args: readonly string[], _token: CancellationToken, environment?: NodeJS.ProcessEnv, input?: VSBuffer): Promise<{ stdout: string; stderr: string; code: number }> {
		this.devContainerArgs.push([...args]);
		this.devContainerEnvironments.push(environment);
		this.devContainerInputs.push(input?.toString());
		if (args[0] === 'read-configuration') {
			if (this.configurationReadError) {
				return Promise.reject(this.configurationReadError);
			}
			return Promise.resolve({ stdout: this.sandboxConfigurationOutput ?? JSON.stringify({ configuration: {}, mergedConfiguration: { mounts: this.cacheMountConfigured ? [{ target: '/vscode' }] : [] } }), stderr: this.configurationReadExitCode ? 'configuration read failed' : '', code: this.configurationReadExitCode });
		}
		if (args[0] === 'exec') {
			return Promise.resolve({ stdout: args.at(-1)?.startsWith('id -u;') ? '1000\n1000\n/custom/home\n' : '', stderr: '', code: 0 });
		}
		if (args[0] === 'run-user-commands') {
			this.linkedBeforeLifecycle = this.localCommands.some(command => command.args[2] === 'root' && !!command.args.at(-1)?.includes('link_state'));
			return Promise.resolve({ stdout: `${JSON.stringify(this.userCommandsExitCode ? { outcome: 'error', description: 'postCreateCommand from devcontainer.json failed.', message: 'npm ERR! Your cache folder contains root-owned files: /home/node/.npm, run: sudo chown -R node /home/node/.npm' } : { outcome: 'success' })}\n`, stderr: '', code: this.userCommandsExitCode });
		}
		const expectedUpArgs = ['up', '--log-level', 'debug', '--workspace-folder', '/workspace', ...this.sandboxConfigurationPrepared ? ['--config', '/workspace/.devcontainer/devcontainer.json', '--override-config', '/sandbox/devcontainer.json'] : [], ...this.cacheMountConfigured || !this.sharesServerCache ? [] : ['--mount', devContainerServerCacheMount], ...this.expectExistingContainer ? ['--expect-existing-container'] : []];
		// Tests read the id labels from `devContainerArgs`.
		args = args.filter((arg, i) => arg !== '--id-label' && args[i - 1] !== '--id-label');
		if (args.includes('--skip-post-create')) {
			assert.deepStrictEqual(args.slice(0, expectedUpArgs.length), expectedUpArgs);
			this.userStateUpArgs = args.slice(expectedUpArgs.length);
		} else {
			assert.deepStrictEqual(args, expectedUpArgs);
		}
		if (this.failDevContainerUp) {
			return Promise.reject(new Error('devcontainer up failed'));
		}
		if (this.upExitCode) {
			return Promise.resolve({
				stdout: `${JSON.stringify({ outcome: 'error', description: this.upErrorDescription, message: this.upErrorMessage })}\n`,
				stderr: '[5 ms] Start: Run: docker run -e API_KEY=secret image\ndocker: Error response from daemon: invalid mount config.\n',
				code: this.upExitCode,
			});
		}
		this._reportOutput(connectionId, 'Starting Dev Container\n');
		return Promise.resolve({
			stdout: `[1 ms] Starting...\n${JSON.stringify({ outcome: 'success', containerId: 'container-id', remoteUser: 'node', remoteWorkspaceFolder: this.remoteWorkspaceFolder })}\n`,
			stderr: '',
			code: 0,
		});
	}

	protected override _getContainerMounts(): Promise<readonly { readonly Type: string; readonly Source: string; readonly Destination: string }[]> {
		if (this.containerMountsError) {
			return Promise.reject(this.containerMountsError);
		}
		return Promise.resolve(this.containerMounts);
	}

	protected override async _getContainerSecurityOptions(): Promise<IDevContainerSecurityOptions> {
		return getDevContainerSecurityOptions(this.containerHostConfig);
	}

	protected override async _prepareSandboxConfiguration(configuration: Promise<string>, workspaceFolder: string, directory: string, token: CancellationToken): Promise<IDevContainerSandboxConfiguration> {
		if (this.useRealSandboxConfiguration) {
			this.preparedSandboxConfiguration = await super._prepareSandboxConfiguration(configuration, workspaceFolder, directory, token);
		}
		this.sandboxConfigurationPrepared = true;
		return {
			args: ['--config', '/workspace/.devcontainer/devcontainer.json', '--override-config', '/sandbox/devcontainer.json'],
			environment: this.sandboxEnvironment ?? this._testShellEnvironment,
		};
	}

	prepareRealSandboxConfiguration(workspaceFolder: string, directory: string): Promise<IDevContainerSandboxConfiguration> {
		assert.ok(this.sandboxConfigurationOutput);
		return super._prepareSandboxConfiguration(Promise.resolve(this.sandboxConfigurationOutput), workspaceFolder, directory, CancellationToken.None);
	}

	protected override async _getSandboxSupported(): Promise<boolean> {
		return this.sandboxSupported;
	}

	protected override _isHostDirectoryOwnedByCurrentUser(path: string): Promise<boolean> {
		this.checkedHostDirectories.push(path);
		return Promise.resolve(this.hostDirectoryOwnedByCurrentUser);
	}

	protected override _runLocalCommand(command: string, args: readonly string[]): Promise<{ stdout: string; stderr: string; code: number }> {
		this.localCommands.push({ command, args });
		if (command === 'wslpath' && args[0] === '-w') {
			if (this.wslpathExitCode) {
				return Promise.resolve({ stdout: '', stderr: 'wslpath: failed\n', code: this.wslpathExitCode });
			}
			const drive = /^\/mnt\/(?<letter>[a-z])(?<path>\/.*)?$/.exec(args[1])?.groups;
			const windowsPath = drive ? `${drive.letter.toUpperCase()}:${drive.path ?? '/'}` : `//wsl.localhost/Ubuntu${args[1]}`;
			return Promise.resolve({ stdout: `${windowsPath.replace(/\//g, '\\')}\n`, stderr: '', code: 0 });
		}
		// `_runDocker` runs `exec --user` here, named after its engine.
		const engine = command === 'docker' || command === 'wslc';
		if (engine && args[0] === 'exec' && args[1] === '--user' && args[2] === 'root') {
			if (args.at(-1)?.includes('/cli/bin/') && this.cliCacheSetupError) {
				throw this.cliCacheSetupError;
			}
			if (args.at(-1)?.includes('link_state')) {
				return Promise.resolve({ stderr: '', ...this.linkStateResult });
			}
			return Promise.resolve({ stdout: '', stderr: '', code: 0 });
		}
		if (engine && args[0] === 'exec' && args[1] === '--user' && args[2] === 'node') {
			return Promise.resolve({ stdout: '1000\n1000\n/home/node\n', stderr: '', code: 0 });
		}
		throw new Error(`Unexpected local command: ${command} ${args.join(' ')}`);
	}

	createDevContainerExec(connectionId: string, workspaceFolder: string, token: CancellationToken, environment?: NodeJS.ProcessEnv): ISshExec {
		return super._createExec(connectionId, workspaceFolder, token, environment);
	}

	startDevContainerShell(connectionId: string, workspaceFolder: readonly string[], token: CancellationToken): Promise<IDevContainerShellExec> {
		return super._startShell(connectionId, workspaceFolder, token, process.env);
	}

	runDevContainerCli(connectionId: string, args: readonly string[]): Promise<{ stdout: string; stderr: string; code: number }> {
		return super._runDevContainer(connectionId, args, CancellationToken.None, process.env);
	}

	protected override _downloadCliArchive(url: string): Promise<VSBuffer> {
		this.hostCliDownloads.push(url);
		return this.hostCliArchive ? Promise.resolve(this.hostCliArchive) : Promise.reject(new Error('Host download failed'));
	}

	protected override _createExec(_connectionId: string, workspaceFolder: string | readonly string[], _token: CancellationToken, environment?: NodeJS.ProcessEnv): ISshExec {
		const exec = this._createMockExec(environment);
		return (command, options) => {
			this.separateExecs.push({ selector: workspaceFolder, command });
			return exec(command, options);
		};
	}

	protected override async _startShell(_connectionId: string, workspaceFolder: string | readonly string[], _token: CancellationToken, environment?: NodeJS.ProcessEnv): Promise<IDevContainerShellExec> {
		this.shellSelectors.push(workspaceFolder);
		return { exec: this._createMockExec(environment), dispose: () => this.shellDisposed = true };
	}

	private _createMockExec(environment?: NodeJS.ProcessEnv): ISshExec {
		this.execEnvironment = environment;
		return async command => {
			this.execCommands.push(command);
			if (command === 'id -u; id -g') {
				return { stdout: '1000\n1000\n', stderr: '', code: 0 };
			}
			if (command.includes('ln -sT') && this.cacheSetupError) {
				throw this.cacheSetupError;
			}
			if (command === 'command -v git >/dev/null 2>&1') {
				return { stdout: '', stderr: '', code: 0 };
			}
			if (command.startsWith('command -v git ')) {
				return {
					stdout: this.gitRootReportedAsDubiousOwnership ? '' : this.gitRootFolder ?? '',
					stderr: this.gitRootReportedAsDubiousOwnership && this.gitRootFolder ? `fatal: detected dubious ownership in repository at '${this.gitRootFolder}'` : '',
					code: this.gitRootReportedAsDubiousOwnership || !this.gitRootFolder ? 128 : 0,
				};
			}
			if (command === 'git config --global --get-all safe.directory') {
				return { stdout: this.safeDirectories.join('\n'), stderr: '', code: this.safeDirectories.length ? 0 : 1 };
			}
			if (command === 'uname -s') {
				return { stdout: 'Linux\n', stderr: '', code: 0 };
			}
			if (command === 'uname -m') {
				return { stdout: `${this.unameM}\n`, stderr: '', code: 0 };
			}
			if (command.includes('/etc/alpine-release')) {
				return { stdout: this._libc, stderr: '', code: 0 };
			}
			if (this.containerCliDownloadFails && command.includes('curl -fsSL')) {
				throw new Error('Dev Container command failed (exit 127): Neither curl nor wget is available to download the VS Code CLI.');
			}
			if (this.fallbackCliVersion !== undefined) {
				if (command.startsWith('test -x ')) {
					return { stdout: '', stderr: '', code: 1 };
				}
				if (command.includes('curl -fsSL')) {
					throw new Error('CLI download failed');
				}
				if (command.includes('ls -1t')) {
					return { stdout: `~/.vscode-server-oss/code-insiders-${'0'.repeat(40)}\n`, stderr: '', code: 0 };
				}
				if (command.endsWith(' --version')) {
					return { stdout: `${this.fallbackCliVersion}\n`, stderr: '', code: 0 };
				}
			}
			if (this._forceCliInstall && command.includes('--version &&')) {
				return { stdout: '', stderr: '', code: 1 };
			}
			if (this._forceCliInstall && command.startsWith('test -x ')) {
				return { stdout: '', stderr: '', code: 1 };
			}
			if (command.includes('agent endpoints')) {
				this.endpointPolls++;
				const endpoints = [...this.endpoints];
				if (this._spawnedAgentHost) {
					endpoints.push({
						...endpoints[0],
						pid: 43,
						instanceId: 'spawned-instance',
						quality: 'insider',
						endpoint: { type: 'tcp', host: '127.0.0.1', port: 1235 },
					});
				}
				return {
					stdout: JSON.stringify({
						userDataPath: '/home/vscode/.config/Code',
						endpoints: this.endpointPolls <= this.endpointPollsBeforeAvailable ? [] : endpoints,
					}),
					stderr: '',
					code: 0,
				};
			}
			if (command.includes(`${VSCODE_REMOTE_CONTAINERS_SESSION_ENV}=`)) {
				const failure = this.startFailure?.(command);
				if (failure) {
					return { stdout: '', ...failure };
				}
				this._spawnedAgentHost = true;
			}
			return { stdout: '', stderr: '', code: 0 };
		};
	}

	protected override _createRelay(
		_connectionId: string,
		workspaceFolder: string | readonly string[],
		command: string,
		_endpoint: { readonly type: 'tcp'; readonly host: string; readonly port: number } | { readonly type: 'socket'; readonly path: string },
		_connectionToken: string | undefined,
		_token: CancellationToken,
		environment?: NodeJS.ProcessEnv,
	): Promise<IDevContainerRelay> {
		this.relayCommand = command;
		this.relaySelector = workspaceFolder;
		this.shellDisposedBeforeRelay = this.shellDisposed;
		this.relayEnvironment = environment;
		void this.relayStarted.complete();
		return this.relayResult ?? Promise.resolve(this.relay);
	}
}

suite('Dev Container Agent Host Main Service', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const dockerPath of [process.execPath, basename(process.execPath)]) {
		test(`uses an unregistered Docker executable setting (${dockerPath}) and refreshes discovery after changes`, async () => {
			const fileService = createInMemoryFileService(store, Schemas.file);
			const settingsResource = URI.file('/settings.json');
			await fileService.writeFile(settingsResource, VSBuffer.fromString(JSON.stringify({ 'dev.containers.dockerPath': dockerPath })));
			const configurationService = store.add(new ConfigurationService(settingsResource, fileService, new NullPolicyService(), new NullLogService()));
			await configurationService.initialize();
			const commands: { command: string; args: readonly string[] }[] = [];
			const service = store.add(new class extends TestDevContainerAgentHostMainService {
				protected override async _runLocalCommand(command: string, args: readonly string[]) {
					commands.push({ command, args });
					return { stdout: '', stderr: '', code: 0 };
				}
			}('', false, undefined, { PATH: dirname(process.execPath) }, false, [], new Set(), '/tmp', new NullLogService(), undefined, configurationService));
			service.inheritedEnvironment = {};
			// Resolves the Docker executable of the setting as on a host.
			service.engineExecutables = undefined;

			const available = await service.isDockerAvailable();
			await service.runDocker(['inspect', 'container-id']);
			const cliArgs = await service.spawnDevContainer(['exec', '--help']);
			const missingPath = join(dirname(process.execPath), 'missing-docker-executable');
			await configurationService.updateValue('dev.containers.dockerPath', missingPath);
			const missing = await service.isDockerAvailable();
			await assert.rejects(service.runDocker(['version']), /Docker is not available/);
			await fileService.writeFile(settingsResource, VSBuffer.fromString(JSON.stringify({ 'dev.containers.dockerPath': dockerPath })));
			const cachedPath = configurationService.getValue<string>('dev.containers.dockerPath');
			const recovered = await service.isDockerAvailable();

			assert.deepStrictEqual({ available, commands, cliArgs, missing, cachedPath, recovered }, {
				available: true,
				commands: [{ command: process.execPath, args: ['inspect', 'container-id'] }],
				cliArgs: [getDevContainerCliPath(), 'exec', '--docker-path', dockerPath, '--help'],
				missing: false,
				cachedPath: missingPath,
				recovered: true,
			});
		});
	}

	// A path naming WSLc is ignored, since WSLc is an engine of its own.
	for (const dockerPath of [undefined, '', 'C:\\Program Files\\WSL\\wslc.exe']) {
		test(`keeps the default Docker CLI arguments when dockerPath is ${JSON.stringify(dockerPath)}`, async () => {
			const configurationService = new TestConfigurationService({ 'dev.containers.dockerPath': dockerPath });
			const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, {}, false, [], new Set(), '/tmp', new NullLogService(), undefined, configurationService));
			assert.deepStrictEqual(await service.spawnDevContainer(['exec', '--help']), [getDevContainerCliPath(), 'exec', '--help']);
		});
	}

	for (const enabled of [true, false]) {
		test(`reports local certificate eligibility without injecting the AH environment (system certificates: ${enabled})`, async () => {
			const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, {}, enabled, ['LOCAL CA']));
			service.inheritedEnvironment = {};
			service.endpointPollsBeforeAvailable = 1;
			const result = await service.connect({ connectionId: 'certificates', workspaceFolder: '/workspace', name: 'Certificates' });

			assert.deepStrictEqual({
				eligible: result.sharesClientNetwork,
				configuresCertificates: service.execCommands.some(command => command.includes('export NODE_EXTRA_CA_CERTS=')),
				logsCertificates: service.devContainerArgs.flat().some(argument => argument.includes('LOCAL CA')),
			}, { eligible: true, configuresCertificates: false, logsCertificates: false });
		});
	}

	for (const { name, environment, endpoint, forwards } of [
		{ name: 'local Unix socket', environment: { DOCKER_HOST: 'unix:///var/run/docker.sock' }, endpoint: '', forwards: true },
		{ name: 'local Windows pipe', environment: { DOCKER_HOST: 'npipe:////./pipe/docker_engine' }, endpoint: '', forwards: true },
		{ name: 'SSH Docker host', environment: { DOCKER_HOST: 'ssh://remote.example' }, endpoint: '', forwards: false },
		{ name: 'TCP Docker host', environment: { DOCKER_HOST: 'tcp://remote.example:2376' }, endpoint: '', forwards: false },
		{ name: 'forwarded Docker host', environment: { VSCODE_DOCKER_HOST: 'tcp://localhost:1234' }, endpoint: '', forwards: false },
		{ name: 'active remote context', environment: {}, endpoint: 'ssh://remote.example', forwards: false },
		{ name: 'remote context overridden by a local host', environment: { DOCKER_CONTEXT: 'remote', DOCKER_HOST: 'unix:///var/run/docker.sock' }, endpoint: 'ssh://remote.example', forwards: true },
		{ name: 'local context overridden by a remote host', environment: { DOCKER_CONTEXT: 'desktop-linux', DOCKER_HOST: 'ssh://remote.example' }, endpoint: 'unix:///var/run/docker.sock', forwards: false },
	]) {
		test(`client network sharing with ${name}`, async () => {
			const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, environment, true, ['LOCAL CA']));
			service.inheritedEnvironment = {};
			service.dockerEndpoint = endpoint;
			service.endpointPollsBeforeAvailable = 1;
			const result = await service.connect({ connectionId: name, workspaceFolder: '/workspace', name });
			assert.deepStrictEqual({
				eligible: result.sharesClientNetwork,
				configuresCertificates: service.execCommands.some(command => command.includes('export NODE_EXTRA_CA_CERTS=')),
			}, { eligible: forwards ? true : undefined, configuresCertificates: false });
		});
	}

	for (const failure of ['exit', 'exception'] as const) {
		test(`does not share the client network when Docker locality cannot be determined (${failure})`, async () => {
			const log = new TestLogService();
			const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, {}, true, ['LOCAL CA'], new Set(), '/tmp', log));
			service.inheritedEnvironment = {};
			if (failure === 'exit') {
				service.dockerContextExitCode = 1;
			} else {
				service.dockerContextError = new Error('Docker unavailable');
			}
			service.endpointPollsBeforeAvailable = 1;
			const result = await service.connect({ connectionId: `unknown-${failure}`, workspaceFolder: '/workspace', name: 'Unknown Docker host' });
			assert.deepStrictEqual({
				eligible: result.sharesClientNetwork,
				warned: log.warnings.some(warning => warning.message.includes('treating it as remote')),
			}, { eligible: undefined, warned: true });
		});
	}

	test('a remote launcher never shares its host network with containers', async () => {
		const service = store.add(new class extends RemoteDevContainerAgentHostService {
			sharesClientNetwork(): Promise<boolean> {
				return this._sharesClientNetwork(CancellationToken.None, 'wslc');
			}
		}(
			new NullLogService(),
			new class extends mock<IProductService>() { }(),
			NullTelemetryService,
			new class extends mock<INativeEnvironmentService>() { }(),
			new class extends mock<IRequestService>() { }(),
			new class extends mock<IGitHubService>() { }(),
		));
		assert.strictEqual(await service.sharesClientNetwork(), false);
	});

	test('an Agent Host Dev Container CLI refreshes the shared Copilot certificate bundle before each run', async () => {
		const userDataPath = await mkdtemp(join(tmpdir(), 'vscode-dev-container-shared-certificates-'));
		const [certificateA, certificateB, certificateC] = rootCertificates.slice(0, 3).map(certificate => new X509Certificate(certificate).toString());
		const createService = (load: () => Promise<string[]>) => store.add(new class extends RemoteDevContainerAgentHostService {
			protected override async _doResolveShellEnvironment(): Promise<typeof process.env> {
				return { NODE_EXTRA_CA_CERTS: '/supplied.pem' };
			}
			resolveDevContainerEnvironment(): Promise<typeof process.env> {
				return this._resolveDevContainerEnvironment();
			}
		}(
			new NullLogService(),
			new class extends mock<IProductService>() { }(),
			NullTelemetryService,
			new class extends mock<INativeEnvironmentService>() {
				override readonly userDataPath = userDataPath;
			}(),
			new class extends mock<IRequestService>() {
				override loadCertificates(): Promise<string[]> {
					return load();
				}
			}(),
			new class extends mock<IGitHubService>() { }(),
		));
		try {
			let certificates = [certificateB, certificateA];
			const service = createService(async () => certificates);
			const first = await service.resolveDevContainerEnvironment();
			certificates = [certificateC, certificateA];
			const second = await service.resolveDevContainerEnvironment();
			const failed = await createService(async () => { throw new Error('unavailable'); }).resolveDevContainerEnvironment();
			assert.deepStrictEqual({ first: first.NODE_EXTRA_CA_CERTS, second: second.NODE_EXTRA_CA_CERTS, failed: failed.NODE_EXTRA_CA_CERTS }, {
				first: await writeUserDataCertificatesFile([certificateA, certificateB], userDataPath, new NullLogService()),
				second: await writeUserDataCertificatesFile([certificateA, certificateC], userDataPath, new NullLogService()),
				failed: '/supplied.pem',
			});
		} finally {
			await rm(userDataPath, { recursive: true, force: true });
		}
	});

	test('parses the final Dev Container CLI result', () => {
		assert.deepStrictEqual(parseDevContainerUpResult([
			'[10 ms] Starting container',
			'{"outcome":"success","containerId":"abc","remoteWorkspaceFolder":"/workspaces/project"}',
		].join('\n')), {
			containerId: 'abc',
			remoteWorkspaceFolder: '/workspaces/project',
		});
	});

	test('parses Docker inspect mount information', () => {
		assert.deepStrictEqual({
			valid: parseDevContainerMounts('[{"Type":"bind","Source":"/host/project","Destination":"/workspaces/project"}]'),
		}, {
			valid: [{ Type: 'bind', Source: '/host/project', Destination: '/workspaces/project' }],
		});
		assert.throws(
			() => parseDevContainerMounts('[{"Type":"bind","Source":"/host/project"}]'),
			/Docker returned invalid mount information: Error in element 0: Error in property 'Destination': Expected string/,
		);
		assert.throws(() => parseDevContainerMounts('not json'), /Unable to parse Docker mount information/);
	});

	test('lists the folder containers that a connection with the folder reuses, running if any of its containers runs', () => {
		const list = (containers: readonly (readonly [string, string, string])[], platform: string, wslWindowsPaths?: ReadonlyMap<string, string>) => parseDevContainerFolderContainers([...containers.map(container => JSON.stringify(container)), 'not json', ''].join('\r\n'), platform, wslWindowsPaths);
		assert.deepStrictEqual({
			linux: list([
				['/home/me/project', '/home/me/project/.devcontainer/devcontainer.json', 'running'],
				['/home/me/other', '/home/me/other/.devcontainer.json', 'exited'],
				['/home/me/other', '/home/me/other/.devcontainer.json', 'running'],
				['/home/me/stopped', '/home/me/stopped/.devcontainer.json', 'paused'],
				// Another configuration of the folder gets a container of its own.
				['/home/me/named', '/home/me/named/.devcontainer/node/devcontainer.json', 'running'],
				// Dev Containers labels a WSL folder's container with its Windows path.
				['\\\\wsl.localhost\\Ubuntu\\home\\me\\project', '/home/me/project/.devcontainer/devcontainer.json', 'running'],
			], 'linux'),
			windows: list([
				['c:\\Users\\me\\project', 'c:\\Users\\me\\project\\.devcontainer\\devcontainer.json', 'running'],
				['\\\\wsl.localhost\\Ubuntu\\home\\me\\project', '/home/me/project/.devcontainer/devcontainer.json', 'running'],
				['/home/me/project', '/home/me/project/.devcontainer/devcontainer.json', 'running'],
			], 'win32'),
			// In WSL, a connection uses those of a configuration file's containers, so only their states count for it.
			wsl: list([
				['/home/me/project', '/home/me/project/.devcontainer/devcontainer.json', 'running'],
				['\\\\wsl.localhost\\Ubuntu\\home\\me\\project', '/home/me/project/.devcontainer/devcontainer.json', 'exited'],
				['\\\\wsl.localhost\\Ubuntu\\home\\me\\other', '/home/me/other/.devcontainer.json', 'running'],
				['/home/me/older', '/home/me/older/.devcontainer.json', 'running'],
				// The container of the folder's other default configuration file runs.
				['/home/me/both', '/home/me/both/.devcontainer/devcontainer.json', 'running'],
				['\\\\wsl.localhost\\Ubuntu\\home\\me\\both', '/home/me/both/.devcontainer.json', 'exited'],
				// Another distribution's folder, which Docker Desktop shares its engine with.
				['\\\\wsl.localhost\\Debian\\home\\me\\debian', '/home/me/debian/.devcontainer/devcontainer.json', 'running'],
				['\\\\wsl.localhost\\Ubuntu\\home\\me\\named', '/home/me/named/.devcontainer/node/devcontainer.json', 'running'],
			], 'linux', new Map([
				['/home/me/project', '\\\\wsl.localhost\\Ubuntu\\home\\me\\project'],
				['/home/me/other', '\\\\wsl.localhost\\Ubuntu\\home\\me\\other'],
				['/home/me/both', '\\\\wsl.localhost\\Ubuntu\\home\\me\\both'],
				['/home/me/debian', '\\\\wsl.localhost\\Ubuntu\\home\\me\\debian'],
			])),
		}, {
			linux: [
				{ workspaceFolder: '/home/me/project', running: true },
				{ workspaceFolder: '/home/me/other', running: true },
				{ workspaceFolder: '/home/me/stopped', running: false },
			],
			windows: [{ workspaceFolder: 'c:\\Users\\me\\project', running: true }],
			wsl: [
				{ workspaceFolder: '/home/me/project', running: false },
				{ workspaceFolder: '/home/me/other', running: true },
				{ workspaceFolder: '/home/me/older', running: true },
				{ workspaceFolder: '/home/me/both', running: true },
			],
		});
	});

	test('connects to a folder container that must run only while the container of its configuration runs, without starting it', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		// The Dev Containers CLI labels a folder with its resolved path, on Windows with a lowercase drive letter.
		const workspaceFolder = '/workspace';
		const labelFolder = isWindows ? resolve(workspaceFolder).replace(/^[A-Z]:/, drive => drive.toLowerCase()) : workspaceFolder;
		const configFile = join(labelFolder, '.devcontainer', 'devcontainer.json');
		const config = { workspaceFolder, name: 'Project', requireRunning: true };
		// A container removed after the check is not created again.
		service.expectExistingContainer = true;
		service.sandboxConfigurationOutput = JSON.stringify({ configuration: { configFilePath: URI.file(configFile).toJSON() }, mergedConfiguration: { mounts: [] } });
		// The container of another configuration file runs, while `up` would start the stopped one of the selected file.
		service.folderContainers = [[labelFolder, join(labelFolder, '.devcontainer.json'), 'running'], [labelFolder, configFile, 'exited']];
		service.existingContainerStates = ['exited'];
		const stopped = await service.connect({ ...config, connectionId: 'stopped' }).then(() => 'connected', (error: Error) => error.message);
		const upCallsWhileStopped = service.devContainerArgs.filter(args => args[0] === 'up').length;
		service.existingContainerStates = ['running'];
		await service.connect({ ...config, connectionId: 'running' });
		const selectedLabels = [`label=devcontainer.local_folder=${labelFolder}`, `label=devcontainer.config_file=${configFile}`];
		assert.deepStrictEqual({
			stopped,
			upCallsWhileStopped,
			upCalls: service.devContainerArgs.filter(args => args[0] === 'up').length,
			checkedLabels: service.dockerCommands.filter(args => args[0] === 'ps' && args[1] === '-a').map(args => args.filter(arg => arg.startsWith('label='))),
			listed: (await service.listFolderContainers()).map(container => ({ folder: URI.parse(container.folder).fsPath, running: container.running })),
		}, {
			stopped: 'The Dev Container for \'Project\' is not running.',
			upCallsWhileStopped: 0,
			upCalls: 1,
			checkedLabels: [selectedLabels, selectedLabels],
			listed: [{ folder: URI.file(labelFolder).fsPath, running: true }],
		});
	});

	test('in WSL, uses the container that Dev Containers gives a folder opened from a WSL window, or an earlier one with the default labels', async () => {
		// The Dev Containers CLI labels a folder with its resolved path, on Windows with a lowercase drive letter.
		const labelFolder = isWindows ? resolve('/workspace').replace(/^[A-Z]:/, drive => drive.toLowerCase()) : '/workspace';
		const windowsFolder = '\\\\wsl.localhost\\Ubuntu\\workspace';
		const configFile = URI.file('/workspace/.devcontainer/devcontainer.json');
		const wslIdLabels = [`devcontainer.local_folder=${windowsFolder}`, `devcontainer.config_file=${configFile.fsPath}`];
		const createService = (wsl: boolean) => {
			const service = store.add(new class extends TestDevContainerAgentHostMainService {
				override async isDockerAvailable() { return true; }
			}());
			service.wsl = wsl;
			service.sandboxConfigurationOutput = JSON.stringify({ configuration: { configFilePath: configFile.toJSON() }, mergedConfiguration: { mounts: [] } });
			return service;
		};
		const idLabels = (args: string | readonly string[]) => typeof args === 'string' ? '' : args.flatMap((arg, i) => args[i - 1] === '--id-label' ? [arg] : []).join(' ');
		const run = async (containers: Record<string, readonly string[]>, { wsl = true, requireRunning = false } = {}) => {
			const service = createService(wsl);
			service.expectExistingContainer = requireRunning;
			service.containerStatesByFolder = new Map(Object.entries(containers));
			const connected = await service.connect({ connectionId: 'wsl', workspaceFolder: '/workspace', name: 'Project', persistUserState: true, requireRunning }).then(() => true, (error: Error) => error.message);
			return {
				connected,
				// Each CLI call for the container passes its id labels, which also give `${devcontainerId}`, and select the
				// container whose metadata gives the merged configuration. A read without it gives the configuration file.
				cli: service.devContainerArgs.map(args => `${args.includes('--include-merged-configuration') ? 'merged ' : ''}${args[0]}: ${idLabels(args)}`),
				shell: service.shellSelectors.map(idLabels),
				stateVolumes: [...service.volumes.keys()],
			};
		};
		const listing = createService(true);
		// Dev Containers labels the containers of folders on Windows drives like those of Windows folders, unless set to run in WSL.
		listing.folderContainers = [[windowsFolder, '/workspace/.devcontainer/devcontainer.json', 'running'], ['c:\\work', '/mnt/c/work/.devcontainer/devcontainer.json', 'running']];
		const extensionLabels = wslIdLabels.join(' ');
		assert.deepStrictEqual({
			new: await run({}),
			earlier: await run({ [labelFolder]: ['running'] }),
			both: await run({ [windowsFolder]: ['running'], [labelFolder]: ['running'] }),
			extensionsStopped: await run({ [windowsFolder]: ['exited'], [labelFolder]: ['running'] }, { requireRunning: true }),
			outsideWsl: await run({ [windowsFolder]: ['running'] }, { wsl: false }),
			listed: (await listing.listFolderContainers()).map(container => ({ folder: URI.parse(container.folder).path, running: container.running })),
		}, {
			new: { connected: true, cli: ['read-configuration: ', `merged read-configuration: ${extensionLabels}`, `up: ${extensionLabels}`, `run-user-commands: ${extensionLabels}`], shell: [extensionLabels], stateVolumes: [getDevContainerStateVolumeName(wslIdLabels)] },
			earlier: { connected: true, cli: ['read-configuration: ', 'merged read-configuration: ', 'up: ', 'run-user-commands: '], shell: [''], stateVolumes: [] },
			both: { connected: true, cli: ['read-configuration: ', `merged read-configuration: ${extensionLabels}`, `up: ${extensionLabels}`, `run-user-commands: ${extensionLabels}`], shell: [extensionLabels], stateVolumes: [] },
			extensionsStopped: { connected: 'The Dev Container for \'Project\' is not running.', cli: ['read-configuration: ', `merged read-configuration: ${extensionLabels}`], shell: [], stateVolumes: [] },
			outsideWsl: { connected: true, cli: ['merged read-configuration: ', 'up: ', 'run-user-commands: '], shell: [''], stateVolumes: [getDevContainerStateVolumeName([`devcontainer.local_folder=${labelFolder}`, `devcontainer.config_file=${configFile.fsPath}`])] },
			listed: [{ folder: '/workspace', running: true }],
		});
	});

	test('queries a container\'s state again after the lookup that selects its labels, before keeping its state folders and before up', async () => {
		const run = async (stateAtLookup: string, stateAfterLookup: string, options: { readonly requireRunning?: boolean; readonly persistUserState?: boolean }) => {
			const service = store.add(new class extends TestDevContainerAgentHostMainService {
				protected override _runDocker(args: readonly string[], token?: CancellationToken, engine?: DevContainerEngine) {
					// Another client starts or stops the container after the lookup that selects its labels.
					if (args[0] === 'ps' && args[1] === '-a') {
						this.existingContainerStates = [this.dockerCommands.some(command => command[0] === 'ps' && command[1] === '-a') ? stateAfterLookup : stateAtLookup];
					}
					return super._runDocker(args, token, engine);
				}
			}());
			service.wsl = true;
			service.expectExistingContainer = !!options.requireRunning;
			service.sandboxConfigurationOutput = JSON.stringify({ configuration: { configFilePath: URI.file('/workspace/.devcontainer/devcontainer.json').toJSON() }, mergedConfiguration: { mounts: [] } });
			service.containerMounts = [...service.containerMounts, { Type: 'volume', Source: '/volumes/state', Destination: '/workspaces', Name: `vscode-state-project-${'0'.repeat(12)}` }];
			service.linkStateResult = { stdout: 'vscode-state:step:folders\n', code: 0 };
			const connected = await service.connect({ connectionId: 'wsl', workspaceFolder: '/workspace', name: 'Project', ...options }).then(() => true, (error: Error) => error.message);
			const link = service.localCommands.find(command => command.args[2] === 'root' && !!command.args.at(-1)?.includes('link_state'));
			return {
				connected,
				lookups: service.dockerCommands.filter(args => args[0] === 'ps' && args[1] === '-a').length,
				up: service.devContainerArgs.filter(args => args[0] === 'up').length,
				keepExistingFolders: /^keep_existing=(.*)$/m.exec(link?.args.at(-1) ?? '')?.[1],
			};
		};
		assert.deepStrictEqual({
			stoppedBeforeUp: await run('running', 'exited', { requireRunning: true }),
			// Its processes may use the state folders, so they are kept.
			startedBeforeKeepingStateFolders: await run('exited', 'running', { persistUserState: true }),
		}, {
			stoppedBeforeUp: { connected: 'The Dev Container for \'Project\' is not running.', lookups: 2, up: 0, keepExistingFolders: undefined },
			startedBeforeKeepingStateFolders: { connected: true, lookups: 2, up: 1, keepExistingFolders: '1' },
		});
	});

	test('in WSL, fails a connection whose container lookup fails rather than starting a container with other labels', async () => {
		const createService = (setup: (service: TestDevContainerAgentHostMainService) => void) => {
			const service = store.add(new class extends TestDevContainerAgentHostMainService {
				override async isDockerAvailable() { return true; }
			}());
			service.wsl = true;
			service.sandboxConfigurationOutput = JSON.stringify({ configuration: { configFilePath: URI.file('/workspace/.devcontainer/devcontainer.json').toJSON() }, mergedConfiguration: { mounts: [] } });
			setup(service);
			return service;
		};
		const run = async (setup: (service: TestDevContainerAgentHostMainService) => void) => {
			const service = createService(setup);
			const connected = await service.connect({ connectionId: 'wsl', workspaceFolder: '/workspace', name: 'Project' }).then(() => true, (error: Error) => error.message);
			return { connected, up: service.devContainerArgs.filter(args => args[0] === 'up').length };
		};
		const listing = createService(service => service.wslpathExitCode = 1);
		listing.folderContainers = [['\\\\wsl.localhost\\Ubuntu\\workspace', '/workspace/.devcontainer/devcontainer.json', 'running']];
		assert.deepStrictEqual({
			lookupFailed: await run(service => service.containerStatesExitCode = 1),
			configurationUnreadable: await run(service => service.configurationReadExitCode = 1),
			wslpathFailed: await run(service => service.wslpathExitCode = 1),
			// Listing skips the containers it can't map to a folder.
			listedWhileWslpathFails: await listing.listFolderContainers(),
		}, {
			lookupFailed: { connected: 'Cannot list Docker containers (exit 1): Cannot connect to the Docker daemon', up: 0 },
			configurationUnreadable: { connected: 'Cannot read Dev Container configuration (exit 1): configuration read failed', up: 0 },
			wslpathFailed: { connected: 'Cannot get the Windows path of a WSL folder (exit 1): wslpath: failed', up: 0 },
			listedWhileWslpathFails: [],
		});
	});

	test('lists the folder containers of every engine, leaving out an engine that fails or stalls', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const labelFolder = (name: string) => isWindows ? resolve(`/${name}`).replace(/^[A-Z]:/, drive => drive.toLowerCase()) : `/${name}`;
		const container = (name: string, state: string, configFile = '.devcontainer.json') => [labelFolder(name), join(labelFolder(name), configFile), state] as const;
		const containers: Record<DevContainerEngine, readonly (readonly [string, string, string])[]> = {
			docker: [container('inDocker', 'running'), container('runsInWslc', 'exited'), container('runsInBoth', 'running')],
			wslc: [
				container('runsInWslc', 'running'),
				container('stoppedInWslc', 'exited'),
				container('runsInBoth', 'running'),
				// Another configuration's container is not the one a connection with the folder reuses.
				container('otherConfiguration', 'running', join('.devcontainer', 'other', 'devcontainer.json')),
			],
			// Not available in this test.
			appleContainer: [],
		};
		const failing = new Set<DevContainerEngine>();
		const stalling = new Set<DevContainerEngine>();
		const wslcCommands: string[] = [];
		const service = store.add(new class extends TestDevContainerAgentHostMainService {
			protected override _runDocker(args: readonly string[], token: CancellationToken = CancellationToken.None, engine: DevContainerEngine = 'docker'): Promise<{ stdout: string; stderr: string; code: number }> {
				if (stalling.has(engine)) {
					return new Promise((_, reject) => {
						const listener = token.onCancellationRequested(() => {
							listener.dispose();
							reject(new CancellationError());
						});
					});
				}
				if (failing.has(engine)) {
					return Promise.resolve({ stdout: '', stderr: engine === 'docker' ? 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?' : `${engine} is not running`, code: 1 });
				}
				if (engine === 'docker') {
					return Promise.resolve({ stdout: containers.docker.map(container => `${JSON.stringify(container)}\n`).join(''), stderr: '', code: 0 });
				}
				wslcCommands.push(args.join(' '));
				if (args[0] === 'ps') {
					return Promise.resolve({ stdout: [...containers.wslc.keys(), 'removed'].map(id => `${id}\n`).join(''), stderr: '', code: 0 });
				}
				// WSLc inspects the containers that still exist, as JSON with their labels and state, and fails for the removed one.
				const inspected = args.slice(3).flatMap(id => id === 'removed' ? [] : [{
					Id: id,
					Config: { Labels: { 'devcontainer.local_folder': containers.wslc[Number(id)][0], 'devcontainer.config_file': containers.wslc[Number(id)][1], 'dev.containers.timestamp': 'Fri, 20 Nov 2026 15:46:12 GMT' } },
					State: { Status: containers.wslc[Number(id)][2], Running: containers.wslc[Number(id)][2] === 'running' },
				}]);
				return Promise.resolve({ stdout: JSON.stringify(inspected, undefined, 4), stderr: 'Object not found: removed', code: 1 });
			}
		}());
		service.engineExecutables = { docker: 'docker', wslc: 'C:\\WSL\\wslc.exe' };
		const list = () => service.listFolderContainers().then(
			listed => listed.map(container => ({ folder: basename(URI.parse(container.folder).fsPath), running: container.running, engine: container.engine })),
			// The name carries the failure cause across shared-process IPC.
			(error: Error) => `${error.name}: ${error.message}`,
		);
		const allEngines = await list();
		failing.add('docker');
		const dockerFails = await list();
		failing.clear();
		stalling.add('wslc');
		const wslcStalls = await list();
		failing.add('docker');
		const everyEngineFails = await list();
		failing.clear();
		failing.add('wslc');
		stalling.clear();
		stalling.add('docker');
		// Only when every engine stalled does the listing fail with a cancellation, which clients report as timing out.
		const dockerStallsWslcFails = await list();
		failing.clear();
		stalling.add('wslc');
		const everyEngineStalls = await list();
		assert.deepStrictEqual({ allEngines, dockerFails, wslcStalls, everyEngineFails, dockerStallsWslcFails, everyEngineStalls, wslcCommands: wslcCommands.slice(0, 2) }, {
			// A folder that runs in one engine is listed with it, and with Docker, the first engine, when it runs in both.
			allEngines: [
				{ folder: 'inDocker', running: true, engine: 'docker' },
				{ folder: 'runsInWslc', running: true, engine: 'wslc' },
				{ folder: 'runsInBoth', running: true, engine: 'docker' },
				{ folder: 'stoppedInWslc', running: false, engine: 'wslc' },
			],
			dockerFails: [
				{ folder: 'runsInWslc', running: true, engine: 'wslc' },
				{ folder: 'stoppedInWslc', running: false, engine: 'wslc' },
				{ folder: 'runsInBoth', running: true, engine: 'wslc' },
			],
			wslcStalls: [
				{ folder: 'inDocker', running: true, engine: 'docker' },
				{ folder: 'runsInWslc', running: false, engine: 'docker' },
				{ folder: 'runsInBoth', running: true, engine: 'docker' },
			],
			// The first engine that failed other than by stalling decides the failure cause.
			everyEngineFails: 'daemon (DevContainerFolderContainersError): Cannot list Docker containers (exit 1): Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
			// A failing `wslc ps` means that WSLc doesn't work, though its output is not recognized.
			dockerStallsWslcFails: 'daemon (DevContainerFolderContainersError): Cannot list WSLc containers (exit 1): wslc is not running',
			everyEngineStalls: 'Canceled: Canceled',
			wslcCommands: [
				'ps --all --quiet --filter label=devcontainer.local_folder --filter label=devcontainer.config_file',
				'inspect --format json 0 1 2 3 removed',
			],
		});
	}));

	test('resolves the bundled Dev Container CLI', () => {
		const cliPath = getDevContainerCliPath();
		const result = spawnSync(process.execPath, [cliPath, '--version'], {
			encoding: 'utf8',
			env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
		});
		assert.deepStrictEqual({
			exists: existsSync(cliPath),
			status: result.status,
			version: result.stdout.trim(),
		}, {
			exists: true,
			status: 0,
			version: '0.91.0',
		});
	});

	test('does not propagate debugger environment to the Dev Container CLI', () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		const environment = {
			PATH: '/bin',
			NODE_OPTIONS: '--require debuggerBootloader.js',
			VSCODE_INSPECTOR_OPTIONS: '{"inspectorIpc":"/tmp/node-cdp.sock"}',
		};

		assert.deepStrictEqual({
			spawnEnvironment: service.getDevContainerSpawnEnvironment(environment),
			originalEnvironment: environment,
		}, {
			spawnEnvironment: {
				PATH: '/bin',
				ELECTRON_RUN_AS_NODE: '1',
			},
			originalEnvironment: {
				PATH: '/bin',
				NODE_OPTIONS: '--require debuggerBootloader.js',
				VSCODE_INSPECTOR_OPTIONS: '{"inspectorIpc":"/tmp/node-cdp.sock"}',
			},
		});
	});

	test('configures Dev Container CLI certificates like Remote Containers', async () => {
		const suppliedCertificatePath = '/custom/certificates.pem';
		const supplied = store.add(new TestDevContainerAgentHostMainService('', false, undefined, {
			...process.env,
			NODE_EXTRA_CA_CERTS: suppliedCertificatePath,
		}, true, ['ignored'], new Set([suppliedCertificatePath])));
		const disabled = store.add(new TestDevContainerAgentHostMainService('', false, undefined, process.env, false, ['ignored']));
		const loaded = store.add(new TestDevContainerAgentHostMainService('', false, undefined, process.env, true, ['CERT A', 'CERT B']));

		assert.deepStrictEqual({
			supplied: (await supplied.resolveDevContainerEnvironment()).NODE_EXTRA_CA_CERTS,
			suppliedLoads: supplied.loadedCertificates,
			disabled: (await disabled.resolveDevContainerEnvironment()).NODE_EXTRA_CA_CERTS,
			disabledLoads: disabled.loadedCertificates,
			loaded: (await loaded.resolveDevContainerEnvironment()).NODE_EXTRA_CA_CERTS,
			loadedCertificates: loaded.writtenCertificates,
		}, {
			supplied: suppliedCertificatePath,
			suppliedLoads: 0,
			disabled: process.env.NODE_EXTRA_CA_CERTS,
			disabledLoads: 0,
			loaded: '/tmp/vscode-dev-container/certificates.pem',
			loadedCertificates: ['CERT A', 'CERT B'],
		});
	});

	test('writes certificates to an owner-only cache and handles a concurrent writer', async () => {
		const testTmpDir = await mkdtemp(join(tmpdir(), 'vscode-dev-container-certificates-'));
		try {
			const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, process.env, true, [], new Set(), testTmpDir));
			const certificates = rootCertificates.slice(0, 2).map(certificate => new X509Certificate(certificate).toString()).sort();
			const paths = await Promise.all([
				service.writeCertificatesFile(certificates),
				service.writeCertificatesFile([...certificates].reverse()),
			]);
			assert.ok(paths[0]);
			const directory = service.getCertificatesDirectory();
			const directoryStat = await lstat(directory);
			const fileStat = await lstat(paths[0]);

			assert.deepStrictEqual({
				samePath: paths[0] === paths[1],
				content: await readFile(paths[0], 'utf8'),
				entries: await readdir(directory),
				directoryIsSymlink: directoryStat.isSymbolicLink(),
				directoryMode: process.platform === 'win32' ? undefined : directoryStat.mode & 0o777,
				fileIsSymlink: fileStat.isSymbolicLink(),
				fileMode: process.platform === 'win32' ? undefined : fileStat.mode & 0o777,
			}, {
				samePath: true,
				content: certificates.join('\n'),
				entries: [paths[0].slice(directory.length + 1)],
				directoryIsSymlink: false,
				directoryMode: process.platform === 'win32' ? undefined : 0o700,
				fileIsSymlink: false,
				fileMode: process.platform === 'win32' ? undefined : 0o600,
			});
		} finally {
			await rm(testTmpDir, { recursive: true, force: true });
		}
	});

	(process.platform === 'win32' ? test.skip : test)('rejects a symlinked certificate cache directory', async () => {
		const testTmpDir = await mkdtemp(join(tmpdir(), 'vscode-dev-container-certificates-'));
		try {
			const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, process.env, true, [], new Set(), testTmpDir));
			const target = join(testTmpDir, 'target');
			await mkdir(target);
			await symlink(target, service.getCertificatesDirectory());

			await assert.rejects(service.writeCertificatesFile(['CERT']), /Owner-only path is not a directory/);
		} finally {
			await rm(testTmpDir, { recursive: true, force: true });
		}
	});

	test('uses the inherited environment when shell environment resolution fails', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService('', false, new Error('shell environment timeout')));
		service.platform = 'linux';
		service.inheritedEnvironment = { PATH: '/inherited/bin', VSCODE_TEST_VALUE: 'inherited' };

		assert.deepStrictEqual(await service.resolveShellEnvironment(), service.inheritedEnvironment);
	});

	test('merges the resolved shell environment with the inherited environment', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, { VSCODE_TEST_VALUE: 'resolved' }));
		service.platform = 'linux';

		const environment = await service.resolveShellEnvironment();

		assert.deepStrictEqual({
			path: getCaseInsensitive(environment, 'PATH'),
			testValue: environment.VSCODE_TEST_VALUE,
		}, {
			path: getCaseInsensitive(process.env, 'PATH'),
			testValue: 'resolved',
		});
	});

	test('adds the macOS Docker PATH fallback after a shell timeout without mutating the inherited environment', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService('', false, new Error('shell environment timeout')));
		service.platform = 'darwin';
		service.inheritedEnvironment = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', VSCODE_TEST_VALUE: 'inherited' };

		const environment = await service.resolveShellEnvironment();
		const launchEnvironment = await service.resolveDevContainerEnvironment();

		assert.deepStrictEqual({
			environment,
			launchPath: launchEnvironment.PATH,
			inheritedPath: service.inheritedEnvironment.PATH,
			cached: await service.resolveShellEnvironment() === environment,
		}, {
			environment: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin', VSCODE_TEST_VALUE: 'inherited' },
			launchPath: '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin',
			inheritedPath: '/usr/bin:/bin:/usr/sbin:/sbin',
			cached: true,
		});
	});

	const pathCases: { name: string; platform: NodeJS.Platform; path: string | undefined; expectedPath: string | undefined }[] = [
		{ name: 'appends the macOS fallback after existing entries', platform: 'darwin', path: '/custom/bin:/usr/bin', expectedPath: '/custom/bin:/usr/bin:/usr/local/bin' },
		{ name: 'handles an empty macOS PATH without adding the current directory', platform: 'darwin', path: '', expectedPath: '/usr/local/bin' },
		{ name: 'handles a missing macOS PATH', platform: 'darwin', path: undefined, expectedPath: '/usr/local/bin' },
		{ name: 'preserves a leading macOS fallback entry', platform: 'darwin', path: '/usr/local/bin:/usr/bin', expectedPath: '/usr/local/bin:/usr/bin' },
		{ name: 'preserves a middle macOS fallback entry ignoring case', platform: 'darwin', path: '/custom/bin:/USR/LOCAL/BIN:/usr/bin', expectedPath: '/custom/bin:/USR/LOCAL/BIN:/usr/bin' },
		{ name: 'preserves a trailing macOS fallback entry', platform: 'darwin', path: '/usr/bin:/usr/local/bin', expectedPath: '/usr/bin:/usr/local/bin' },
		{ name: 'does not mistake a partial directory name for the macOS fallback', platform: 'darwin', path: '/usr/local/bin-extra:/custom/usr/local/bin', expectedPath: '/usr/local/bin-extra:/custom/usr/local/bin:/usr/local/bin' },
		{ name: 'leaves Linux PATH unchanged', platform: 'linux', path: '/usr/bin:/bin', expectedPath: '/usr/bin:/bin' },
		{ name: 'leaves Windows PATH unchanged', platform: 'win32', path: 'C:\\Windows\\System32', expectedPath: 'C:\\Windows\\System32' },
	];

	for (const { name, platform, path, expectedPath } of pathCases) {
		test(name, async () => {
			const shellEnvironment = { PATH: path };
			const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, shellEnvironment));
			service.platform = platform;
			service.inheritedEnvironment = { PATH: '/inherited/bin' };

			assert.deepStrictEqual({
				path: (await service.resolveShellEnvironment()).PATH,
				launchPath: (await service.resolveDevContainerEnvironment()).PATH,
				inheritedPath: service.inheritedEnvironment.PATH,
				shellPath: shellEnvironment.PATH,
			}, {
				path: expectedPath,
				launchPath: expectedPath,
				inheritedPath: '/inherited/bin',
				shellPath: path,
			});
		});
	}

	test('disconnect cancels a launch immediately and disposes a late relay', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		const result = new DeferredPromise<IDevContainerRelay>();
		service.relayResult = result.p;
		const connecting = service.connect({ connectionId: 'cancelled', workspaceFolder: '/workspace', name: 'Project' });
		await service.relayStarted.p;
		await service.disconnect('cancelled');
		await result.complete(service.relay);
		await assert.rejects(connecting, CancellationError);
		await assert.rejects(service.relaySend('cancelled', 'frame'), /not available/);
		assert.strictEqual(service.relay.disposed, true);
	});

	test('disconnect in the same turn cancels a pending launch', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		const connecting = service.connect({ connectionId: 'cancelled', workspaceFolder: '/workspace', name: 'Project' });
		await service.disconnect('cancelled');
		await assert.rejects(connecting, CancellationError);
		assert.deepStrictEqual(service.devContainerArgs, []);
	});

	test('reuses an untagged standalone endpoint with a session-tagged relay and disconnects only its relay', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		const output: string[] = [];
		store.add(service.onDidOutput(event => output.push(`${event.connectionId}:${event.data}`)));
		const result = await service.connect({
			connectionId: 'connection',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		});
		await service.relaySend('connection', '{"jsonrpc":"2.0"}');
		await service.disconnect('connection');
		service.dispose();

		assert.deepStrictEqual({
			result,
			devContainerArgs: service.devContainerArgs,
			relayCommand: service.relayCommand,
			separateExecs: service.separateExecs,
			dockerOperations: service.dockerCommands.map(command => command[0]),
			sent: service.relay.sent,
			disposed: service.relay.disposed,
			output,
		}, {
			result: {
				connectionId: 'connection',
				address: 'devcontainer:container-id',
				name: 'Project Dev Container',
				remoteWorkspaceFolder: '/workspaces/project',
				hostWorkspaceFolder: '/workspace',
				sandboxSupported: false,
				sharesClientNetwork: true,
			},
			devContainerArgs: [
				['read-configuration', '--log-level', 'debug', '--workspace-folder', '/workspace', '--include-merged-configuration'],
				['up', '--log-level', 'debug', '--workspace-folder', '/workspace', '--mount', devContainerServerCacheMount],
			],
			relayCommand: `${VSCODE_REMOTE_CONTAINERS_SESSION_ENV}=${shellEscape(NullTelemetryService.sessionId)} ~/.vscode-server-oss/code-insiders --cli-data-dir ~/.vscode-server-oss/cli agent relay 'instance' --user-data-dir '/home/vscode/.config/Code'`,
			separateExecs: [],
			dockerOperations: ['context'],
			sent: ['{"jsonrpc":"2.0"}'],
			disposed: true,
			output: ['connection:Starting Dev Container\n', 'connection:Using shared server cache at /vscode/vscode-server-oss/cli/servers/linux-x64\n'],
		});
	});

	test('reuses the first compatible standalone endpoint in newest-first registry order', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		const endpoint = service.endpoints[0];
		service.endpoints = [
			{ ...endpoint, instanceId: 'standalone-b', quality: 'insider' },
			{ ...endpoint, instanceId: 'different-quality', quality: 'stable' },
			{ ...endpoint, instanceId: 'editor', type: 'editor' },
			{ ...endpoint, instanceId: 'standalone-a', quality: 'insider' },
		];

		await service.connect({ connectionId: 'connection', workspaceFolder: '/workspace', name: 'Project' });

		assert.deepStrictEqual({
			reusesNewestCompatible: service.relayCommand?.includes(`agent relay ${shellEscape('standalone-b')}`),
			separateExecs: service.separateExecs,
		}, { reusesNewestCompatible: true, separateExecs: [] });
	});

	test('spawns when only a different-quality standalone is live', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		service.endpoints = [{ ...service.endpoints[0], quality: 'stable' }];

		await service.connect({ connectionId: 'connection', workspaceFolder: '/workspace', name: 'Project' });

		assert.deepStrictEqual({
			spawnCount: service.separateExecs.length,
			relaysToSpawnedHost: service.relayCommand?.includes(`agent relay ${shellEscape('spawned-instance')}`),
		}, { spawnCount: 1, relaysToSpawnedHost: true });
	});

	test('uses the sandbox override for startup and reports actual container support', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, process.env, true, [], new Set(), tmpdir()));
		service.sandboxSupported = true;
		const result = await service.connect({ connectionId: 'sandbox', workspaceFolder: '/workspace', name: 'Project', sandboxEnabled: true });
		assert.deepStrictEqual({
			sandboxSupported: result.sandboxSupported,
			up: service.devContainerArgs.find(args => args[0] === 'up'),
		}, {
			sandboxSupported: true,
			up: ['up', '--log-level', 'debug', '--workspace-folder', '/workspace', '--config', '/workspace/.devcontainer/devcontainer.json', '--override-config', '/sandbox/devcontainer.json', '--mount', devContainerServerCacheMount],
		});
	});

	test('reads configuration once per sandbox startup for cache mounts and the real override', async () => {
		const directory = await mkdtemp(join(process.cwd(), '.build', 'dev-container-shared-config-'));
		const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, {}, false, [], new Set(), tmpdir()));
		try {
			const configPath = join(directory, 'devcontainer.json');
			service.useRealSandboxConfiguration = true;
			for (const cacheMountConfigured of [false, true]) {
				service.cacheMountConfigured = cacheMountConfigured;
				const configuration = { image: 'test-image', remoteEnv: { STARTUP: String(cacheMountConfigured) } };
				await writeFile(configPath, JSON.stringify(configuration));
				service.sandboxConfigurationOutput = JSON.stringify({
					configuration: { ...configuration, configFilePath: URI.file(configPath).toJSON() },
					mergedConfiguration: { mounts: cacheMountConfigured ? [{ target: '/vscode' }] : [] },
				});
				await service.connect({ connectionId: 'shared-config', workspaceFolder: '/workspace', name: 'Project', sandboxEnabled: true });
				const prepared = service.preparedSandboxConfiguration!;
				const override = JSON.parse(await readFile(prepared.args[3], 'utf8'));
				assert.deepStrictEqual(override.remoteEnv, configuration.remoteEnv);
				assert.ok(override.runArgs.includes('seccomp=unconfined'));
				await service.disconnect('shared-config');
			}
			assert.deepStrictEqual(service.devContainerArgs.filter(args => args[0] === 'read-configuration'), [
				['read-configuration', '--log-level', 'debug', '--workspace-folder', '/workspace', '--include-merged-configuration'],
				['read-configuration', '--log-level', 'debug', '--workspace-folder', '/workspace', '--include-merged-configuration'],
			]);
		} finally {
			service.dispose();
			await rm(directory, { recursive: true, force: true });
		}
	});

	test('stops sandbox preparation when the connection is cancelled while the launch environment resolves', async () => {
		const directory = await mkdtemp(join(process.cwd(), '.build', 'dev-container-cancelled-prepare-'));
		const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, {}, false, [], new Set(), directory));
		try {
			const configPath = join(directory, 'devcontainer.json');
			await writeFile(configPath, JSON.stringify({ image: 'test-image' }));
			service.useRealSandboxConfiguration = true;
			service.sandboxConfigurationOutput = JSON.stringify({
				configuration: { image: 'test-image', configFilePath: URI.file(configPath).toJSON() },
				mergedConfiguration: { mounts: [] },
			});
			const gate = new DeferredPromise<void>();
			service.environmentGate = gate.p;
			const connecting = service.connect({ connectionId: 'cancelled-prepare', workspaceFolder: '/workspace', name: 'Project', sandboxEnabled: true });
			await service.environmentEntered.p;
			await service.disconnect('cancelled-prepare');
			gate.complete();
			await assert.rejects(connecting, CancellationError);
			const overrides = (await readdir(directory)).filter(name => name.startsWith('vscode-dev-container-sandbox-'));
			const written = (await Promise.all(overrides.map(name => readdir(join(directory, name)).catch(() => [])))).flat();
			assert.deepStrictEqual({
				prepared: service.preparedSandboxConfiguration,
				written,
				up: service.devContainerArgs.filter(args => args[0] === 'up').length,
			}, { prepared: undefined, written: [], up: 0 });
		} finally {
			service.dispose();
			await rm(directory, { recursive: true, force: true });
		}
	});

	for (const sandboxEnabled of [false, true]) {
		for (const failure of ['exit', 'throw'] as const) {
			test(`handles the shared configuration read failure without retrying (sandbox: ${sandboxEnabled}, failure: ${failure})`, async () => {
				const logService = new TestLogService();
				const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, {}, false, [], new Set(), tmpdir(), logService));
				service.useRealSandboxConfiguration = true;
				service.cacheMountConfigured = true;
				if (failure === 'exit') {
					service.configurationReadExitCode = 1;
				} else {
					service.configurationReadError = new Error('configuration read failed');
				}
				const connecting = service.connect({ connectionId: 'read-failure', workspaceFolder: '/workspace', name: 'Project', sandboxEnabled });
				if (sandboxEnabled) {
					await assert.rejects(connecting, /configuration read failed/);
				} else {
					await connecting;
					await service.disconnect('read-failure');
				}
				assert.deepStrictEqual({
					reads: service.devContainerArgs.filter(args => args[0] === 'read-configuration').length,
					up: service.devContainerArgs.filter(args => args[0] === 'up').length,
					warnings: logService.warnings.map(warning => warning.message),
				}, {
					reads: 1,
					up: sandboxEnabled ? 0 : 1,
					warnings: [
						'[DevContainerAgentHost] Cannot add optional shared server cache mount',
						...sandboxEnabled ? [] : ['[DevContainerAgentHost] Desktop has no product commit; falling back to non-pinned CLI install at ~/.vscode-server-oss/code-insiders.'],
					],
				});
			});
		}
	}

	test('cancels startup when the shared configuration read is cancelled', async () => {
		const logService = new TestLogService();
		const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, {}, false, [], new Set(), tmpdir(), logService));
		service.configurationReadError = new CancellationError();
		await assert.rejects(service.connect({ connectionId: 'cancelled-read', workspaceFolder: '/workspace', name: 'Project', sandboxEnabled: true }), CancellationError);
		assert.deepStrictEqual({
			commands: service.devContainerArgs.map(args => args[0]),
			warnings: logService.warnings,
		}, { commands: ['read-configuration'], warnings: [] });
	});

	for (const { platform, expectedPath } of [
		{ platform: 'linux', expectedPath: '/shell/bin' },
		{ platform: 'darwin', expectedPath: '/shell/bin:/usr/local/bin' },
		{ platform: 'win32', expectedPath: '/shell/bin' },
	] satisfies { platform: NodeJS.Platform; expectedPath: string }[]) {
		test(`prepares implicit Compose using the resolved launcher environment, not process.env or the workspace .env (${platform})`, async () => {
			const directory = await mkdtemp(join(process.cwd(), '.build', 'dev-container-sandbox-env-'));
			try {
				const configPath = join(directory, '.devcontainer', 'devcontainer.json');
				const overrideDirectory = join(directory, 'override');
				await mkdir(join(directory, '.devcontainer'));
				await mkdir(overrideDirectory);
				await writeFile(configPath, JSON.stringify({ dockerComposeFile: [], service: 'workspace' }));
				await writeFile(join(directory, 'shell-compose.yml'), 'version: "3.8"\nservices:\n  workspace:\n    image: test-image\n');
				await writeFile(join(directory, '.env'), 'COMPOSE_FILE=dotenv-compose.yml\n');
				const environment = { COMPOSE_FILE: 'shell-compose.yml', PATH: '/shell/bin' };
				const resolvedEnvironment = { ...environment, PATH: expectedPath };
				const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, environment, false));
				service.platform = platform;
				service.inheritedEnvironment = { COMPOSE_FILE: 'inherited-compose.yml' };
				service.sandboxConfigurationOutput = JSON.stringify({ configuration: { configFilePath: URI.file(configPath).toJSON(), service: 'workspace', dockerComposeFile: [] } });
				const prepared = await service.prepareRealSandboxConfiguration(directory, overrideDirectory);
				assert.deepStrictEqual({
					args: prepared.args,
					environment: prepared.environment,
					configuration: JSON.parse(await readFile(join(overrideDirectory, 'devcontainer.json'), 'utf8')),
				}, {
					args: ['--config', URI.file(configPath).fsPath, '--override-config', join(overrideDirectory, 'devcontainer.json')],
					environment: { ...resolvedEnvironment, COMPOSE_FILE: [join(directory, 'shell-compose.yml'), join(overrideDirectory, 'compose.json')].join(delimiter) },
					configuration: { dockerComposeFile: [], service: 'workspace' },
				});
				assert.deepStrictEqual(service.devContainerArgs, []);
				assert.deepStrictEqual(await service.resolveDevContainerEnvironment(), resolvedEnvironment);
			} finally {
				await rm(directory, { recursive: true, force: true });
			}
		});
	}

	test('keeps the implicit Compose environment scoped to sandbox startup, exec and relay', async () => {
		const directory = await mkdtemp(join(process.cwd(), '.build', 'dev-container-sandbox-launch-'));
		const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, {}, false, [], new Set(), directory));
		try {
			const environment = { COMPOSE_FILE: ['/workspace/compose.yml', '/sandbox/compose.json'].join(delimiter) };
			service.sandboxEnvironment = environment;
			await service.connect({ connectionId: 'sandbox', workspaceFolder: '/workspace', name: 'Project', sandboxEnabled: true });
			assert.strictEqual(service.devContainerEnvironments[service.devContainerArgs.findIndex(args => args[0] === 'up')], environment);
			assert.strictEqual(service.execEnvironment, environment);
			assert.strictEqual(service.relayEnvironment, environment);
			const sandboxSelector = ['--workspace-folder', '/workspace', '--config', '/workspace/.devcontainer/devcontainer.json', '--override-config', '/sandbox/devcontainer.json', '--container-id', 'container-id'];
			assert.deepStrictEqual({ shell: service.shellSelectors, relay: service.relaySelector }, { shell: [sandboxSelector], relay: sandboxSelector });

			await service.createDevContainerExec('sandbox', '/workspace', CancellationToken.None, environment)('printf test');
			assert.strictEqual(service.devContainerEnvironments.at(-1), environment);
			service.sandboxConfigurationPrepared = false;
			await service.connect({ connectionId: 'unsandboxed', workspaceFolder: '/workspace', name: 'Project' });
			assert.strictEqual(service.devContainerEnvironments[service.devContainerArgs.findLastIndex(args => args[0] === 'up')], undefined);
			assert.strictEqual(service.execEnvironment, undefined);
			assert.strictEqual(service.relayEnvironment, undefined);
		} finally {
			service.dispose();
			await rm(directory, { recursive: true, force: true });
		}
	});

	test('continues connecting when up reuses a container without sandbox options and reports unsupported status', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, process.env, true, [], new Set(), tmpdir()));
		const observed: boolean[] = [];
		store.add(service.onDidChangeSandboxSupport(event => observed.push(event.supported)));
		const result = await service.connect({ connectionId: 'sandbox', workspaceFolder: '/workspace', name: 'Project', sandboxEnabled: true });
		await service.relaySend('sandbox', 'session request');
		assert.deepStrictEqual({
			observed, support: result.sandboxSupported, relayStarted: service.relayCommand !== undefined,
			overrideRequested: service.sandboxConfigurationPrepared, sent: service.relay.sent,
		}, {
			observed: [false], support: false, relayStarted: true,
			overrideRequested: true, sent: ['session request'],
		});
	});

	test('partitions the shared cache by container libc and configures it before running the CLI', async () => {
		for (const [libc, platform] of [['', 'linux-x64'], ['musl', 'alpine-x64']]) {
			const service = store.add(new TestDevContainerAgentHostMainService(libc));
			await service.connect({ connectionId: platform, workspaceFolder: '/workspace', name: 'Project' });
			const cacheCommandIndex = service.execCommands.findIndex(command => command.includes('ln -sT'));
			assert.ok(cacheCommandIndex !== -1 && cacheCommandIndex < service.execCommands.findIndex(command => command.includes('agent endpoints')));
			assert.ok(service.execCommands[cacheCommandIndex].includes(`/vscode/vscode-server-oss/cli/servers/${platform}`));
			assert.ok(service.localCommands.some(command => command.command === 'docker' && command.args.slice(0, 4).join(' ') === 'exec --user root container-id'));
		}
	});

	test('keeps the existing CLI cache with a visible warning when sharing is unavailable', async () => {
		for (const reason of ['missing mount', 'existing private cache']) {
			const log = new TestLogService();
			const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, process.env, true, [], new Set(), '/tmp', log));
			if (reason === 'missing mount') {
				service.containerMounts = [];
			} else {
				service.cacheSetupError = new Error('Preserving existing private server cache');
			}
			const output: string[] = [];
			store.add(service.onDidOutput(event => output.push(event.data)));
			await service.connect({ connectionId: reason, workspaceFolder: '/workspace', name: 'Project' });
			assert.deepStrictEqual({
				connected: service.relayCommand !== undefined,
				warned: log.warnings.some(warning => warning.message.includes('Shared server cache unavailable')),
				output: output.some(line => line.includes('keeping the existing CLI cache')),
			}, { connected: true, warned: true, output: true });
		}
	});

	test('does not add a duplicate cache mount when the container configuration supplies it', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		service.cacheMountConfigured = true;
		await service.connect({ connectionId: 'configured-mount', workspaceFolder: '/workspace', name: 'Project' });
		assert.deepStrictEqual(service.devContainerArgs.filter(args => args[0] === 'up'), [['up', '--log-level', 'debug', '--workspace-folder', '/workspace']]);
	});

	test('keeps user state on its volume and runs lifecycle commands after linking it', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		service.sandboxConfigurationOutput = JSON.stringify({ configuration: { configFilePath: { scheme: 'file', path: '/workspace/.devcontainer/devcontainer.json' } }, mergedConfiguration: { mounts: [] } });
		const stateVolume = `vscode-state-project-${'0'.repeat(12)}`;
		service.containerMounts = [...service.containerMounts, { Type: 'volume', Source: '/volumes/state', Destination: '/workspaces', Name: stateVolume }];
		service.linkStateResult = { stdout: 'vscode-state:step:folders\nvscode-state:folder:moved\nvscode-state:skip:mounted\n', code: 0 };
		const reports: IDevContainerAgentHostUserStateReport[] = [];
		store.add(service.onDidReportUserState(report => reports.push(report)));
		await service.connect({ connectionId: 'state', workspaceFolder: '/workspace', name: 'Project', persistUserState: true });
		const [mountFlag, mount, ...rest] = service.userStateUpArgs ?? [];
		const createdVolume = service.dockerCommands.find(args => args[0] === 'volume' && args[1] === 'create')?.at(-1);
		const link = service.localCommands.find(command => command.args[2] === 'root' && !!command.args.at(-1)?.includes('link_state'));
		assert.deepStrictEqual({
			mountFlag, rest,
			mount: /^type=volume,source=(vscode-state-workspace-[0-9a-v]{12}),target=\/workspaces,external=true$/.exec(mount ?? '')?.[1] === createdVolume,
			link: link && [link.args.slice(0, 4), link.args.at(-1)?.includes(`home='/home/node'`), link.args.at(-1)?.includes(`volume='/workspaces'`)],
			linkedBeforeLifecycle: service.linkedBeforeLifecycle,
			lifecycle: service.devContainerArgs.filter(args => args[0] === 'run-user-commands'),
			connected: service.relayCommand !== undefined,
			reports,
		}, {
			mountFlag: '--mount', rest: ['--skip-post-create'],
			mount: true,
			link: [['exec', '--user', 'root', 'container-id'], true, true],
			linkedBeforeLifecycle: true,
			lifecycle: [['run-user-commands', '--log-level', 'debug', '--workspace-folder', '/workspace', '--container-id', 'container-id']],
			connected: true,
			reports: [
				{ connectionId: 'state', stage: 'mount', outcome: 'added', target: 'workspaces' },
				{ connectionId: 'state', stage: 'up', outcome: 'succeeded', lifecycleInUp: false },
				{ connectionId: 'state', stage: 'link', outcome: 'linked', target: 'workspaces', restoredFolders: 0, movedFolders: 1, createdFolders: 0, existingFolders: 0, skippedFolders: 1, skipReasons: 'mounted' },
				{ connectionId: 'state', stage: 'userCommands', outcome: 'succeeded' },
			],
		});
	});

	test('reads HOME through the Dev Containers CLI only when remoteEnv sets it', async () => {
		const run = async (remoteEnv: object | undefined) => {
			const service = store.add(new TestDevContainerAgentHostMainService());
			service.sandboxConfigurationOutput = JSON.stringify({ configuration: {}, mergedConfiguration: { mounts: [], remoteEnv } });
			service.containerMounts = [...service.containerMounts, { Type: 'volume', Source: '/volumes/state', Destination: '/workspaces', Name: `vscode-state-project-${'0'.repeat(12)}` }];
			service.linkStateResult = { stdout: 'vscode-state:step:folders\n', code: 0 };
			await service.connect({ connectionId: 'home', workspaceFolder: '/workspace', name: 'Project', persistUserState: true });
			const link = service.localCommands.find(command => command.args[2] === 'root' && !!command.args.at(-1)?.includes('link_state'));
			return {
				cli: service.devContainerArgs.filter(args => args[0] === 'exec').map(args => args.slice(0, -1)),
				docker: service.localCommands.filter(command => command.args[2] === 'node').length,
				home: /^home=(.*)$/m.exec(link?.args.at(-1) ?? '')?.[1],
			};
		};
		assert.deepStrictEqual([await run({ HOME: '/custom/home' }), await run({ PATH: '/bin' })], [
			{ cli: [['exec', '--log-level', 'debug', '--workspace-folder', '/workspace', '--container-id', 'container-id', '/bin/sh', '-c']], docker: 0, home: `'/custom/home'` },
			{ cli: [], docker: 1, home: `'/home/node'` },
		]);
	});

	test('does not add the user state mount to an existing container', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		service.sandboxConfigurationOutput = JSON.stringify({ configuration: { configFilePath: { scheme: 'file', path: '/workspace/.devcontainer/devcontainer.json' } }, mergedConfiguration: { mounts: [] } });
		service.existingContainerStates = ['exited'];
		const reports: IDevContainerAgentHostUserStateReport[] = [];
		store.add(service.onDidReportUserState(report => reports.push(report)));
		await service.connect({ connectionId: 'existing', workspaceFolder: '/workspace', name: 'Project', persistUserState: true });
		assert.deepStrictEqual({
			upArgs: service.userStateUpArgs,
			volumeCreated: service.dockerCommands.some(args => args[0] === 'volume' && args[1] === 'create'),
			reports: reports.map(({ stage, outcome }) => `${stage}:${outcome}`),
		}, { upArgs: ['--skip-post-create'], volumeCreated: false, reports: ['mount:existingContainer', 'up:succeeded', 'link:noMount', 'userCommands:succeeded'] });
	});

	test('does not add the user state mount to a Compose container that the CLI reuses by its project and service', async () => {
		const run = async (container?: { project: string; state: string }, composeConfigExitCode = 0) => {
			const service = store.add(new TestDevContainerAgentHostMainService());
			service.sandboxConfigurationOutput = JSON.stringify({ configuration: { configFilePath: { scheme: 'file', path: '/workspace/.devcontainer/devcontainer.json' }, dockerComposeFile: 'compose.yml', service: 'app' }, mergedConfiguration: { mounts: [] } });
			service.composeConfigOutput = 'name: project\nservices:\n  app:\n    image: image\n';
			service.composeConfigExitCode = composeConfigExitCode;
			service.composeContainers = container ? [{ ...container, service: 'app' }] : [];
			// Compose containers do not get the server cache mount.
			service.cacheMountConfigured = true;
			// Links state when the container already has a state volume, e.g., from an earlier connection.
			service.containerMounts = [...service.containerMounts, { Type: 'volume', Source: '/volumes/state', Destination: '/.vscode-volume', Name: `vscode-state-project-${'0'.repeat(12)}` }];
			service.linkStateResult = { stdout: 'vscode-state:step:folders\n', code: 0 };
			const reports: IDevContainerAgentHostUserStateReport[] = [];
			store.add(service.onDidReportUserState(report => reports.push(report)));
			await service.connect({ connectionId: 'compose', workspaceFolder: '/workspace', name: 'Project', persistUserState: true });
			const link = service.localCommands.find(command => command.args[2] === 'root' && !!command.args.at(-1)?.includes('link_state'));
			return {
				mount: `${reports[0]?.outcome}:${reports[0]?.reason}`,
				mounted: service.userStateUpArgs?.[0] === '--mount',
				composeConfig: service.dockerCommands.filter(args => args[0] === 'compose').map(args => [args[0], basename(args[2]), ...args.slice(3)]),
				composeConfigCwds: service.composeConfigCwds,
				keepExisting: /^keep_existing=(.*)$/m.exec(link?.args.at(-1) ?? '')?.[1],
			};
		};
		const config = [['compose', 'compose.yml', '--profile', '*', 'config']];
		assert.deepStrictEqual({
			none: await run(),
			otherProject: await run({ project: 'other', state: 'running' }),
			exited: await run({ project: 'project', state: 'exited' }),
			running: await run({ project: 'project', state: 'running' }),
			// E.g., before `initializeCommand` creates an env file, which `up` runs first.
			configFails: await run({ project: 'project', state: 'running' }, 1),
		}, {
			none: { mount: 'added:undefined', mounted: true, composeConfig: [], composeConfigCwds: [], keepExisting: '' },
			otherProject: { mount: 'added:undefined', mounted: true, composeConfig: config, composeConfigCwds: ['/workspace'], keepExisting: '' },
			exited: { mount: 'existingContainer:undefined', mounted: false, composeConfig: config, composeConfigCwds: ['/workspace'], keepExisting: '' },
			running: { mount: 'existingContainer:undefined', mounted: false, composeConfig: config, composeConfigCwds: ['/workspace'], keepExisting: '1' },
			configFails: { mount: 'added:composeContainer', mounted: true, composeConfig: config, composeConfigCwds: ['/workspace'], keepExisting: '' },
		});
	});

	test('keeps existing user state folders when the container was already running', async () => {
		const run = async (states: readonly string[], persistUserState = true) => {
			const service = store.add(new TestDevContainerAgentHostMainService());
			service.sandboxConfigurationOutput = JSON.stringify({ configuration: { configFilePath: { scheme: 'file', path: '/workspace/.devcontainer/devcontainer.json' } }, mergedConfiguration: { mounts: [] } });
			service.existingContainerStates = states;
			service.containerMounts = [...service.containerMounts, { Type: 'volume', Source: '/volumes/state', Destination: '/workspaces', Name: `vscode-state-project-${'0'.repeat(12)}` }];
			service.linkStateResult = { stdout: 'vscode-state:step:folders\n', code: 0 };
			await service.connect({ connectionId: 'running', workspaceFolder: '/workspace', name: 'Project', persistUserState });
			const link = service.localCommands.find(command => command.args[2] === 'root' && !!command.args.at(-1)?.includes('link_state'));
			return /^keep_existing=(.*)$/m.exec(link?.args.at(-1) ?? '')?.[1];
		};
		assert.deepStrictEqual({
			new: await run([]),
			exited: await run(['exited', 'created']),
			running: await run(['exited', 'running']),
			paused: await run(['Paused']),
			settingOff: await run(['exited'], false),
		}, { new: '', exited: '', running: '1', paused: '1', settingOff: '1' });
	});

	test('reuses its state volume and rejects a volume of another dev container with the same name', async () => {
		const configuration = JSON.stringify({ configuration: { configFilePath: { scheme: 'file', path: '/workspace/.devcontainer/devcontainer.json' } }, mergedConfiguration: { mounts: [] } });
		const run = async (volumes: Map<string, Record<string, string>>) => {
			const service = store.add(new TestDevContainerAgentHostMainService());
			service.sandboxConfigurationOutput = configuration;
			volumes.forEach((labels, name) => service.volumes.set(name, labels));
			const reports: Omit<IDevContainerAgentHostUserStateReport, 'connectionId'>[] = [];
			store.add(service.onDidReportUserState(({ connectionId: _, ...report }) => reports.push(report)));
			await service.connect({ connectionId: 'state', workspaceFolder: '/workspace', name: 'Project', persistUserState: true });
			return { service, created: service.dockerCommands.some(args => args[0] === 'volume' && args[1] === 'create'), mount: service.userStateUpArgs?.[1], report: reports[0] };
		};
		const first = await run(new Map());
		const [[name, labels]] = first.service.volumes;
		const localFolder = labels['vscode.dev-container-state.label.devcontainer.local_folder'];
		const reused = await run(new Map([[name, labels]]));
		const other = await run(new Map([[name, { ...labels, 'vscode.dev-container-state.id': 'other' }]]));
		assert.deepStrictEqual({
			name: /^vscode-state-workspace-[0-9a-v]{12}$/.test(name),
			labels: Object.keys(labels),
			localFolder: /[\\/]workspace$/.test(localFolder),
			reused: { created: reused.created, mount: reused.mount === first.mount, report: reused.report },
			other: { created: other.created, mount: other.mount, report: other.report },
		}, {
			name: true,
			labels: ['vscode.dev-container-state.id', 'vscode.dev-container-state.label.devcontainer.local_folder', 'vscode.dev-container-state.label.devcontainer.config_file'],
			localFolder: true,
			reused: { created: false, mount: true, report: { stage: 'mount', outcome: 'added', target: 'workspaces' } },
			other: { created: false, mount: undefined, report: { stage: 'mount', outcome: 'failed', reason: 'volume', target: 'workspaces', errorMessage: 'Docker volume vscode-state-<name> is not the state volume of this dev container' } },
		});
	});

	test('reports user state failures for telemetry', async () => {
		const configuration = JSON.stringify({ configuration: { configFilePath: { scheme: 'file', path: '/workspace/.devcontainer/devcontainer.json' } }, mergedConfiguration: { mounts: [] } });
		const stateMount = { Type: 'volume', Source: '/volumes/state', Destination: '/workspaces', Name: `vscode-state-project-${'0'.repeat(12)}` };
		const scenarios: { name: string; setup: (service: TestDevContainerAgentHostMainService) => void }[] = [
			{ name: 'config', setup: service => service.sandboxConfigurationOutput = JSON.stringify({ configuration: { configFilePath: { scheme: 'file', path: '/workspace/.devcontainer/devcontainer.json' }, mounts: ['source=data,target=/workspaces,type=volume', 'source=other,target=/.vscode-volume,type=volume'] }, mergedConfiguration: { mounts: [] } }) },
			{ name: 'configUnreadable', setup: service => { service.configurationReadExitCode = 1; service.cacheMountConfigured = true; } },
			{ name: 'volume', setup: service => service.volumeCreateExitCode = 1 },
			{ name: 'upRun', setup: service => service.failDevContainerUp = true },
			{ name: 'upExitCode', setup: service => service.upExitCode = 1 },
			{ name: 'inspect', setup: service => service.containerMountsError = new Error('inspect failed') },
			{
				name: 'script', setup: service => {
					service.containerMounts = [...service.containerMounts, stateMount];
					service.containerHostConfig = { CapDrop: ['ALL'], CapAdd: ['DAC_OVERRIDE', 'FOWNER'], Privileged: false, UsernsMode: '', ReadonlyRootfs: false, Runtime: 'runc' };
					service.linkStateResult = { stdout: 'vscode-state:step:capabilities\nvscode-state:uid:root\nvscode-state:capEff:000000000000000a\nvscode-state:step:volume\nvscode-state:step:stateFolder\nvscode-state:stateOwner:user\nvscode-state:step:statePath\n', stderr: `mkdir: cannot create directory '/home/node/.cache': Permission denied\n`, code: 1 };
				}
			},
			{ name: 'homeNotFound', setup: service => { service.containerMounts = [...service.containerMounts, stateMount]; service.linkStateResult = { stdout: 'vscode-state:step:home\nvscode-state:noHome\n', code: 0 }; } },
			{ name: 'missingCapabilities', setup: service => { service.containerMounts = [...service.containerMounts, stateMount]; service.linkStateResult = { stdout: 'vscode-state:step:capabilities\nvscode-state:uid:root\nvscode-state:capEff:00000000a80425fa\nvscode-state:missing:CAP_CHOWN\nvscode-state:skipped:missingCapabilities\n', code: 0 }; } },
			{ name: 'homeCapabilities', setup: service => { service.containerMounts = [...service.containerMounts, stateMount]; service.linkStateResult = { stdout: 'vscode-state:step:capabilities\nvscode-state:uid:root\nvscode-state:capEff:00000000a80425f9\nvscode-state:step:home\nvscode-state:missing:CAP_DAC_OVERRIDE\nvscode-state:missing:CAP_DAC_READ_SEARCH\nvscode-state:skipped:missingCapabilities\n', code: 0 }; } },
			{ name: 'readOnlyRootfs', setup: service => { service.containerMounts = [...service.containerMounts, stateMount]; service.linkStateResult = { stdout: 'vscode-state:step:rootfs\nvscode-state:skipped:readOnlyRootfs\n', code: 0 }; } },
			{ name: 'untrustedState', setup: service => { service.containerMounts = [...service.containerMounts, stateMount]; service.linkStateResult = { stdout: 'vscode-state:step:stateFolder\nvscode-state:stateOwner:root\nvscode-state:volumeOwner:other\nvscode-state:skipped:untrustedState\n', code: 0 }; } },
			{ name: 'userCommands', setup: service => { service.containerMounts = [...service.containerMounts, stateMount]; service.userCommandsExitCode = 1; } },
		];
		const results: Record<string, { connected: boolean; reports: Omit<IDevContainerAgentHostUserStateReport, 'connectionId'>[] }> = {};
		for (const { name, setup } of scenarios) {
			const service = store.add(new TestDevContainerAgentHostMainService());
			service.sandboxConfigurationOutput = configuration;
			setup(service);
			const reports: Omit<IDevContainerAgentHostUserStateReport, 'connectionId'>[] = [];
			store.add(service.onDidReportUserState(({ connectionId: _, ...report }) => reports.push(report)));
			const connected = await service.connect({ connectionId: name, workspaceFolder: '/workspace', name: 'Project', persistUserState: true }).then(() => true, () => false);
			results[name] = { connected, reports };
		}
		const progress = { restoredFolders: 0, movedFolders: 0, createdFolders: 0, existingFolders: 0, skippedFolders: 0, skipReasons: '' };
		const added = { stage: 'mount', outcome: 'added', target: 'workspaces' } as const;
		const up = { stage: 'up', outcome: 'succeeded', lifecycleInUp: false } as const;
		const succeeded = { stage: 'userCommands', outcome: 'succeeded' } as const;
		assert.deepStrictEqual(results, {
			config: { connected: true, reports: [{ stage: 'mount', outcome: 'failed', reason: 'config', target: undefined, errorMessage: 'Both /workspaces and /.vscode-volume may already be mounted' }, up, { stage: 'link', outcome: 'noMount' }, succeeded] },
			configUnreadable: { connected: true, reports: [{ stage: 'mount', outcome: 'skipped', reason: 'configUnreadable' }, up, { stage: 'link', outcome: 'noMount' }, succeeded] },
			volume: { connected: true, reports: [{ stage: 'mount', outcome: 'failed', reason: 'volume', target: 'workspaces', errorMessage: 'Cannot create Docker volume vscode-state-<name> (exit 1): volume create failed' }, up, { stage: 'link', outcome: 'noMount' }, succeeded] },
			upRun: { connected: false, reports: [added, { stage: 'up', outcome: 'failed', reason: 'run', errorCause: 'noResult', lifecycleInUp: false, errorMessage: 'devcontainer up failed' }] },
			upExitCode: { connected: false, reports: [added, { stage: 'up', outcome: 'failed', reason: 'exitCode', exitCode: 1, errorCause: 'mount', lifecycleInUp: false, errorMessage: 'An error occurred setting up the container.\nCommand failed: docker run <args>\nError response from daemon: invalid mount config.' }] },
			inspect: { connected: true, reports: [added, up, { stage: 'link', outcome: 'failed', reason: 'inspect', step: undefined, exitCode: undefined, target: undefined, errorMessage: 'inspect failed' }, succeeded] },
			script: { connected: true, reports: [added, up, { stage: 'link', outcome: 'failed', reason: 'script', step: 'statePath', exitCode: 1, target: 'workspaces', ...progress, scriptUser: 'root', capChown: false, capDacOverride: true, capDacReadSearch: false, capFowner: true, stateOwner: 'user', capDropChown: true, privileged: false, usernsMode: false, readonlyRootfs: false, runtime: 'runc', errorMessage: `Cannot link user state (exit 1): mkdir: cannot create directory '~/.cache': Permission denied` }, succeeded] },
			homeNotFound: { connected: true, reports: [added, up, { stage: 'link', outcome: 'homeNotFound', target: 'workspaces', ...progress }, succeeded] },
			missingCapabilities: { connected: true, reports: [added, up, { stage: 'link', outcome: 'missingCapabilities', step: 'capabilities', target: 'workspaces', ...progress, scriptUser: 'root', capChown: false, capDacOverride: true, capDacReadSearch: false, capFowner: true }, succeeded] },
			homeCapabilities: { connected: true, reports: [added, up, { stage: 'link', outcome: 'missingCapabilities', step: 'home', target: 'workspaces', ...progress, scriptUser: 'root', capChown: true, capDacOverride: false, capDacReadSearch: false, capFowner: true }, succeeded] },
			readOnlyRootfs: { connected: true, reports: [added, up, { stage: 'link', outcome: 'readOnlyRootfs', step: 'rootfs', target: 'workspaces', ...progress }, succeeded] },
			untrustedState: { connected: true, reports: [added, up, { stage: 'link', outcome: 'untrustedState', step: 'stateFolder', target: 'workspaces', ...progress, stateOwner: 'root', volumeOwner: 'other' }, succeeded] },
			userCommands: { connected: false, reports: [added, up, { stage: 'link', outcome: 'linked', target: 'workspaces', ...progress }, { stage: 'userCommands', outcome: 'failed', reason: 'exitCode', exitCode: 1, errorCause: 'lifecycle', errorMessage: 'postCreateCommand from devcontainer.json failed.\nnpm ERR! Your cache folder contains root-owned files: ~/.npm, run: sudo chown -R <user> ~/.npm' }] },
		});
	});

	test('reports only the fixed outcome and cause of up with the setting off', async () => {
		const scenarios: { name: string; setup: (service: TestDevContainerAgentHostMainService) => void }[] = [
			{ name: 'succeeded', setup: () => { } },
			{ name: 'run', setup: service => service.failDevContainerUp = true },
			{ name: 'exitCode', setup: service => service.upExitCode = 1 },
			{ name: 'lifecycle', setup: service => { service.upExitCode = 1; service.upErrorDescription = 'postCreateCommand from devcontainer.json failed.'; } },
		];
		const results: Record<string, Omit<IDevContainerAgentHostUserStateReport, 'connectionId'>[]> = {};
		for (const { name, setup } of scenarios) {
			const service = store.add(new TestDevContainerAgentHostMainService());
			setup(service);
			const reports: Omit<IDevContainerAgentHostUserStateReport, 'connectionId'>[] = [];
			store.add(service.onDidReportUserState(({ connectionId: _, ...report }) => reports.push(report)));
			await service.connect({ connectionId: name, workspaceFolder: '/workspace', name: 'Project' }).catch(() => { });
			results[name] = reports;
		}
		assert.deepStrictEqual(results, {
			succeeded: [{ stage: 'up', outcome: 'succeeded', lifecycleInUp: true }],
			run: [{ stage: 'up', outcome: 'failed', reason: 'run', errorCause: 'noResult', lifecycleInUp: true }],
			exitCode: [{ stage: 'up', outcome: 'failed', reason: 'exitCode', exitCode: 1, errorCause: 'mount', lifecycleInUp: true }],
			lifecycle: [{ stage: 'up', outcome: 'failed', reason: 'exitCode', exitCode: 1, errorCause: 'lifecycle', lifecycleInUp: true }],
		});
	});

	test('reports the error result of a failed CLI command instead of the raw result', async () => {
		const scenarios: { name: string; persistUserState?: boolean; setup: (service: TestDevContainerAgentHostMainService) => void }[] = [
			{ name: 'up', setup: service => { service.upExitCode = 1; service.upErrorDescription = 'postCreateCommand from devcontainer.json failed.'; service.upErrorMessage = 'Command failed: /bin/sh -c exit 7'; } },
			{ name: 'userCommands', persistUserState: true, setup: service => { service.userCommandsExitCode = 1; } },
			{ name: 'malformed', setup: service => { service.upExitCode = 1; service.upErrorDescription = undefined; service.upErrorMessage = undefined; } },
		];
		const results: Record<string, string> = {};
		for (const { name, persistUserState, setup } of scenarios) {
			const service = store.add(new TestDevContainerAgentHostMainService());
			service.sandboxConfigurationOutput = JSON.stringify({ configuration: { configFilePath: { scheme: 'file', path: '/workspace/.devcontainer/devcontainer.json' } }, mergedConfiguration: { mounts: [] } });
			setup(service);
			results[name] = await service.connect({ connectionId: name, workspaceFolder: '/workspace', name: 'Project', persistUserState }).then(() => 'connected', (error: Error) => error.message);
		}
		assert.deepStrictEqual(results, {
			up: 'postCreateCommand from devcontainer.json failed. Command failed: /bin/sh -c exit 7',
			userCommands: 'postCreateCommand from devcontainer.json failed. npm ERR! Your cache folder contains root-owned files: /home/node/.npm, run: sudo chown -R node /home/node/.npm',
			malformed: 'Dev Container CLI returned an invalid result: {"outcome":"error"}',
		});
	});

	test('links user state of a container with a state volume when the setting is off', async () => {
		const stateMount = { Type: 'volume', Source: '/volumes/state', Destination: '/workspaces', Name: `vscode-state-project-${'0'.repeat(12)}` };
		const scenarios: { name: string; setup: (service: TestDevContainerAgentHostMainService) => void }[] = [
			{ name: 'stateMount', setup: service => { service.containerMounts = [...service.containerMounts, stateMount]; service.linkStateResult = { stdout: 'vscode-state:step:folders\nvscode-state:folder:moved\n', code: 0 }; } },
			{ name: 'noMount', setup: () => { } },
			{ name: 'inspect', setup: service => service.containerMountsError = new Error('inspect failed') },
		];
		const results: Record<string, { connected: boolean; linked: boolean; lifecycle: boolean; reports: string[] }> = {};
		for (const { name, setup } of scenarios) {
			const service = store.add(new TestDevContainerAgentHostMainService());
			setup(service);
			const reports: string[] = [];
			store.add(service.onDidReportUserState(({ stage, outcome }) => reports.push(`${stage}:${outcome}`)));
			const connected = await service.connect({ connectionId: name, workspaceFolder: '/workspace', name: 'Project' }).then(() => true, () => false);
			results[name] = {
				connected,
				linked: service.localCommands.some(command => command.args[2] === 'root' && !!command.args.at(-1)?.includes('link_state')),
				lifecycle: service.devContainerArgs.some(args => args[0] === 'run-user-commands'),
				reports,
			};
		}
		assert.deepStrictEqual(results, {
			stateMount: { connected: true, linked: true, lifecycle: false, reports: ['up:succeeded', 'link:linked'] },
			noMount: { connected: true, linked: false, lifecycle: false, reports: ['up:succeeded'] },
			inspect: { connected: true, linked: false, lifecycle: false, reports: ['up:succeeded'] },
		});
	});

	test('reports the stage and cause of failed connections', async () => {
		const relayChildError = (error: Error): Promise<IDevContainerRelay> => {
			const child = new NodeEventEmitter();
			const connecting = waitForDevContainerRelayConnection(new NodeEventEmitter(), child, CancellationToken.None);
			child.emit('error', error);
			return connecting.then(() => { throw new Error('Unexpectedly connected'); });
		};
		const scenarios: { name: string; persistUserState?: boolean; setup: (service: TestDevContainerAgentHostMainService) => void | Promise<void> }[] = [
			{ name: 'connected', setup: () => { } },
			{ name: 'up', setup: service => { service.upExitCode = 1; } },
			{ name: 'upConfig', setup: service => { service.upExitCode = 1; service.upErrorDescription = 'Dev container config (/workspace/.devcontainer/devcontainer.json) not found.'; service.upErrorMessage = undefined; } },
			{ name: 'upWithState', persistUserState: true, setup: service => { service.failDevContainerUp = true; } },
			{ name: 'userCommands', persistUserState: true, setup: service => { service.userCommandsExitCode = 1; } },
			{ name: 'agentHostStart', setup: service => { service.unameM = 'sparc64'; } },
			{ name: 'connect', setup: service => { service.relayResult = Promise.reject(new Error('relay failed')); } },
			{ name: 'relaySpawn', setup: service => { service.relayResult = relayChildError(Object.assign(new Error('spawn /usr/bin/node EAGAIN'), { code: 'EAGAIN', syscall: 'spawn /usr/bin/node' })); } },
			{ name: 'relayError', setup: service => { service.relayResult = relayChildError(new Error('relay process failed')); } },
			{ name: 'timeout', setup: service => { service.relayResult = Promise.reject(new Error('Timed out waiting for Dev Container relay to connect after 30s')); } },
			{
				name: 'stopped', setup: async service => {
					await service.connect({ connectionId: 'initial', workspaceFolder: '/workspace', name: 'Project' });
					await service.stopContainer('/workspace');
				}
			},
		];
		const results: Record<string, { failures: string[]; up: string[] }> = {};
		for (const { name, persistUserState, setup } of scenarios) {
			const service = store.add(new TestDevContainerAgentHostMainService());
			service.sandboxConfigurationOutput = JSON.stringify({ configuration: { configFilePath: { scheme: 'file', path: '/workspace/.devcontainer/devcontainer.json' } }, mergedConfiguration: { mounts: [] } });
			await setup(service);
			const failures: string[] = [];
			const up: string[] = [];
			store.add(service.onDidFailConnect(failure => failures.push(`${failure.connectionId}:${failure.stage}:${failure.cause}${failure.configCause ? `:${failure.configCause}` : ''}`)));
			store.add(service.onDidReportUserState(report => report.stage === 'up' && up.push(`${report.outcome}:${report.errorCause}`)));
			await service.connect({ connectionId: name, workspaceFolder: '/workspace', name: 'Project', persistUserState }).catch(() => { });
			results[name] = { failures, up };
		}
		assert.deepStrictEqual(results, {
			connected: { failures: [], up: ['succeeded:undefined'] },
			up: { failures: ['up:up:mount'], up: ['failed:mount'] },
			upConfig: { failures: ['upConfig:up:config:configNotFound'], up: ['failed:config'] },
			upWithState: { failures: ['upWithState:up:other'], up: ['failed:noResult'] },
			userCommands: { failures: ['userCommands:userCommands:lifecycle'], up: ['succeeded:undefined'] },
			agentHostStart: { failures: ['agentHostStart:agentHostStart:unsupportedPlatform'], up: ['succeeded:undefined'] },
			connect: { failures: ['connect:connect:other'], up: ['succeeded:undefined'] },
			relaySpawn: { failures: ['relaySpawn:connect:spawn'], up: ['succeeded:undefined'] },
			relayError: { failures: ['relayError:connect:relayError'], up: ['succeeded:undefined'] },
			timeout: { failures: ['timeout:timeout:timeout'], up: ['succeeded:undefined'] },
			stopped: { failures: ['stopped:readConfig:stopped'], up: [] },
		});
	});

	test('reports state volume failures of samples and environments as mount failures', async () => {
		const results: Record<string, { stages: string[]; mount: string[] }> = {};
		for (const source of ['sample', 'environment'] as const) {
			const service = store.add(new class extends TestDevContainerAgentHostMainService {
				protected override async _prepareSample(connectionId: string): Promise<IPreparedDevContainerSample> {
					this._reportPreparedUserStateMount(connectionId, new Error('docker volume create failed'));
					throw new Error('docker volume create failed');
				}

				protected override async _prepareEnvironment(connectionId: string): Promise<IPreparedDevContainerEnvironment> {
					this._reportPreparedUserStateMount(connectionId, new Error('docker volume create failed'));
					throw new Error('docker volume create failed');
				}
			}());
			const stages: string[] = [];
			const mount: string[] = [];
			store.add(service.onDidFailConnect(failure => stages.push(failure.stage)));
			store.add(service.onDidReportUserState(report => report.stage === 'mount' && mount.push(`${report.outcome}:${report.reason}`)));
			await assert.rejects(service.connect(source === 'sample'
				? { connectionId: source, sampleId: 'node', name: 'Node Sample', persistUserState: true }
				: { connectionId: source, environmentId: 'environment', image: devContainerEnvironmentImage, name: 'Dev Container', persistUserState: true }), /docker volume create failed/);
			results[source] = { stages, mount };
		}
		assert.deepStrictEqual(results, {
			sample: { stages: ['mount'], mount: ['failed:volume'] },
			environment: { stages: ['mount'], mount: ['failed:volume'] },
		});
	});

	test('caches bootstrap CLIs for each libc even when the server cache remains private', async () => {
		for (const [libc, platform] of [['', 'linux-x64'], ['musl', 'alpine-x64']]) {
			const service = store.add(new TestDevContainerAgentHostMainService(libc, true, undefined, process.env, true, [], new Set(), '/tmp', new NullLogService(), 'a'.repeat(40)));
			service.cacheSetupError = new Error('Preserving existing private server cache');
			await service.connect({ connectionId: platform, workspaceFolder: '/workspace', name: 'Project' });
			const cacheCommand = service.execCommands.find(command => command.includes('flock 9'));
			assert.deepStrictEqual({
				path: cacheCommand?.includes(`/vscode/vscode-server-oss/cli/bin/${platform}`),
				copies: cacheCommand?.includes('cp "$entry/$archive" "$private_tmp/$archive"'),
				privateDownloads: service.execCommands.filter(command => command.includes('curl') && !command.includes('flock 9')).length,
			}, { path: true, copies: true, privateDownloads: 0 });
		}
	});

	test('failure to prepare the CLI cache does not disable the shared server cache', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService('', true, undefined, process.env, true, [], new Set(), '/tmp', new NullLogService(), 'a'.repeat(40)));
		service.cliCacheSetupError = new Error('Read-only CLI cache');
		const output: string[] = [];
		store.add(service.onDidOutput(event => output.push(event.data)));
		await service.connect({ connectionId: 'private-cli', workspaceFolder: '/workspace', name: 'Project' });
		assert.deepStrictEqual({
			sharedServer: output.some(line => line.includes('Using shared server cache')),
			warning: output.some(line => line.includes('Read-only CLI cache')),
			cacheCommands: service.execCommands.filter(command => command.includes('flock 9')).length,
			privateDownloads: service.execCommands.filter(command => command.includes('curl')).length,
		}, { sharedServer: true, warning: true, cacheCommands: 0, privateDownloads: 1 });
	});

	test('installs the CLI downloaded outside a container that cannot download it', async () => {
		const results: Record<string, unknown> = {};
		for (const [label, hostCliArchive] of [['downloaded', VSBuffer.fromString('archive')], ['failed', undefined]] as const) {
			const service = store.add(new TestDevContainerAgentHostMainService('', true, undefined, process.env, true, [], new Set(), '/tmp', new NullLogService(), 'a'.repeat(40)));
			service.containerCliDownloadFails = true;
			service.hostCliArchive = hostCliArchive;
			const failures: string[] = [];
			store.add(service.onDidFailConnect(failure => failures.push(`${failure.stage}:${failure.cause}:${failure.cliInstallStep}`)));
			const connected = await service.connect({ connectionId: label, workspaceFolder: '/workspace', name: 'Project' }).then(() => true, () => false);
			results[label] = {
				connected,
				failures,
				hostDownloads: service.hostCliDownloads,
				uploads: service.devContainerArgs.flatMap((args, index) => args[0] === 'exec' && args.at(-1)?.startsWith('cat > ') ? [{ command: args.at(-1)?.replace(/\.cli-install-[0-9a-f-]{36}/, '.cli-install-<id>'), input: service.devContainerInputs[index] }] : []),
				extracted: service.execCommands.some(command => !command.includes('flock 9') && command.includes('tar xzf')),
			};
		}
		const url = `https://update.code.visualstudio.com/commit:${'a'.repeat(40)}/cli-linux-x64/insider`;
		assert.deepStrictEqual(results, {
			downloaded: { connected: true, failures: [], hostDownloads: [url], uploads: [{ command: 'cat > ~/.vscode-server-oss/.cli-install-<id>/archive.tar.gz', input: 'archive' }], extracted: true },
			failed: { connected: false, failures: ['agentHostStart:cliInstall:localDownload'], hostDownloads: [url], uploads: [], extracted: false },
		});
	});

	test('starts an Agent Host that forwards what its clients offer, unless the CLI cannot', async () => {
		const commit = 'a'.repeat(40);
		const version = (minor: number) => `code-insiders 1.${minor}.0 (commit ${'0'.repeat(40)})`;
		const rejectsFlag = (command: string) => command.endsWith(' --client-forwarding') ? { code: 2, stderr: 'error: unexpected argument \'--client-forwarding\' found\n' } : undefined;
		const results: Record<string, unknown> = {};
		for (const { label, commit: productCommit, fallbackCliVersion, startFailure } of [
			{ label: 'own CLI', commit },
			{ label: 'dev build' },
			{ label: '1.148 fallback', commit, fallbackCliVersion: version(148) },
			{ label: '1.149 fallback', commit, fallbackCliVersion: version(149) },
			{ label: '1.149 fallback without the flag', commit, fallbackCliVersion: version(149), startFailure: rejectsFlag },
		]) {
			const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, process.env, true, [], new Set(), '/tmp', new NullLogService(), productCommit));
			service.fallbackCliVersion = fallbackCliVersion;
			service.startFailure = startFailure;
			service.endpoints = [{ ...service.endpoints[0], quality: 'stable' }];
			await service.connect({ connectionId: label, workspaceFolder: '/workspace', name: 'Project Dev Container' });
			results[label] = {
				spawned: service.separateExecs.map(({ command }) => ({ flag: command.endsWith(' --client-forwarding'), variable: command.includes(AgentHostClientForwardingEnvVar) })),
				relaysTo: service.relayCommand?.match(/ agent relay '(?<instance>[^']+)'/)?.groups?.instance,
			};
		}
		assert.deepStrictEqual(results, {
			'own CLI': { spawned: [{ flag: true, variable: false }], relaysTo: 'spawned-instance' },
			'dev build': { spawned: [{ flag: true, variable: false }], relaysTo: 'spawned-instance' },
			'1.148 fallback': { spawned: [{ flag: false, variable: false }], relaysTo: 'spawned-instance' },
			'1.149 fallback': { spawned: [{ flag: true, variable: false }], relaysTo: 'spawned-instance' },
			'1.149 fallback without the flag': { spawned: [{ flag: true, variable: false }, { flag: false, variable: false }], relaysTo: 'spawned-instance' },
		});
	});

	test('stops waiting for the Agent Host to register as soon as its start command fails', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		service.endpoints = [{ ...service.endpoints[0], quality: 'stable' }];
		service.startFailure = () => ({ code: 1, stderr: 'error: No space left on device\n' });
		const failures: string[] = [];
		store.add(service.onDidFailConnect(failure => failures.push(`${failure.stage}:${failure.cause}`)));
		await assert.rejects(service.connect({ connectionId: 'failing', workspaceFolder: '/workspace', name: 'Project' }), /exit code 1\): error: No space left on device$/);
		assert.deepStrictEqual({ failures, starts: service.separateExecs.length }, { failures: ['agentHostStart:agentHostExit'], starts: 1 });
	});

	test('adds the exact bind-mounted repository root to Git safe.directory only when host-owned', async () => {
		const configured = store.add(new TestDevContainerAgentHostMainService());
		configured.remoteWorkspaceFolder = '/workspaces/project/folder';
		configured.gitRootFolder = '/workspaces/project';
		configured.gitRootReportedAsDubiousOwnership = true;
		configured.containerMounts = [{ Type: 'bind', Source: '/host/workspace', Destination: '/workspaces' }];
		await configured.connect({
			connectionId: 'configured',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		});

		const unowned = store.add(new TestDevContainerAgentHostMainService());
		unowned.gitRootFolder = '/workspaces/project';
		unowned.containerMounts = configured.containerMounts;
		unowned.hostDirectoryOwnedByCurrentUser = false;
		await unowned.connect({
			connectionId: 'unowned',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		});

		const outsideMount = store.add(new TestDevContainerAgentHostMainService());
		outsideMount.gitRootFolder = '/other/project';
		outsideMount.containerMounts = configured.containerMounts;
		await outsideMount.connect({
			connectionId: 'outside-mount',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		});

		assert.deepStrictEqual({
			configuredHostDirectories: configured.checkedHostDirectories,
			configuredCommands: configured.execCommands.filter(command => command.includes('safe.directory')),
			unownedHostDirectories: unowned.checkedHostDirectories,
			unownedCommands: unowned.execCommands.filter(command => command.includes('safe.directory')),
			outsideMountHostDirectories: outsideMount.checkedHostDirectories,
			outsideMountCommands: outsideMount.execCommands.filter(command => command.includes('safe.directory')),
		}, {
			configuredHostDirectories: [join('/host/workspace', 'project')],
			configuredCommands: [
				'git config --global --get-all safe.directory',
				'git config --global --add safe.directory \'/workspaces/project\'',
			],
			unownedHostDirectories: [join('/host/workspace', 'project')],
			unownedCommands: [],
			outsideMountHostDirectories: [],
			outsideMountCommands: [],
		});
	});

	test('logs the safe.directory configuration duration on success and failure', async () => {
		const successLog = new TestLogService();
		const successful = store.add(new TestDevContainerAgentHostMainService('', false, undefined, process.env, true, [], new Set(), '/tmp', successLog));
		await successful.connect({
			connectionId: 'successful',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		});

		const failureLog = new TestLogService();
		const failed = store.add(new TestDevContainerAgentHostMainService('', false, undefined, process.env, true, [], new Set(), '/tmp', failureLog));
		failed.gitRootFolder = '/workspaces/project';
		failed.gitRootReportedAsDubiousOwnership = true;
		failed.containerMountsError = new Error('Mount inspection failed');
		await failed.connect({
			connectionId: 'failed',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		});

		const normalizeDuration = (message: string) => message.replace(/\d+ms/, '<duration>');
		const warning = failureLog.warnings.find(entry => entry.message.includes('Git safe.directory'));
		assert.deepStrictEqual({
			info: successLog.infoMessages.filter(message => message.includes('Git safe.directory configuration completed')).map(normalizeDuration),
			warning: warning && normalizeDuration(warning.message),
			error: warning?.args[0] instanceof Error ? warning.args[0].message : undefined,
		}, {
			info: ['[DevContainerAgentHost] Git safe.directory configuration completed in <duration>'],
			warning: '[DevContainerAgentHost] Failed to configure Git safe.directory after <duration>',
			error: 'Mount inspection failed',
		});
	});

	test('runs startup commands in one shell for the started container and starts the Agent Host separately', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		service.endpointPollsBeforeAvailable = 1;
		await service.connect({
			connectionId: 'connection',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		});

		const selector = ['--workspace-folder', '/workspace', '--container-id', 'container-id'];
		assert.deepStrictEqual({
			shellSelectors: service.shellSelectors,
			separateExecs: service.separateExecs.map(({ selector, command }) => ({ selector, startsAgentHost: command.startsWith(`${VSCODE_REMOTE_CONTAINERS_SESSION_ENV}=`) })),
			relaySelector: service.relaySelector,
			shellDisposedBeforeRelay: service.shellDisposedBeforeRelay,
		}, {
			shellSelectors: [selector],
			separateExecs: [{ selector, startsAgentHost: true }],
			relaySelector: selector,
			shellDisposedBeforeRelay: true,
		});
	});

	test('closes the startup shell when startup fails', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		service.unameM = 'sparc64';
		await assert.rejects(service.connect({ connectionId: 'connection', workspaceFolder: '/workspace', name: 'Project Dev Container' }), /Unsupported Dev Container platform: Linux sparc64/);
		assert.deepStrictEqual({ shellDisposed: service.shellDisposed, relayStarted: service.relayCommand !== undefined }, { shellDisposed: true, relayStarted: false });
	});

	(isWindows ? test.skip : test)('runs commands through one container shell launched for the started container', async () => {
		const spawned: (readonly string[])[] = [];
		const children: ChildProcessWithoutNullStreams[] = [];
		const output: string[] = [];
		const service = store.add(new class extends TestDevContainerAgentHostMainService {
			protected override _spawnDevContainer(args: readonly string[]): ChildProcessWithoutNullStreams {
				spawned.push(args);
				const child = spawn('/bin/sh', ['-c', 'echo "CLI log" >&2; exec /bin/sh']);
				children.push(child);
				return child;
			}
		}());
		store.add(service.onDidOutput(event => output.push(event.data)));
		const shell = await service.startDevContainerShell('connection', ['--workspace-folder', '/workspace', '--container-id', 'container-id'], CancellationToken.None);
		try {
			const results = await Promise.all([
				shell.exec('printf "%s" "$PPID"'),
				shell.exec('printf "%s" "$PPID"; echo warning >&2'),
				shell.exec('exit 4', { ignoreExitCode: true }),
				shell.exec('cat'),
			]);
			await assert.rejects(shell.exec('echo failed >&2; exit 5'), /Dev Container command failed \(exit 5\): echo failed >&2; exit 5\nstderr: failed/);
			assert.deepStrictEqual({
				spawned,
				results,
				output: output.slice(0, 2),
			}, {
				spawned: [['exec', '--log-level', 'debug', '--workspace-folder', '/workspace', '--container-id', 'container-id', '/bin/sh']],
				results: [
					{ stdout: String(children[0].pid), stderr: '', code: 0 },
					{ stdout: String(children[0].pid), stderr: 'warning\n', code: 0 },
					{ stdout: '', stderr: '', code: 4 },
					{ stdout: '', stderr: '', code: 0 },
				],
				output: [
					'$ devcontainer "exec" "--log-level" "debug" "--workspace-folder" "/workspace" "--container-id" "container-id" "/bin/sh"\n',
					'CLI log\n',
				],
			});
		} finally {
			shell.dispose();
		}
	});

	test('runs Dev Container exec commands with debug logging', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		const exec = service.createDevContainerExec('connection', '/workspace', CancellationToken.None);

		await exec('printf test');

		assert.deepStrictEqual(service.devContainerArgs, [[
			'exec',
			'--log-level',
			'debug',
			'--workspace-folder',
			'/workspace',
			'/bin/sh',
			'-c',
			'printf test',
		]]);
	});

	test('looks up the folder container of a WSLc connection with WSLc', async () => {
		const run = async (config: { readonly persistUserState?: boolean; readonly requireRunning?: boolean }) => {
			const service = store.add(new TestDevContainerAgentHostMainService());
			service.engineExecutables = { docker: 'docker', wslc: 'C:\\WSL\\wslc.exe' };
			service.sandboxConfigurationOutput = JSON.stringify({ configuration: { configFilePath: URI.file('/workspace/.devcontainer/devcontainer.json').toJSON() }, mergedConfiguration: { mounts: [] } });
			service.existingContainerStates = config.requireRunning ? ['running'] : [];
			service.expectExistingContainer = !!config.requireRunning;
			await service.connect({ connectionId: 'wslc', workspaceFolder: '/workspace', name: 'Project Dev Container', engine: 'wslc', ...config });
			return service.dockerCommands.flatMap((args, i) => args[0] === 'ps' || args[0] === 'volume' ? [`${service.dockerEngines[i]} ${args.slice(0, 2).join(' ')}`] : []);
		};
		assert.deepStrictEqual({
			userState: await run({ persistUserState: true }),
			requireRunning: await run({ requireRunning: true }),
		}, {
			userState: ['wslc ps -a', 'wslc volume ls', 'wslc volume create'],
			requireRunning: ['wslc ps -a'],
		});
	});

	test('runs a WSLc Dev Container and its lifecycle with WSLc, without nested sandboxing', async () => {
		const service = store.add(new class extends TestDevContainerAgentHostMainService {
			readonly cliDockerPaths: string[] = [];
			protected override async _runDevContainer(connectionId: string, args: readonly string[], token: CancellationToken, environment?: NodeJS.ProcessEnv) {
				this.cliDockerPaths.push(`${args[0]} ${(await this._getDevContainerDockerCli(connectionId)).path}`);
				return super._runDevContainer(connectionId, args, token, environment);
			}
		}());
		service.engineExecutables = { docker: 'docker', wslc: 'C:\\WSL\\wslc.exe' };
		service.sandboxSupported = true;
		const output: string[] = [];
		store.add(service.onDidOutput(event => output.push(event.data)));
		const result = await service.connect({ connectionId: 'wslc', workspaceFolder: '/workspace', name: 'Project Dev Container', engine: 'wslc', sandboxEnabled: true });
		await service.stopContainer('/workspace');
		assert.deepStrictEqual({
			cliDockerPaths: service.cliDockerPaths,
			dockerCommands: service.dockerCommands.map((args, i) => `${service.dockerEngines[i]} ${args[0]}`),
			engineExecs: service.localCommands.filter(command => command.args[0] === 'exec').map(command => `${command.command} ${command.args.slice(0, 3).join(' ')}`),
			sandboxPrepared: service.sandboxConfigurationPrepared,
			sandboxSupported: result.sandboxSupported,
			sharesClientNetwork: result.sharesClientNetwork,
			sandboxNotice: output.some(text => text.includes('Sandboxing is not supported in WSL containers')),
		}, {
			// The Dev Containers CLI runs WSLc, see `_spawnDevContainer`.
			cliDockerPaths: ['read-configuration C:\\WSL\\wslc.exe', 'up C:\\WSL\\wslc.exe'],
			// The container is checked for other sessions and stopped with WSLc.
			dockerCommands: ['wslc exec', 'wslc stop'],
			// The shared server cache is prepared with WSLc.
			engineExecs: ['wslc exec --user root'],
			sandboxPrepared: false,
			sandboxSupported: false,
			sharesClientNetwork: true,
			sandboxNotice: true,
		});
	});

	test('checks whether WSLc works after a WSLc connection fails for an unknown reason', async () => {
		const sessionNotFound = 'Session not found: \'wslc-cli-user\'\r\nError code: WSLC_E_SESSION_NOT_FOUND\r\nIf this error was unexpected, please consider searching for existing issues or filing a new issue at https://github.com/microsoft/WSL/issues.\r\n';
		const run = async (engine: DevContainerEngine, check: { stdout: string; stderr: string; code: number }) => {
			const checks: string[] = [];
			const service = store.add(new class extends TestDevContainerAgentHostMainService {
				protected override _runDocker(args: readonly string[], token?: CancellationToken, engine: DevContainerEngine = 'docker') {
					if (args[0] === 'ps' && args[1] === '--quiet') {
						checks.push(`${engine} ${args.join(' ')}`);
						return Promise.resolve(check);
					}
					return super._runDocker(args, token, engine);
				}
			}());
			service.engineExecutables = { docker: 'docker', wslc: 'C:\\WSL\\wslc.exe' };
			service.failDevContainerUp = true;
			const failures: string[] = [];
			const output: string[] = [];
			store.add(service.onDidFailConnect(failure => failures.push(`${failure.stage}:${failure.cause}:${failure.engineErrorCode}`)));
			store.add(service.onDidOutput(event => event.data.startsWith('WSL containers') && output.push(event.data)));
			await assert.rejects(service.connect({ connectionId: engine, workspaceFolder: '/workspace', name: 'Project', engine }), /devcontainer up failed/);
			return { checks, failures, output };
		};
		assert.deepStrictEqual({
			notWorking: await run('wslc', { stdout: '', stderr: sessionNotFound, code: 1 }),
			withoutCode: await run('wslc', { stdout: '', stderr: 'Catastrophic failure\r\n', code: 1 }),
			working: await run('wslc', { stdout: '', stderr: '', code: 0 }),
			docker: await run('docker', { stdout: '', stderr: '', code: 0 }),
		}, {
			notWorking: { checks: ['wslc ps --quiet'], failures: ['up:daemon:WSLC_E_SESSION_NOT_FOUND'], output: [`WSL containers (wslc) are not working (exit 1): ${sessionNotFound.trim()}\n`] },
			withoutCode: { checks: ['wslc ps --quiet'], failures: ['up:daemon:unknown'], output: ['WSL containers (wslc) are not working (exit 1): Catastrophic failure\n'] },
			working: { checks: ['wslc ps --quiet'], failures: ['up:other:undefined'], output: [] },
			docker: { checks: [], failures: ['up:other:undefined'], output: [] },
		});
	});

	test('runs an Apple container Dev Container through the Docker CLI wrapper after starting Apple\'s services, without nested sandboxing or the shared server cache', async () => {
		const service = store.add(new class extends TestDevContainerAgentHostMainService {
			readonly cliDockerPaths: string[] = [];
			readonly appleCommands: string[] = [];
			protected override async _runDevContainer(connectionId: string, args: readonly string[], token: CancellationToken, environment?: NodeJS.ProcessEnv) {
				this.cliDockerPaths.push(`${args[0]} ${basename((await this._getDevContainerDockerCli(connectionId)).path)}`);
				return super._runDevContainer(connectionId, args, token, environment);
			}
			protected override _runLocalCommand(command: string, args: readonly string[]): Promise<{ stdout: string; stderr: string; code: number }> {
				if (command === '/usr/local/bin/container') {
					this.appleCommands.push(args.join(' '));
					// The services are not running until they are started.
					return Promise.resolve({ stdout: '', stderr: '', code: args[1] === 'status' && this.appleCommands.length === 1 ? 1 : 0 });
				}
				return super._runLocalCommand(command, args);
			}
		}());
		service.engineExecutables = { docker: 'docker', appleContainer: '/usr/local/bin/container' };
		service.sandboxSupported = true;
		service.sharesServerCache = false;
		const output: string[] = [];
		store.add(service.onDidOutput(event => output.push(event.data)));
		const result = await service.connect({ connectionId: 'apple', workspaceFolder: '/workspace', name: 'Project Dev Container', engine: 'appleContainer', sandboxEnabled: true });
		await service.stopContainer('/workspace');
		await service.connect({ connectionId: 'reconnect', workspaceFolder: '/workspace', name: 'Project Dev Container', engine: 'appleContainer', resume: true });
		assert.deepStrictEqual({
			engines: await service.getEngines(),
			cliDockerPaths: [...new Set(service.cliDockerPaths)],
			appleCommands: service.appleCommands,
			dockerEngines: [...new Set(service.dockerEngines)],
			serverCacheMounts: service.devContainerArgs.filter(args => args[0] === 'up' && args.some(arg => arg.includes('source=vscode,target=/vscode'))).length,
			sharedCacheExecs: service.localCommands.filter(command => command.args[0] === 'exec').length,
			sandboxPrepared: service.sandboxConfigurationPrepared,
			sandboxSupported: result.sandboxSupported,
			sharesClientNetwork: result.sharesClientNetwork,
			sandboxNotice: output.some(text => text.includes('Sandboxing is not supported in Apple containers')),
		}, {
			engines: { available: ['docker', 'appleContainer'] },
			// The Dev Containers CLI runs the wrapper, see `_spawnDevContainer`.
			cliDockerPaths: ['read-configuration containerWrapper.sh', 'up containerWrapper.sh'],
			// Each connection checks the services, and the first one starts them.
			appleCommands: ['system status', 'system start --enable-kernel-install', 'system status'],
			// The launcher's own commands run with the wrapper too.
			dockerEngines: ['appleContainer'],
			serverCacheMounts: 0,
			sharedCacheExecs: 0,
			sandboxPrepared: false,
			sandboxSupported: false,
			sharesClientNetwork: true,
			sandboxNotice: true,
		});
	});

	(isWindows ? test.skip : test)('runs the Apple container CLI that the host found in the container shell and other Dev Containers CLI processes', async () => {
		const spawned: string[] = [];
		const service = store.add(new class extends TestDevContainerAgentHostMainService {
			protected override _getConnectionEngine(): DevContainerEngine {
				return 'appleContainer';
			}
			protected override _spawnDevContainer(args: readonly string[], _environment: NodeJS.ProcessEnv, dockerCli?: IDevContainerDockerCli): ChildProcessWithoutNullStreams {
				spawned.push(`${args[0]} ${basename(dockerCli?.path ?? 'docker')} ${dockerCli?.containerExecutable}`);
				return spawn('/bin/sh', ['-c', 'exit 0']);
			}
		}());
		// Not on the `PATH`, see the variable of `getContainerWrapperEnvironment`.
		service.engineExecutables = { docker: 'docker', appleContainer: '/opt/container/bin/container' };
		(await service.startDevContainerShell('apple', ['--workspace-folder', '/workspace'], CancellationToken.None)).dispose();
		await service.runDevContainerCli('apple', ['up', '--workspace-folder', '/workspace']);
		assert.deepStrictEqual(spawned, [
			'exec containerWrapper.sh /opt/container/bin/container',
			'up containerWrapper.sh /opt/container/bin/container',
		]);
	});

	test('lets connections wait for a start of Apple container\'s services in progress, which makes its API available before it installed the kernel', async () => {
		const startBegan = new DeferredPromise<void>();
		const finishStart = new DeferredPromise<void>();
		const service = store.add(new class extends TestDevContainerAgentHostMainService {
			readonly events: string[] = [];
			private _started = false;
			protected override async _runDevContainer(connectionId: string, args: readonly string[], token: CancellationToken, environment?: NodeJS.ProcessEnv) {
				this.events.push(`${connectionId} ${args[0]}`);
				// Connections to different folders run at the same time; the test service runs the Dev Containers CLI for /workspace.
				return super._runDevContainer(connectionId, args.map(arg => arg === '/second' ? '/workspace' : arg), token, environment);
			}
			protected override async _runLocalCommand(command: string, args: readonly string[]): Promise<{ stdout: string; stderr: string; code: number }> {
				if (command === '/usr/local/bin/container') {
					this.events.push(args.join(' '));
					if (args[1] === 'start') {
						this._started = true;
						startBegan.complete();
						await finishStart.p;
						this.events.push('started');
					}
					// The status succeeds as soon as the start began.
					return { stdout: '', stderr: '', code: args[1] === 'status' && !this._started ? 1 : 0 };
				}
				return super._runLocalCommand(command, args);
			}
		}());
		service.engineExecutables = { docker: 'docker', appleContainer: '/usr/local/bin/container' };
		service.sharesServerCache = false;
		const first = service.connect({ connectionId: 'first', workspaceFolder: '/workspace', name: 'First', engine: 'appleContainer' });
		await startBegan.p;
		const second = service.connect({ connectionId: 'second', workspaceFolder: '/second', name: 'Second', engine: 'appleContainer' });
		await timeout(10);
		finishStart.complete();
		await Promise.all([first, second]);
		// Neither connection checks the services again or runs the Dev Containers CLI before the start finished.
		assert.deepStrictEqual(service.events.slice(0, service.events.indexOf('started') + 1), ['system status', 'system start --enable-kernel-install', 'started']);
	});

	test('does not start Apple container\'s services for a folder container that must run, which cannot run while they are stopped', async () => {
		const service = store.add(new class extends TestDevContainerAgentHostMainService {
			readonly appleCommands: string[] = [];
			protected override _runLocalCommand(command: string, args: readonly string[]): Promise<{ stdout: string; stderr: string; code: number }> {
				if (command === '/usr/local/bin/container') {
					this.appleCommands.push(args.join(' '));
					return Promise.resolve({ stdout: '', stderr: 'Error: apiserver is not running and not registered with launchd\n', code: 1 });
				}
				return super._runLocalCommand(command, args);
			}
		}());
		service.engineExecutables = { docker: 'docker', appleContainer: '/usr/local/bin/container' };
		const result = await service.connect({ connectionId: 'apple', workspaceFolder: '/workspace', name: 'Project', engine: 'appleContainer', requireRunning: true }).then(() => 'connected', (error: Error) => error.message);
		assert.deepStrictEqual({ result, appleCommands: service.appleCommands, dockerCommands: service.dockerCommands }, {
			result: 'The Dev Container for \'Project\' is not running.',
			appleCommands: ['system status'],
			dockerCommands: [],
		});
	});

	test('launches Docker Desktop when Docker\'s daemon is not running and waits for it, as the Dev Containers extension does', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		type DockerResult = { stdout: string; stderr: string; code: number };
		const notRunning: DockerResult = { stdout: 'Client:\n Version: 28.3.2\n', stderr: 'Cannot connect to the Docker daemon at unix:///Users/me/.docker/run/docker.sock. Is the docker daemon running?\n', code: 1 };
		const running: DockerResult = { stdout: 'Server: Docker Engine - Community\n', stderr: '', code: 0 };
		const run = async (results: readonly DockerResult[], options: { readonly launch?: boolean; readonly installed?: boolean; readonly environment?: typeof process.env; readonly requireRunning?: boolean } = {}) => {
			const configurationService = new TestConfigurationService({ 'dev.containers.optimisticallyLaunchDocker': options.launch });
			const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, options.environment ?? {}, true, [], new Set(), '/tmp', new NullLogService(), undefined, configurationService));
			service.inheritedEnvironment = {};
			service.dockerDesktopInstalled = options.installed ?? true;
			service.dockerVersionResults.push(...results);
			const output: string[] = [];
			store.add(service.onDidOutput(event => output.push(event.data)));
			const result = await service.connect({ connectionId: 'docker', workspaceFolder: '/workspace', name: 'Project', requireRunning: options.requireRunning }).then(() => 'connected', (error: Error) => error.message);
			return { result, launches: service.dockerDesktopLaunches, checks: service.dockerVersionChecks, starting: output.includes('Starting Docker...\n') };
		};
		const daemonError = 'Docker returned an error. Make sure the Docker daemon is running.';
		assert.deepStrictEqual({
			running: await run([]),
			started: await run([notRunning, notRunning, running]),
			windowsPipeMissing: await run([{ stdout: '', stderr: 'error during connect: Get "http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.46/version": open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.\n', code: 1 }, running]),
			neverStarted: await run(Array(7).fill(notRunning)),
			launchDisabled: await run([notRunning], { launch: false }),
			notInstalled: await run([notRunning], { installed: false }),
			remote: await run([notRunning], { environment: { DOCKER_HOST: 'tcp://docker.example.com:2376' } }),
			permissionDenied: await run([{ stdout: '', stderr: 'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock: Get "http://%2Fvar%2Frun%2Fdocker.sock/v1.47/version": dial unix /var/run/docker.sock: connect: permission denied\n', code: 1 }]),
			sshPermissionDenied: await run([{ stdout: '', stderr: 'error during connect: Get "http://docker.example.com/v1.47/version": command [ssh -o ConnectTimeout=30 -- docker.example.com docker system dial-stdio] has exited with exit status 255, make sure the URL is valid, and Docker 18.09 or later is installed on the remote host: stderr=me@docker.example.com: Permission denied (publickey).\n', code: 1 }], { environment: { DOCKER_HOST: 'ssh://docker.example.com' } }),
			requireRunning: await run([notRunning], { requireRunning: true }),
		}, {
			running: { result: 'connected', launches: 0, checks: 1, starting: false },
			started: { result: 'connected', launches: 1, checks: 3, starting: true },
			windowsPipeMissing: { result: 'connected', launches: 1, checks: 2, starting: true },
			// The check runs once on connecting and once after each of six intervals.
			neverStarted: { result: daemonError, launches: 1, checks: 7, starting: true },
			launchDisabled: { result: daemonError, launches: 0, checks: 1, starting: false },
			notInstalled: { result: daemonError, launches: 0, checks: 1, starting: false },
			remote: { result: daemonError, launches: 0, checks: 1, starting: false },
			permissionDenied: { result: 'Current user does not have permission to run \'docker\'. Try adding the user to the \'docker\' group.', launches: 0, checks: 1, starting: false },
			sshPermissionDenied: { result: 'Cannot connect to Docker daemon using \'ssh\'. Make sure public/private keys are set up for connecting without keyboard interaction.', launches: 0, checks: 1, starting: false },
			// A connection without user action does not launch Docker Desktop.
			requireRunning: { result: 'The Dev Container for \'Project\' is not running.', launches: 0, checks: 1, starting: false },
		});
	}));

	test('lets connections wait for a launch of Docker Desktop in progress', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const service = store.add(new class extends TestDevContainerAgentHostMainService {
			protected override async _runDevContainer(connectionId: string, args: readonly string[], token: CancellationToken, environment?: NodeJS.ProcessEnv) {
				// Connections to different folders run at the same time; the test service runs the Dev Containers CLI for /workspace.
				return super._runDevContainer(connectionId, args.map(arg => arg === '/second' ? '/workspace' : arg), token, environment);
			}
		}('', false, undefined, {}));
		service.inheritedEnvironment = {};
		const notRunning = { stdout: '', stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n', code: 1 };
		service.dockerVersionResults.push(notRunning, notRunning, notRunning);
		await Promise.all([
			service.connect({ connectionId: 'first', workspaceFolder: '/workspace', name: 'First' }),
			service.connect({ connectionId: 'second', workspaceFolder: '/second', name: 'Second' }),
		]);
		// Each connection checks Docker once, and the launch checks it until it runs.
		assert.deepStrictEqual({ launches: service.dockerDesktopLaunches, checks: service.dockerVersionChecks }, { launches: 1, checks: 4 });
	}));

	test('does not launch Docker Desktop for a connection cancelled while checking whether it may', async () => {
		const checking = new DeferredPromise<void>();
		const installed = new DeferredPromise<boolean>();
		const service = store.add(new class extends TestDevContainerAgentHostMainService {
			protected override _isDockerDesktopInstalled(): Promise<boolean> {
				void checking.complete();
				return installed.p;
			}
		}('', false, undefined, {}));
		service.inheritedEnvironment = {};
		service.dockerVersionResults.push({ stdout: '', stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n', code: 1 });
		const connecting = service.connect({ connectionId: 'cancelled', workspaceFolder: '/workspace', name: 'Project' });
		await checking.p;
		await service.disconnect('cancelled');
		await installed.complete(true);
		await assert.rejects(connecting, CancellationError);
		assert.strictEqual(service.dockerDesktopLaunches, 0);
	});

	(process.platform === 'darwin' ? test : test.skip)('finds Apple\'s container CLI once it is installed, without a restart', async () => {
		const folder = await mkdtemp(join(tmpdir(), 'vscode-apple-container-cli-'));
		try {
			const executable = join(folder, 'container');
			const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, {}));
			service.engineExecutables = undefined;
			service.lookUpAppleContainer = true;
			// The variable leaves out the fallback to /usr/local/bin, which may have the test machine's CLI.
			service.inheritedEnvironment = { PATH: folder, VSCODE_CONTAINER_WRAPPER_CONTAINER_PATH: executable };
			service.platform = 'linux';
			const before = await service.getEngines();
			await writeFile(executable, '#!/bin/sh\n', { mode: 0o755 });
			assert.deepStrictEqual({ before, after: await service.getEngines() }, { before: { available: [] }, after: { available: ['appleContainer'] } });
		} finally {
			await rm(folder, { recursive: true, force: true });
		}
	});

	(process.platform === 'darwin' ? test : test.skip)('finds Apple\'s container CLI as the wrapper does, also at the path of its environment variable', async () => {
		const folder = await mkdtemp(join(tmpdir(), 'vscode-apple-container-cli-'));
		try {
			const executable = join(folder, 'apple-container');
			await writeFile(executable, '#!/bin/sh\n', { mode: 0o755 });
			const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, {}));
			service.engineExecutables = undefined;
			service.lookUpAppleContainer = true;
			// Neither Docker nor `container` is on the `PATH`, and the variable leaves out the fallback to /usr/local/bin. The
			// environment resolves as on Linux, without macOS's additions to the `PATH`, which may have the machine's Docker.
			service.inheritedEnvironment = { PATH: folder, VSCODE_CONTAINER_WRAPPER_CONTAINER_PATH: executable };
			service.platform = 'linux';
			assert.deepStrictEqual(await service.getEngines(), { available: ['appleContainer'] });
		} finally {
			await rm(folder, { recursive: true, force: true });
		}
	});

	test('reports the engine that has a source\'s container, so that its connections keep using it', async () => {
		// Labels of the configuration that `up --workspace-folder` selects when there is no `.devcontainer` folder.
		const idLabels = (folder: string, configFile = join(folder, '.devcontainer.json')) => getDefaultDevContainerIdLabels(process.platform, folder, configFile);
		const containers: Record<DevContainerEngine, readonly (readonly string[])[]> = {
			// Another configuration's container of the folder, which `up` does not reuse.
			docker: [idLabels('/workspace', join('/workspace', '.devcontainer', 'other', 'devcontainer.json'))],
			wslc: [idLabels('/workspace')],
			appleContainer: [],
		};
		const volumes: Record<DevContainerEngine, readonly (readonly string[])[]> = {
			docker: [],
			// A workspace's state volume outlives its removed container.
			wslc: [getDevContainerStateVolumeLabels(idLabels('/state-workspace')), ['vscode.agents.environment=environment']],
			appleContainer: [],
		};
		const service = store.add(new class extends TestDevContainerAgentHostMainService {
			protected override _runDocker(args: readonly string[], _token?: CancellationToken, engine: DevContainerEngine = 'docker') {
				const filters = args.flatMap((arg, i) => args[i - 1] === '--filter' ? [arg.replace(/^label=/, '')] : []);
				const found = (args[0] === 'ps' ? containers : volumes)[engine].some(labels => filters.every(filter => labels.includes(filter)));
				return Promise.resolve({ stdout: found ? 'found\n' : '', stderr: '', code: 0 });
			}
		}());
		const before = await service.getEngines('/workspace');
		service.engineExecutables = { wslc: 'C:\\WSL\\wslc.exe' };
		const wslcOnly = { workspace: await service.getEngines('/workspace'), otherWorkspace: await service.getEngines('/other-workspace') };
		service.engineExecutables = { docker: 'docker', wslc: 'C:\\WSL\\wslc.exe' };
		assert.deepStrictEqual({
			dockerOnly: before,
			// Clients that do not create new WSLc containers keep using an existing one.
			wslcOnly,
			available: await service.getEngines(),
			workspace: await service.getEngines('/workspace'),
			stateOnlyWorkspace: await service.getEngines('/state-workspace'),
			otherWorkspace: await service.getEngines('/other-workspace'),
			environment: await service.getEngines({ environmentId: 'environment' }),
			otherEnvironment: await service.getEngines({ environmentId: 'other' }),
			sample: await service.getEngines({ sampleId: 'node' }),
		}, {
			dockerOnly: { available: ['docker'] },
			wslcOnly: { workspace: { available: ['wslc'], existing: 'wslc' }, otherWorkspace: { available: ['wslc'] } },
			available: { available: ['docker', 'wslc'] },
			workspace: { available: ['docker', 'wslc'], existing: 'wslc' },
			stateOnlyWorkspace: { available: ['docker', 'wslc'], existing: 'wslc' },
			otherWorkspace: { available: ['docker', 'wslc'] },
			environment: { available: ['docker', 'wslc'], existing: 'wslc' },
			otherEnvironment: { available: ['docker', 'wslc'] },
			sample: { available: ['docker', 'wslc'] },
		});
	});

	test('removes an environment with the engine that has its volume, but not while another engine could not be checked', async () => {
		const service = store.add(new class extends TestDevContainerAgentHostMainService {
			protected override _runDocker(args: readonly string[], token?: CancellationToken, engine: DevContainerEngine = 'docker') {
				if (args[0] === 'volume' && args[1] === 'ls') {
					if (engine === 'docker') {
						// A Docker engine that is not running cannot tell whether it has the environment's volume.
						return Promise.resolve({ stdout: '', stderr: 'Cannot connect to the Docker daemon', code: 1 });
					}
					return Promise.resolve({ stdout: args.includes('label=vscode.agents.environment=environment') ? 'ubuntu\n' : '', stderr: '', code: 0 });
				}
				return super._runDocker(args, token, engine);
			}
		}());
		service.engineExecutables = { docker: 'docker', wslc: 'C:\\WSL\\wslc.exe' };
		await service.removeContainer({ environmentId: 'environment' });
		const unchecked = await service.removeContainer({ environmentId: 'other' }).then(() => 'removed', (error: Error) => error.message);
		assert.deepStrictEqual({
			removals: service.dockerCommands.flatMap((args, i) => args.includes('rm') ? [`${service.dockerEngines[i]} ${args.join(' ')}`] : []),
			unchecked,
		}, {
			removals: ['wslc volume rm ubuntu'],
			unchecked: 'Could not check the container engines for the environment\'s volume: docker volume ls failed (exit 1): Cannot connect to the Docker daemon',
		});
	});

	for (const failure of ['clone', 'lifecycle', 'cancellation'] as const) {
		test(`stops the sample container after ${failure} failure without removing its volume`, async () => {
			const cleanupCancellation: boolean[] = [];
			const service = store.add(new class extends TestDevContainerAgentHostMainService {
				protected override async _prepareSample(connectionId: string, _sample: DevContainerSample, _token: CancellationToken, onContainerStarted: (containerId: string) => void): Promise<IPreparedDevContainerSample> {
					onContainerStarted('sample-container');
					if (failure === 'cancellation') {
						await this.disconnect(connectionId);
						throw new CancellationError();
					}
					throw new Error(`${failure} failed`);
				}

				protected override _runDocker(args: readonly string[], token: CancellationToken = CancellationToken.None) {
					if (args[0] !== 'version') {
						cleanupCancellation.push(token.isCancellationRequested);
					}
					return super._runDocker(args);
				}
			}());
			await assert.rejects(service.connect({ connectionId: 'sample', sampleId: 'node', name: 'Node Sample' }), failure === 'cancellation' ? /Canceled/ : new RegExp(`${failure} failed`));
			assert.deepStrictEqual({
				operations: service.dockerCommands.map(command => command[0]),
				stopped: service.dockerCommands.at(-1),
				cleanupCancellation,
			}, {
				operations: ['exec', 'stop'],
				stopped: ['stop', 'sample-container'],
				cleanupCancellation: [false, false],
			});
		});
	}

	test('failed sample preparation does not stop containers used by other VS Code sessions', async () => {
		const service = store.add(new class extends TestDevContainerAgentHostMainService {
			protected override async _prepareSample(_connectionId: string, _sample: DevContainerSample, _token: CancellationToken, onContainerStarted: (containerId: string) => void): Promise<IPreparedDevContainerSample> {
				onContainerStarted('sample-container');
				throw new Error('Clone failed');
			}
		}());
		service.containerSessionIds = ['another-window'];
		await assert.rejects(service.connect({ connectionId: 'sample', sampleId: 'node', name: 'Node Sample' }), /Clone failed/);
		assert.deepStrictEqual(service.dockerCommands.map(command => command[0]), ['exec']);
	});

	test('reports cleanup errors without hiding the sample preparation failure', async () => {
		const output: string[] = [];
		const service = store.add(new class extends TestDevContainerAgentHostMainService {
			protected override async _prepareSample(_connectionId: string, _sample: DevContainerSample, _token: CancellationToken, onContainerStarted: (containerId: string) => void): Promise<IPreparedDevContainerSample> {
				onContainerStarted('sample-container');
				throw new Error('Clone failed');
			}

			protected override _runDocker(args: readonly string[]) {
				return args[0] === 'stop' ? Promise.resolve({ stdout: '', stderr: 'Docker unavailable', code: 1 }) : super._runDocker(args);
			}
		}());
		store.add(service.onDidOutput(event => output.push(event.data)));
		await assert.rejects(service.connect({ connectionId: 'sample', sampleId: 'node', name: 'Node Sample' }), /Clone failed/);
		assert.ok(output.some(message => message.includes('Failed to stop the sample container') && message.includes('Docker unavailable')));
	});

	test('runs the relay Dev Container exec command with debug logging', () => {
		assert.deepStrictEqual(
			getDevContainerExecArgs('/workspace', 'relay command'),
			['exec', '--log-level', 'debug', '--workspace-folder', '/workspace', '/bin/sh', '-c', 'relay command'],
		);
	});

	test('rejects when the relay process exits before the WebSocket opens', async () => {
		const webSocket = new NodeEventEmitter();
		const child = new NodeEventEmitter();
		const connecting = waitForDevContainerRelayConnection(webSocket, child, CancellationToken.None);

		child.emit('close', 1, null);

		await assert.rejects(connecting, /Dev Container relay process exited before connecting \(exit code 1\)/);
	});

	test('marks a newly spawned Agent Host with the VS Code session ID', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		service.endpoints = [{ ...service.endpoints[0], quality: 'stable' }];

		await service.connect({
			connectionId: 'connection',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		});

		assert.ok(service.execCommands.some(command =>
			command.startsWith(`${VSCODE_REMOTE_CONTAINERS_SESSION_ENV}=${shellEscape(NullTelemetryService.sessionId)} `)
		));
		assert.ok(service.relayCommand?.includes(`agent relay ${shellEscape('spawned-instance')}`));
	});

	test('closing the relays of an environment that another client deletes tells their clients', async () => {
		const service = store.add(new class extends TestDevContainerAgentHostMainService {
			protected override async _prepareEnvironment(_connectionId: string, source: IDevContainerEnvironmentSource, _token: CancellationToken, onContainerStarted: (containerId: string) => void): Promise<IPreparedDevContainerEnvironment> {
				onContainerStarted('container');
				return { containerId: 'container', remoteWorkspaceFolder: `/workspaces/${source.environmentId}`, cliArgs: [] };
			}
		}());
		const closed: string[] = [];
		store.add(service.onDidRelayClose(connectionId => closed.push(connectionId)));
		await service.connect({ connectionId: 'other-window', name: 'Dev Container', environmentId: 'environment', image: devContainerEnvironmentImage });
		await service.removeContainer({ environmentId: 'environment' });
		assert.deepStrictEqual({ closed, relayDisposed: service.relay.disposed }, { closed: ['other-window'], relayDisposed: true });
	});

	test('stops and removes the container after disconnecting its relay', async () => {
		const log = new TestLogService();
		const service = store.add(new TestDevContainerAgentHostMainService('', false, undefined, process.env, true, [], new Set(), '/tmp', log));
		await service.connect({
			connectionId: 'connection',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		});

		await service.stopContainer('/workspace');
		await assert.rejects(service.connect({
			connectionId: 'automatic-reconnect',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		}), /is stopped/);
		await service.connect({
			connectionId: 'explicit-resume',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
			resume: true,
		});
		await service.removeContainer('/workspace');

		const workspaceKey = extUriBiasedIgnorePathCase.getComparisonKey(URI.file('/workspace'));
		assert.deepStrictEqual({
			relayDisposed: service.relay.disposed,
			dockerOperations: service.dockerCommands.map(command => command[0]),
			sessionChecksUseMarker: service.dockerCommands
				.filter(command => command[0] === 'exec')
				.every(command => command.at(-1)?.includes(VSCODE_REMOTE_CONTAINERS_SESSION_ENV)),
			lifecycleLogs: log.infoMessages.filter(message => / container (stop|removal) /.test(message)),
		}, {
			relayDisposed: true,
			dockerOperations: ['context', 'exec', 'stop', 'context', 'exec', 'rm'],
			sessionChecksUseMarker: true,
			lifecycleLogs: [
				`[DevContainerAgentHost] Requesting container stop for ${workspaceKey} (container container-id, docker).`,
				`[DevContainerAgentHost] Completed container stop for ${workspaceKey} (container container-id).`,
				`[DevContainerAgentHost] Requesting container removal for ${workspaceKey} (container container-id, docker).`,
				`[DevContainerAgentHost] Completed container removal for ${workspaceKey} (container container-id).`,
			],
		});
	});

	test('does not stop or remove a container used by another VS Code session', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		service.containerSessionIds.push('other-session');
		await service.connect({
			connectionId: 'connection',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		});

		const stopped = await service.stopContainer('/workspace');
		const removed = await service.removeContainer('/workspace');
		await service.connect({ connectionId: 'automatic-reconnect', workspaceFolder: '/workspace', name: 'Project Dev Container' });

		assert.deepStrictEqual({
			stopped,
			removed,
			dockerCommands: service.dockerCommands.map(command => command[0]),
		}, {
			stopped: false,
			removed: false,
			dockerCommands: ['context', 'exec', 'exec', 'context'],
		});
	});

	(isLinux ? test.skip : test)('shares lifecycle state between case variants of a workspace', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		await service.connect({ connectionId: 'connection', workspaceFolder: '/workspace', name: 'Project' });
		await service.stopContainer('/WORKSPACE');
		await assert.rejects(service.connect({ connectionId: 'automatic-reconnect', workspaceFolder: '/Workspace', name: 'Project' }), /is stopped/);
		assert.deepStrictEqual(service.dockerCommands.map(command => command[0]), ['context', 'exec', 'stop']);
	});

	test('keeps automatic reconnects suspended when an explicit resume fails', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		await service.connect({
			connectionId: 'connection',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		});
		await service.stopContainer('/workspace');
		service.failDevContainerUp = true;

		await assert.rejects(service.connect({
			connectionId: 'failed-resume',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
			resume: true,
		}), /devcontainer up failed/);
		await assert.rejects(service.connect({
			connectionId: 'automatic-reconnect',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		}), /is stopped/);
	});

	test('allows a cold Agent Host to register after the short default deadline', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const service = store.add(new TestDevContainerAgentHostMainService());
		service.endpointPollsBeforeAvailable = 21;

		const result = await service.connect({
			connectionId: 'connection',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		});
		await service.disconnect('connection');

		assert.deepStrictEqual({
			address: result.address,
			polledPastShortDeadline: service.endpointPolls > 20,
		}, {
			address: 'devcontainer:container-id',
			polledPastShortDeadline: true,
		});
	}));

	test('installs the Alpine CLI artifact in a musl container', async () => {
		const service = store.add(new TestDevContainerAgentHostMainService('musl', true));
		await service.connect({
			connectionId: 'connection',
			workspaceFolder: '/workspace',
			name: 'Project Dev Container',
		});
		await service.disconnect('connection');

		assert.ok(service.execCommands.some(command =>
			command.includes('https://update.code.visualstudio.com/latest/cli-alpine-x64/insider')
		));
	});
});
