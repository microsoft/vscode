/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawn } from 'child_process';
import { mkdtemp, rm } from 'fs/promises';
import { connect } from 'net';
import { tmpdir } from 'os';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { mock } from '../../../../base/test/common/mock.js';
import { NullLogService } from '../../../log/common/log.js';
import { ITelemetryData, ITelemetryService, TelemetryLevel } from '../../../telemetry/common/telemetry.js';
import { AgentHostClientForwardingService, IAgentHostForwardingClient } from '../../node/agentHostClientForwarding.js';
import { AgentHostClientForwardingEnvVar } from '../../common/agentService.js';
import { AgentHostClientForwardingMainService } from '../../node/agentHostClientForwardingMainService.js';
import { categorizeGitHost, categorizeProtocol, getClientForwardingSetup, parseGitCredentialRequest } from '../../node/agentHostClientForwardingTelemetry.js';
import { AgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { buildDefaultChatUri, SessionStatus } from '../../common/state/sessionState.js';
import { ProtocolError } from '../../common/state/sessionProtocol.js';
import { IClientForwardingHost, IClientForwardingHostCommandResult, IClientForwardingHostConnection, parseWindowsSocketFile } from '../../node/clientForwardingHost.js';
import { applyClientGitConfig, canCopyGitConfig, getCommandName } from '../../node/clientGitConfig.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';

suite('AgentHostClientForwarding', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('parses Cygwin and Gpg4win socket files', () => {
		const nonce = Buffer.from('0123456789abcdef');
		assert.deepStrictEqual({
			cygwin: parseWindowsSocketFile(Buffer.from('!<socket >50123 s 01234567-89ABCDEF-01234567-89ABCDEF\0'), 7),
			gpg4win: parseWindowsSocketFile(Buffer.concat([Buffer.from('50124\n'), nonce])),
		}, {
			cygwin: {
				port: 50123,
				data: Buffer.from([0x67, 0x45, 0x23, 0x01, 0xef, 0xcd, 0xab, 0x89, 0x67, 0x45, 0x23, 0x01, 0xef, 0xcd, 0xab, 0x89, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
				skip: 28,
			},
			gpg4win: { port: 50124, data: nonce, skip: 0 },
		});
	});

	test('copies a client\'s Git configuration only once, and only where there is none of tools or identity only', () => {
		assert.deepStrictEqual({
			missing: canCopyGitConfig(undefined),
			toolsAndIdentity: canCopyGitConfig('[safe]\n\tdirectory = /workspace\n[filter "lfs"]\n\tclean = git-lfs clean -- %f\n[user]\n\temail = a@example.com\n'),
			copied: canCopyGitConfig('[safe]\n\tdirectory = /workspace\n# Copied from the client by VS Code.\n[user]\n\temail = a@example.com\n'),
			own: canCopyGitConfig('[core]\n\tautocrlf = input\n'),
			indentedOwn: canCopyGitConfig('[safe]\n\tdirectory = /workspace\n  [core]\n\tautocrlf = input\n'),
		}, { missing: true, toolsAndIdentity: true, copied: false, own: false, indentedOwn: false });
	});

	test('finds the program of a configured command as the shell Git runs it with', () => {
		assert.deepStrictEqual([
			'code --wait',
			'"C:/Program Files/Microsoft VS Code/bin/code" --wait',
			'C:/Program\\ Files/Git/mingw64/bin/git-credential-manager.exe get',
			'  /usr/bin/vim  ',
		].map(command => getCommandName(command)), [
			'code',
			'C:/Program Files/Microsoft VS Code/bin/code',
			'C:/Program Files/Git/mingw64/bin/git-credential-manager.exe',
			'/usr/bin/vim',
		]);
	});

	test('reports only fixed protocol and host categories of Git credential requests', () => {
		assert.deepStrictEqual([
			'protocol=https\nhost=octo.ghe.com\npath=org/repo.git\nusername=octocat\n\n',
			'url=http://GitHub.com:8080/org/repo\n\n',
			'protocol=ssh\r\nhost=dev.azure.com\r\n\r\n',
			'protocol=https\nhost=notgithub.com\n\n',
			'protocol=https\nhost=github.com.example.net\n\n',
			'protocol=https\nhost=[::1]:8080\n\n',
			'url=not a url\n\n',
		].map(input => {
			const { protocol, host } = parseGitCredentialRequest(input);
			return [categorizeProtocol(protocol), categorizeGitHost(host)];
		}), [
			['https', 'ghe'],
			['http', 'github'],
			['other', 'azureDevOps'],
			['https', 'other'],
			['https', 'other'],
			['https', 'other'],
			['none', 'none'],
		]);
	});

	test('reports the setup of each capability a client offers, and what a client forwarding only the identity does not as withheld', () => {
		const state = { sshAgentStarted: true, gitCredentialHelper: 'environment', gpgAgent: undefined, keyboxd: false, gitConfig: 'copied', gitIdentity: 'set' } as const;
		const description = { gitConfig: true, gitCredentials: true, sshAgent: true, gpgAgent: true, keyboxd: false };
		assert.deepStrictEqual([
			getClientForwardingSetup({ ...state, description, gpgAgent: 'ownKeys' }),
			// An agent a client offers is forwarded without its Git credentials as well.
			getClientForwardingSetup({ ...state, description: { ...description, gitCredentials: false, gpgAgent: false } }),
			getClientForwardingSetup({ ...state, description: undefined, gitCredentialHelper: 'legacyEnvironment' }),
			getClientForwardingSetup({ ...state, description: { ...description, sshAgent: false, gpgAgent: false }, sshAgentStarted: false, gitCredentialHelper: 'noGit' }),
		].map(setup => [setup.forwardSshAgent, setup.forwardGpgAgent, setup.forwardGitCredentialHelper]), [
			['local', 'ownKeys', 'environment'],
			['local', 'withheld', 'withheld'],
			['failed', 'failed', 'failed'],
			['failed', 'none', 'noGit'],
		]);
	});

	test('reports a client identity Git could not set as failed', async () => {
		const home = join(tmpdir(), `vscode-ah-fwd-missing-${generateUuid()}`);
		const apply = (code: number) => applyClientGitConfig({
			home,
			xdgConfigHome: join(home, '.config'),
			environment: {},
			run: async (_command, args) => args.includes('--replace-all') ? { stdout: '', code } : args.includes('--get') ? { stdout: '', code: 1 } : { stdout: 'git version 2.47.0\n', code: 0 },
		}, false, { sshAgent: false, gpgAgent: false }, async () => ({ user: { name: 'Client User', email: 'client@example.com' } }), () => { });
		assert.deepStrictEqual([await apply(0), await apply(255)], [{ config: 'notOffered', identity: 'set' }, { config: 'notOffered', identity: 'failed' }]);
	});

	test('rejects Git credential requests that fail on the client for reasons other than a missing credential', async () => {
		const results: (IClientForwardingHostCommandResult | undefined)[] = [
			{ code: 0, stdout: Buffer.from('password=secret\n'), stderr: Buffer.alloc(0) },
			{ code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from('fatal: could not read Username for \'https://example.com\': terminal prompts disabled\n') },
			{ code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from('fatal: bad config line 1 in file /home/user/.gitconfig\n') },
			undefined,
		];
		const host = new class extends mock<IClientForwardingHost>() {
			override async run() {
				return results.shift();
			}
		}();
		const service = store.add(new class extends AgentHostClientForwardingMainService {
			protected override _getHost() {
				return Promise.resolve(host);
			}
		}(new TestConfigurationService(), new class extends mock<INativeEnvironmentService>() { }(), new NullLogService()));
		const outcomes: string[] = [];
		for (let i = 0; i < 4; i++) {
			outcomes.push(await service.gitCredential('get', 'protocol=https\nhost=example.com\n\n').then(output => `output: ${output}`, error => `error: ${error.message}`));
		}
		assert.deepStrictEqual(outcomes, [
			'output: password=secret\n',
			'output: ',
			'error: git credential fill failed with exit code 128',
			'error: ENOENT: Git is not installed',
		]);
	});

	test('logs the agents the client finds, and why it cannot connect to one or supply a Git credential', async () => {
		const logs: string[] = [];
		const logService = new class extends NullLogService {
			override info(message: string): void {
				logs.push(`info: ${message}`);
			}
			override warn(message: string): void {
				logs.push(`warn: ${message}`);
			}
		}();
		const environment: NodeJS.ProcessEnv = {};
		const noCredential = { code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from('fatal: could not read Username for \'https://example.com\': terminal prompts disabled\n') };
		const gitResults: IClientForwardingHostCommandResult[] = [
			noCredential,
			noCredential,
			{ code: 0, stdout: Buffer.from('password=secret\n'), stderr: Buffer.alloc(0) },
			noCredential,
			{ code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from('fatal: bad config line 1 in file C:/Users/user/.gitconfig\n') },
		];
		// A Windows machine with Git, but without GnuPG and, at first, without an SSH agent.
		const host = new class extends mock<IClientForwardingHost>() {
			override readonly platform = 'win32';
			override readonly environment = environment;
			override async exists() {
				return false;
			}
			override async run(command: string) {
				return command === 'git' ? gitResults.shift() : undefined;
			}
			override async connect(path: string): Promise<IClientForwardingHostConnection> {
				throw new Error(`connect ENOENT ${path}`);
			}
		}();
		const service = store.add(new class extends AgentHostClientForwardingMainService {
			protected override _getHost() {
				return Promise.resolve(host);
			}
		}(new TestConfigurationService(), new class extends mock<INativeEnvironmentService>() { }(), logService));
		const open = () => service.open(generateUuid(), 'ssh-agent').then(() => 'opened', error => `error: ${error.message}`);
		const gitCredential = () => service.gitCredential('get', 'protocol=https\nhost=example.com\n\n').then(output => `output: ${output}`, error => `error: ${error.message}`);
		const outcomes: unknown[] = [await service.describe(), await open(), await open()];
		environment.SSH_AUTH_SOCK = '/tmp/agent.sock';
		outcomes.push(await service.describe(), await open(), await open());
		for (let i = 0; i < 5; i++) {
			outcomes.push(await gitCredential());
		}
		assert.deepStrictEqual({ outcomes, logs }, {
			outcomes: [
				{ sshAgent: false, gpgAgent: false, keyboxd: false },
				'error: ENOENT: no ssh-agent on this machine',
				'error: ENOENT: no ssh-agent on this machine',
				{ sshAgent: true, gpgAgent: false, keyboxd: false },
				'error: connect ENOENT /tmp/agent.sock',
				'error: connect ENOENT /tmp/agent.sock',
				'output: ',
				'output: ',
				'output: password=secret\n',
				'output: ',
				'error: git credential fill failed with exit code 128',
			],
			// Each reason once, until it succeeds, as agents are connected to and Git asked for each use.
			logs: [
				'info: [AgentHostClientForwarding] SSH agent to forward: none, as SSH_AUTH_SOCK is not set and the Windows OpenSSH agent is not running. GPG agent to forward: none, as gpgconf found no GnuPG agent.',
				'warn: [AgentHostClientForwarding] No ssh-agent on this machine to connect to.',
				'info: [AgentHostClientForwarding] SSH agent to forward: /tmp/agent.sock (SSH_AUTH_SOCK). GPG agent to forward: none, as gpgconf found no GnuPG agent.',
				'warn: [AgentHostClientForwarding] Failed to connect to the ssh-agent at /tmp/agent.sock: connect ENOENT /tmp/agent.sock',
				'info: [AgentHostClientForwarding] Git found no credential to forward: fatal: could not read Username for \'https://example.com\': terminal prompts disabled',
				'info: [AgentHostClientForwarding] Git found no credential to forward: fatal: could not read Username for \'https://example.com\': terminal prompts disabled',
				'warn: [AgentHostClientForwarding] git credential fill failed with exit code 128: fatal: bad config line 1 in file C:/Users/user/.gitconfig',
			],
		});
	});

	test('starts the client\'s keyboxd before describing it, only when GnuPG uses it, as forwarded connections cannot start it', async () => {
		const logs: string[] = [];
		const logService = new class extends NullLogService {
			override warn(message: string): void {
				logs.push(`warn: ${message}`);
			}
		}();
		let commonConf = '';
		const noKeyboxd = { code: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('gpg-connect-agent: error sending standard options: No Keybox daemon running\n') };
		const keyboxdResults: IClientForwardingHostCommandResult[] = [{ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }, noKeyboxd, noKeyboxd];
		const events: unknown[] = [];
		const host = new class extends mock<IClientForwardingHost>() {
			override readonly platform = 'linux';
			override readonly environment = {};
			override async readFile() {
				return Buffer.from(commonConf);
			}
			override async run(command: string, args: readonly string[]): Promise<IClientForwardingHostCommandResult | undefined> {
				if (command === 'gpgconf') {
					return { code: 0, stdout: Buffer.from('homedir:/home/user/.gnupg\nagent-extra-socket:/run/user/1000/gnupg/S.gpg-agent.extra\nkeyboxd-socket:/run/user/1000/gnupg/S.keyboxd\n'), stderr: Buffer.alloc(0) };
				}
				events.push([command, ...args].join(' '));
				if (args[0] !== '--keyboxd') {
					return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
				}
				await timeout(0);
				const result = keyboxdResults.shift();
				events.push(`keyboxd started with exit code ${result?.code}`);
				return result;
			}
		}();
		const service = store.add(new class extends AgentHostClientForwardingMainService {
			protected override _getHost() {
				return Promise.resolve(host);
			}
		}(new TestConfigurationService(), new class extends mock<INativeEnvironmentService>() { }(), logService));
		events.push(await service.describe());
		commonConf = 'use-keyboxd\n';
		for (let i = 0; i < 3; i++) {
			events.push(await service.describe());
		}
		assert.deepStrictEqual({ events, logs }, {
			events: [
				'gpg-connect-agent updatestartuptty /bye',
				{ sshAgent: false, gpgAgent: true, keyboxd: false },
				'gpg-connect-agent updatestartuptty /bye',
				'gpg-connect-agent --keyboxd /bye',
				'keyboxd started with exit code 0',
				{ sshAgent: false, gpgAgent: true, keyboxd: true },
				'gpg-connect-agent updatestartuptty /bye',
				'gpg-connect-agent --keyboxd /bye',
				'keyboxd started with exit code 1',
				{ sshAgent: false, gpgAgent: true, keyboxd: true },
				'gpg-connect-agent updatestartuptty /bye',
				'gpg-connect-agent --keyboxd /bye',
				'keyboxd started with exit code 1',
				{ sshAgent: false, gpgAgent: true, keyboxd: true },
			],
			// Once until the reason changes or connecting to it succeeds, as each client that connects describes it.
			logs: ['warn: [AgentHostClientForwarding] Failed to start the keyboxd to forward: gpg-connect-agent --keyboxd failed with exit code 1: gpg-connect-agent: error sending standard options: No Keybox daemon running'],
		});
	});

	test('forwards what clients offer to the processes the agent host starts, which get the environment before a client connects', async () => {
		const folder = await mkdtemp(join(tmpdir(), 'vscode-ah-fwd-test-'));
		// Isolated from the machine's Git configuration, whose helpers could prompt.
		const environment: NodeJS.ProcessEnv = {
			...process.env,
			[AgentHostClientForwardingEnvVar]: '1',
			HOME: folder,
			XDG_CONFIG_HOME: join(folder, '.config'),
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_TERMINAL_PROMPT: '0',
			GIT_CONFIG_COUNT: '1',
			GIT_CONFIG_KEY_0: 'core.autocrlf',
			GIT_CONFIG_VALUE_0: 'false',
		};
		delete environment.SSH_AUTH_SOCK;
		delete environment.GIT_CONFIG_GLOBAL;
		// Do not inherit unrelated Git helpers or interactive askpass programs from the host.
		delete environment.GIT_CONFIG_PARAMETERS;
		delete environment.GIT_ASKPASS;
		delete environment.SSH_ASKPASS;
		delete environment.SSH_ASKPASS_REQUIRE;
		delete environment.VSCODE_GIT_ASKPASS_NODE;
		delete environment.VSCODE_GIT_ASKPASS_EXTRA_ARGS;
		const stateManager = store.add(new AgentHostStateManager(new NullLogService()));
		const configuration = store.add(new AgentConfigurationService(stateManager, new NullLogService()));
		const events: { eventName: string; data: ITelemetryData | undefined }[] = [];
		const telemetryService = new class extends mock<ITelemetryService>() {
			override readonly telemetryLevel = TelemetryLevel.USAGE;
			override publicLog2(eventName: string, data?: ITelemetryData): void {
				events.push({ eventName, data });
			}
		}();
		// Why something is not forwarded, without what was set up.
		const logs: string[] = [];
		const logService = new class extends NullLogService {
			override info(message: string): void {
				if (!/^\[AgentHostClientForwarding\] (Forwarding |Git: )/.test(message)) {
					logs.push(message);
				}
			}
		}();
		const service = store.add(new AgentHostClientForwardingService(environment, process.execPath, logService, stateManager, configuration, telemetryService));
		const onDidReceiveData = store.add(new Emitter<{ readonly connection: number; readonly data: VSBuffer }>());
		const onDidReceiveClose = store.add(new Emitter<number>());
		const requests: unknown[] = [];
		const closed = new DeferredPromise<void>();
		let duringCredentialLookup: (() => void) | undefined;
		const client: IAgentHostForwardingClient = {
			clientId: 'client',
			onDidReceiveData: onDidReceiveData.event,
			onDidReceiveClose: onDidReceiveClose.event,
			// Like a sandboxed container's client, it supplies only its identity, which works on any platform.
			describe: async () => ({ gitConfig: false, gitCredentials: true, sshAgent: true, gpgAgent: false, keyboxd: false }),
			open: async (_connection, socket) => {
				requests.push(['open', socket]);
			},
			// The client's agent replies to each message.
			sendData: (connection, data) => onDidReceiveData.fire({ connection, data: VSBuffer.concat([VSBuffer.fromString('agent:'), data]) }),
			sendClose: () => closed.complete(),
			gitCredential: async (operation, input) => {
				requests.push(['gitCredential', operation, input.includes('host=example.com\n')]);
				duringCredentialLookup?.();
				return 'protocol=https\nhost=example.com\nusername=user\npassword=secret\n';
			},
			gpgKeys: async () => ({}),
			gitConfig: async () => {
				requests.push(['gitConfig']);
				return { user: { name: 'Client User', email: 'client@example.com' } };
			},
		};
		const request = (data: Buffer) => new Promise<Buffer>((resolve, reject) => {
			const socket = connect(environment.SSH_AUTH_SOCK!);
			socket.once('error', reject);
			socket.once('data', reply => {
				// Close both directions so the forwarded server socket emits
				// 'close' and the client receives its matching sendClose event.
				socket.destroy();
				resolve(reply);
			});
			socket.write(data);
		});
		const run = (command: string, args: readonly string[], input = '') => new Promise<string>((resolve, reject) => {
			const child = spawn(command, args, { env: environment, cwd: folder });
			let output = '';
			child.stdout.on('data', data => output += data.toString());
			child.once('error', reject);
			child.once('close', () => resolve(output));
			child.stdin.end(input);
		});
		// SSH_AGENTC_REQUEST_IDENTITIES
		const requestIdentities = Buffer.from([0, 0, 0, 1, 11]);
		let registration: IDisposable | undefined;
		try {
			await service.whenEnvironmentReady();
			const sshAuthSock = environment.SSH_AUTH_SOCK;
			const withoutClient = [...await request(requestIdentities)];

			registration = service.registerClient(client);
			await service.settled();
			// A reconnecting client registers again, which neither copies its Git configuration nor reports its setup again.
			registration.dispose();
			registration = service.registerClient(client);
			await service.settled();
			const agentReply = (await request(Buffer.from('request'))).toString();
			// Closing the connection closes the client's.
			await closed.p;
			const gitOutput = await run('git', ['credential', 'fill'], 'protocol=https\nhost=example.com\n\n');
			const identity = await run('git', ['config', '--global', '--get-regexp', '^user\\.']);

			// A connection that stays open until a session turns sandboxing on.
			const held = connect(environment.SSH_AUTH_SOCK!);
			held.on('error', () => { });
			const heldClosed = new Promise<boolean>(resolve => held.once('close', () => resolve(true)));
			const heldReply = await new Promise<string>(resolve => {
				held.once('data', reply => resolve(reply.toString()));
				held.write('held');
			});
			// The processes of a sandboxed session share the environment, so nothing is forwarded once it exists, not even
			// what a pending lookup returns. Like the Copilot runtime, the session applies its sandbox state to its metadata.
			duringCredentialLookup = () => {
				const session = 'copilot:/sandboxed';
				stateManager.createSession({
					resource: session, provider: 'copilot', title: 'Sandboxed', status: SessionStatus.Idle,
					createdAt: '2026-01-01T00:00:00Z', modifiedAt: '2026-01-01T00:00:00Z',
					defaultChat: buildDefaultChatUri(session),
				});
				configuration.setChatSandboxEnabled({ session, chat: buildDefaultChatUri(session) }, true);
			};
			const sandboxedGitOutput = await run('git', ['credential', 'fill'], 'protocol=https\nhost=example.com\n\n');
			const sandboxed = {
				// Git may print empty username/password fields when no helper supplies a credential. They are not credentials.
				hasGitCredential: sandboxedGitOutput.split(/\r?\n/).some(line => /^(?:username|password)=.+$/.test(line)),
				heldReply,
				heldClosed: await heldClosed,
				reply: [...await request(requestIdentities)],
			};

			registration.dispose();
			await service.settled();
			const afterClient = { sshAuthSock: environment.SSH_AUTH_SOCK === sshAuthSock, reply: [...await request(requestIdentities)] };
			const use = (clientId: string | undefined, forwarded: string, operation: string, outcome: string, protocol?: string, hostCategory?: string) => ({ eventName: 'agentHost.forwardingUse', data: { clientId, service: forwarded, operation, outcome, protocol, hostCategory, errorCategory: undefined } });
			assert.deepStrictEqual({
				launcherVariable: environment[AgentHostClientForwardingEnvVar],
				gitConfig: [environment.GIT_CONFIG_KEY_0, environment.GIT_CONFIG_VALUE_0, environment.GIT_CONFIG_KEY_1],
				withoutClient,
				agentReply,
				gitOutput,
				identity,
				sandboxed,
				requests,
				afterClient,
				events,
				logs,
			}, {
				launcherVariable: undefined,
				gitConfig: ['core.autocrlf', 'false', 'credential.helper'],
				// SSH_AGENT_IDENTITIES_ANSWER without keys.
				withoutClient: [0, 0, 0, 5, 12, 0, 0, 0, 0],
				agentReply: 'agent:request',
				gitOutput: 'protocol=https\nhost=example.com\nusername=user\npassword=secret\n',
				identity: 'user.name Client User\nuser.email client@example.com\n',
				sandboxed: { hasGitCredential: false, heldReply: 'agent:held', heldClosed: true, reply: [0, 0, 0, 5, 12, 0, 0, 0, 0] },
				requests: [['gitConfig'], ['open', 'ssh-agent'], ['gitCredential', 'get', true], ['open', 'ssh-agent'], ['gitCredential', 'get', true]],
				afterClient: { sshAuthSock: true, reply: [0, 0, 0, 5, 12, 0, 0, 0, 0] },
				// The second connection to the client's SSH agent is the same use.
				events: [
					use(undefined, 'ssh-agent', 'connect', 'emptyAgent'),
					{
						eventName: 'agentHost.forwardingSetup',
						data: { clientId: 'client', forwardSshAgent: 'local', forwardGpgAgent: 'none', forwardKeyboxd: 'none', forwardGitCredentialHelper: 'environment', forwardGitConfig: 'withheld', forwardGitIdentity: 'set' },
					},
					use('client', 'ssh-agent', 'connect', 'success'),
					use('client', 'git-credential-helper', 'get', 'credential', 'https', 'other'),
					use('client', 'git-credential-helper', 'get', 'sandboxed', 'https', 'other'),
					use('client', 'ssh-agent', 'connect', 'sandboxed'),
					use(undefined, 'ssh-agent', 'connect', 'sandboxed'),
				],
				// Each reason once, until something is forwarded again.
				logs: [
					'[AgentHostClientForwarding] No client offers its SSH agent, answering like an SSH agent without keys.',
					'[AgentHostClientForwarding] Closing the connections to the client\'s agents, as session copilot:/sandboxed is sandboxed.',
					'[AgentHostClientForwarding] Not forwarding the client\'s Git credentials while session copilot:/sandboxed is sandboxed, Git asks its other credential helpers or the user.',
					'[AgentHostClientForwarding] Not forwarding the client\'s SSH agent while session copilot:/sandboxed is sandboxed, answering like an SSH agent without keys.',
				],
			});
		} finally {
			registration?.dispose();
			service.dispose();
			await rm(folder, { recursive: true, force: true });
		}
	}).timeout(30_000);

	test('reports a connection that sandboxing closed while the client was connecting to its agent as sandboxed', async () => {
		const folder = await mkdtemp(join(tmpdir(), 'vscode-ah-fwd-test-'));
		const environment: NodeJS.ProcessEnv = { ...process.env, [AgentHostClientForwardingEnvVar]: '1', HOME: folder, XDG_CONFIG_HOME: join(folder, '.config'), GIT_CONFIG_NOSYSTEM: '1' };
		delete environment.SSH_AUTH_SOCK;
		delete environment.GIT_CONFIG_GLOBAL;
		const stateManager = store.add(new AgentHostStateManager(new NullLogService()));
		const configuration = store.add(new AgentConfigurationService(stateManager, new NullLogService()));
		const uses: (ITelemetryData | undefined)[] = [];
		const telemetryService = new class extends mock<ITelemetryService>() {
			override readonly telemetryLevel = TelemetryLevel.USAGE;
			override publicLog2(eventName: string, data?: ITelemetryData): void {
				if (eventName === 'agentHost.forwardingUse') {
					uses.push(data);
				}
			}
		}();
		const service = store.add(new AgentHostClientForwardingService(environment, process.execPath, new NullLogService(), stateManager, configuration, telemetryService));
		const opening = new DeferredPromise<void>();
		const opened = new DeferredPromise<void>();
		const registration = service.registerClient({
			clientId: 'client',
			onDidReceiveData: Event.None,
			onDidReceiveClose: Event.None,
			describe: async () => ({ gitConfig: false, gitCredentials: true, sshAgent: true, gpgAgent: false, keyboxd: false }),
			open: async () => {
				opening.complete();
				await opened.p;
			},
			sendData: () => { },
			sendClose: () => { },
			gitCredential: async () => '',
			gpgKeys: async () => ({}),
			gitConfig: async () => ({ user: {} }),
		});
		try {
			await service.settled();
			const socket = connect(environment.SSH_AUTH_SOCK!);
			socket.on('error', () => { });
			const closed = new Promise<void>(resolve => socket.once('close', () => resolve()));
			await opening.p;
			const session = 'copilot:/sandboxed';
			stateManager.createSession({
				resource: session, provider: 'copilot', title: 'Sandboxed', status: SessionStatus.Idle,
				createdAt: '2026-01-01T00:00:00Z', modifiedAt: '2026-01-01T00:00:00Z',
				defaultChat: buildDefaultChatUri(session),
			});
			configuration.setChatSandboxEnabled({ session, chat: buildDefaultChatUri(session) }, true);
			await closed;
			opened.complete();
			await timeout(0);
			assert.deepStrictEqual(uses, [{ clientId: 'client', service: 'ssh-agent', operation: 'connect', outcome: 'sandboxed', protocol: undefined, hostCategory: undefined, errorCategory: undefined }]);
		} finally {
			registration.dispose();
			service.dispose();
			await rm(folder, { recursive: true, force: true });
		}
	});

	test('reports why the client could not connect to its agent or answer a Git credential request, with fixed values only', async () => {
		const folder = await mkdtemp(join(tmpdir(), 'vscode-ah-fwd-test-'));
		const environment: NodeJS.ProcessEnv = { ...process.env, [AgentHostClientForwardingEnvVar]: '1', HOME: folder, XDG_CONFIG_HOME: join(folder, '.config'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '0' };
		delete environment.SSH_AUTH_SOCK;
		delete environment.GIT_CONFIG_GLOBAL;
		// Do not inherit unrelated Git helpers or interactive askpass programs from the host.
		delete environment.GIT_CONFIG_PARAMETERS;
		delete environment.GIT_ASKPASS;
		delete environment.SSH_ASKPASS;
		delete environment.SSH_ASKPASS_REQUIRE;
		delete environment.VSCODE_GIT_ASKPASS_NODE;
		delete environment.VSCODE_GIT_ASKPASS_EXTRA_ARGS;
		const stateManager = store.add(new AgentHostStateManager(new NullLogService()));
		const configuration = store.add(new AgentConfigurationService(stateManager, new NullLogService()));
		const uses: (ITelemetryData | undefined)[] = [];
		const telemetryService = new class extends mock<ITelemetryService>() {
			override readonly telemetryLevel = TelemetryLevel.USAGE;
			override publicLog2(eventName: string, data?: ITelemetryData): void {
				if (eventName === 'agentHost.forwardingUse') {
					uses.push(data);
				}
			}
		}();
		const service = store.add(new AgentHostClientForwardingService(environment, process.execPath, new NullLogService(), stateManager, configuration, telemetryService));
		// The client's errors reach the agent host as messages only.
		const openErrors = [
			'ENOENT: no ssh-agent on this machine',
			'connect ENOENT /tmp/agent.sock',
			'connect ECONNREFUSED 127.0.0.1:50123',
			'connect ECONNREFUSED 127.0.0.1:50124',
			'connect EHOSTUNREACH 10.0.0.1:50123',
			'Client client did not respond to \'vscode/forwarding/open\' within 30000ms',
		].map(message => new ProtocolError(-32000, message));
		const gitErrors = ['ENOENT: Git is not installed', 'git credential fill failed with exit code 128'].map(message => new ProtocolError(-32000, message));
		const registration = service.registerClient({
			clientId: 'client',
			onDidReceiveData: Event.None,
			onDidReceiveClose: Event.None,
			describe: async () => ({ gitConfig: false, gitCredentials: true, sshAgent: true, gpgAgent: false, keyboxd: false }),
			open: () => Promise.reject(openErrors.shift()),
			sendData: () => { },
			sendClose: () => { },
			gitCredential: () => Promise.reject(gitErrors.shift()),
			gpgKeys: async () => ({}),
			gitConfig: async () => ({ user: {} }),
		});
		try {
			await service.whenEnvironmentReady();
			await service.settled();
			while (openErrors.length) {
				const socket = connect(environment.SSH_AUTH_SOCK!);
				socket.on('error', () => { });
				await new Promise(resolve => socket.once('close', resolve));
			}
			while (gitErrors.length) {
				await new Promise((resolve, reject) => {
					const git = spawn('git', ['credential', 'fill'], { env: environment, cwd: folder });
					git.once('error', reject);
					git.once('close', resolve);
					git.stdin.end('protocol=https\nhost=example.com\n\n');
				});
			}
			const use = (forwarded: string, operation: string, outcome: string, errorCategory?: string, protocol?: string, hostCategory?: string) => ({ clientId: 'client', service: forwarded, operation, outcome, protocol, hostCategory, errorCategory });
			// Once per category, so a category alone makes a new use.
			assert.deepStrictEqual(uses, [
				use('ssh-agent', 'connect', 'notFound'),
				use('ssh-agent', 'connect', 'error', 'ECONNREFUSED'),
				use('ssh-agent', 'connect', 'error', 'other'),
				use('git-credential-helper', 'get', 'gitNotFound', undefined, 'https', 'other'),
				use('git-credential-helper', 'get', 'error', undefined, 'https', 'other'),
			]);
		} finally {
			registration.dispose();
			service.dispose();
			await rm(folder, { recursive: true, force: true });
		}
	}).timeout(30_000);
});