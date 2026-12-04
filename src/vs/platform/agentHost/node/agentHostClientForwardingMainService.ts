/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Socket } from 'net';
import { encodeBase64, VSBuffer } from '../../../base/common/buffer.js';
import { getErrorMessage } from '../../../base/common/errors.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { INativeEnvironmentService } from '../../environment/common/environment.js';
import { ILogService } from '../../log/common/log.js';
import { getResolvedShellEnv } from '../../shell/node/shellEnv.js';
import type { IAgentHostClientForwardingMainService, IClientAgents } from '../common/agentHostClientForwardingMainService.js';
import type { ClientForwardingSocket, ClientGitConfig, ClientGitCredentialOperation, ClientGpgKeys } from '../common/clientForwardingProtocol.js';
import { findHostGpgAgent, findHostSshAgent, IClientForwardingHost, IClientForwardingHostConnection, IHostGpgAgent, NodeClientForwardingHost } from './clientForwardingHost.js';
import { readClientGitConfig } from './clientGitConfig.js';

/**
 * Serves the Git configuration and identity, Git credentials and agents of the machine a client runs on, as Dev
 * Containers forwards them into a container. Commands and agents are found in the user's shell environment, as from a
 * terminal.
 */
export class AgentHostClientForwardingMainService extends Disposable implements IAgentHostClientForwardingMainService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidReceiveData = this._register(new Emitter<readonly [id: string, data: VSBuffer]>());
	readonly onDidReceiveData = this._onDidReceiveData.event;
	private readonly _onDidClose = this._register(new Emitter<string>());
	readonly onDidClose = this._onDidClose.event;

	private readonly _connections = new Map<string, Socket>();
	private _host: Promise<IClientForwardingHost> | undefined;
	/** The agents last logged, so a change is logged once. */
	private _loggedAgents: string | undefined;
	/** Why starting or connecting to each agent or getting a Git credential last failed, so each reason is logged once until it succeeds. */
	private readonly _failures = new Map<ClientForwardingSocket | 'git-credential', string>();

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@INativeEnvironmentService private readonly _environmentService: INativeEnvironmentService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(toDisposable(() => {
			for (const socket of this._connections.values()) {
				socket.destroy();
			}
			this._connections.clear();
		}));
	}

	protected _getHost(): Promise<IClientForwardingHost> {
		this._host ??= this._createHost();
		return this._host;
	}

	private async _createHost(): Promise<IClientForwardingHost> {
		let environment: NodeJS.ProcessEnv = process.env;
		try {
			environment = { ...process.env, ...await getResolvedShellEnv(this._configurationService, this._logService, { ...this._environmentService.args, 'force-user-env': true }, process.env) };
		} catch (error) {
			this._logService.error('[AgentHostClientForwarding] Unable to resolve the shell environment; using the inherited environment', error);
		}
		return new NodeClientForwardingHost(environment);
	}

	async describe(): Promise<IClientAgents> {
		const host = await this._getHost();
		const [sshAgent, gpgAgent] = await Promise.all([findHostSshAgent(host), findHostGpgAgent(host)]);
		this._logAgents(host, sshAgent, gpgAgent);
		if (gpgAgent) {
			await Promise.all([
				// Updates the terminal the agent shows its passphrase prompt in, like Dev Containers.
				host.run('gpg-connect-agent', ['updatestartuptty', '/bye']).catch(() => undefined),
				gpgAgent.usesKeyboxd && this._startKeyboxd(host),
			]);
		}
		return { sshAgent: !!sshAgent, gpgAgent: !!gpgAgent, keyboxd: !!gpgAgent?.usesKeyboxd };
	}

	/**
	 * Starts keyboxd, which forwarded connections cannot start on demand, before its socket is forwarded, like Dev
	 * Containers. Otherwise GnuPG where it is forwarded finds none of this machine's public keys.
	 */
	private async _startKeyboxd(host: IClientForwardingHost): Promise<void> {
		let failure: string | undefined;
		try {
			// What `gpgconf --launch keyboxd` runs after its configuration check.
			const result = await host.run('gpg-connect-agent', ['--keyboxd', '/bye']);
			const stderr = result?.stderr.toString().trim();
			failure = !result ? 'gpg-connect-agent is not installed'
				: result.code !== 0 ? `gpg-connect-agent --keyboxd failed with exit code ${result.code}${stderr ? `: ${stderr}` : ''}`
					: undefined;
		} catch (error) {
			failure = getErrorMessage(error);
		}
		if (failure) {
			this._logFailure('keyboxd', `Failed to start the keyboxd to forward: ${failure}`);
		}
	}

	/** Logs the agents this machine forwards when they change, as a missing one only shows as missing keys where it is forwarded. */
	private _logAgents(host: IClientForwardingHost, sshAgent: string | undefined, gpgAgent: IHostGpgAgent | undefined): void {
		const ssh = !sshAgent ? `none, as SSH_AUTH_SOCK is not set${host.platform === 'win32' ? ' and the Windows OpenSSH agent is not running' : ''}`
			: sshAgent === host.environment.SSH_AUTH_SOCK ? `${sshAgent} (SSH_AUTH_SOCK)`
				: `${sshAgent} (the Windows OpenSSH agent)`;
		const gpg = gpgAgent ? `${gpgAgent.extraSocket}${gpgAgent.usesKeyboxd ? ' with keyboxd' : ''}` : 'none, as gpgconf found no GnuPG agent';
		const message = `[AgentHostClientForwarding] SSH agent to forward: ${ssh}. GPG agent to forward: ${gpg}.`;
		if (message !== this._loggedAgents) {
			this._loggedAgents = message;
			this._logService.info(message);
		}
	}

	/** Logs why starting or connecting to an agent or getting a Git credential failed, once until the reason changes or it succeeds. */
	private _logFailure(kind: ClientForwardingSocket | 'git-credential', reason: string, level: 'info' | 'warn' = 'warn'): void {
		if (this._failures.get(kind) !== reason) {
			this._failures.set(kind, reason);
			this._logService[level](`[AgentHostClientForwarding] ${reason}`);
		}
	}

	async open(id: string, name: ClientForwardingSocket): Promise<void> {
		if (this._connections.has(id)) {
			throw new Error('The connection is already open');
		}
		const host = await this._getHost();
		const path = name === 'ssh-agent' ? await findHostSshAgent(host)
			: name === 'gpg-agent' ? (await findHostGpgAgent(host))?.extraSocket
				: (await findHostGpgAgent(host))?.keyboxdSocket;
		if (!path) {
			this._logFailure(name, `No ${name} on this machine to connect to.`);
			// Named like Node.js's errors, as only the message reaches the agent host, which reports why connecting failed.
			throw new Error(`ENOENT: no ${name} on this machine`);
		}
		let connection: IClientForwardingHostConnection;
		try {
			connection = await host.connect(path);
		} catch (error) {
			this._logFailure(name, `Failed to connect to the ${name} at ${path}: ${getErrorMessage(error)}`);
			throw error;
		}
		this._failures.delete(name);
		const { socket, skip } = connection;
		if (this._connections.has(id) || this._store.isDisposed) {
			socket.destroy();
			throw new Error('The connection is already open');
		}
		this._connections.set(id, socket);
		let remainingSkip = skip;
		socket.on('data', (data: Buffer) => {
			if (remainingSkip) {
				const skipped = Math.min(remainingSkip, data.length);
				remainingSkip -= skipped;
				data = data.subarray(skipped);
			}
			if (data.length) {
				this._onDidReceiveData.fire([id, VSBuffer.wrap(data)]);
			}
		});
		socket.on('error', error => this._logService.trace(`[AgentHostClientForwarding] ${name} connection failed: ${error.message}`));
		socket.on('close', () => {
			if (this._connections.get(id) === socket) {
				this._connections.delete(id);
				this._onDidClose.fire(id);
			}
		});
	}

	async write(id: string, data: VSBuffer): Promise<void> {
		this._connections.get(id)?.write(data.buffer);
	}

	async close(id: string): Promise<void> {
		const socket = this._connections.get(id);
		this._connections.delete(id);
		socket?.destroy();
	}

	async gitCredential(operation: ClientGitCredentialOperation, input: string): Promise<string> {
		const host = await this._getHost();
		const command = operation === 'get' ? 'fill' : operation === 'store' ? 'approve' : 'reject';
		// Credential managers may still show their own sign-in, like for the Dev Containers credential helper.
		const result = await host.run('git', ['credential', command], { stdin: input, environment: { GIT_TERMINAL_PROMPT: '0' } });
		if (result?.code === 0) {
			this._failures.delete('git-credential');
			return result.stdout.toString();
		}
		// What Git and its credential helpers reported, e.g., why a credential manager found nothing.
		const stderr = result?.stderr.toString().trim();
		// Git fails with this (non-localized) message when it found no credential, as it may not prompt.
		if (operation === 'get' && stderr?.includes('terminal prompts disabled')) {
			this._logFailure('git-credential', `Git found no credential to forward: ${stderr}`, 'info');
			return '';
		}
		const message = result ? `git credential ${command} failed with exit code ${result.code}` : 'Git is not installed';
		this._logFailure('git-credential', `${message}${stderr ? `: ${stderr}` : ''}`);
		// Without Git's output, which may name the repository. The agent host's Git asks its other helpers or the user.
		throw new Error(result ? message : `ENOENT: ${message}`);
	}

	async gpgKeys(): Promise<ClientGpgKeys> {
		const host = await this._getHost();
		const read = async (command: string, args: readonly string[]) => {
			const result = await host.run(command, args).catch(() => undefined);
			return result?.code === 0 && result.stdout.byteLength ? encodeBase64(VSBuffer.wrap(result.stdout)) : undefined;
		};
		const [publicKeys, certificates, ownertrust] = await Promise.all([
			read('gpg', ['--export', '--export-options', 'backup']),
			read('gpgsm', ['--export', '--armor']),
			read('gpg', ['--export-ownertrust']),
		]);
		return { publicKeys, certificates, ownertrust };
	}

	async gitConfig(full: boolean, folder: string | undefined): Promise<ClientGitConfig> {
		return readClientGitConfig(await this._getHost(), full, folder);
	}
}
