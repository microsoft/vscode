/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type WebSocket from 'ws';
import type { AnyAuthMethod, AuthenticationType, ClientErrorExtensions, ConnectConfig } from 'ssh2';
import { promises as fsp } from 'fs';
import * as os from 'os';
import * as cp from 'child_process';
import { dirname, join, isAbsolute, basename } from '../../../base/common/path.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap, toDisposable } from '../../../base/common/lifecycle.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { raceTimeout } from '../../../base/common/async.js';
import { CancellationError, getErrorCode } from '../../../base/common/errors.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { ILogService } from '../../log/common/log.js';
import { IProductService } from '../../product/common/productService.js';
import { ITelemetryService, TelemetryConfiguration } from '../../telemetry/common/telemetry.js';
import {
	ISSHRemoteAgentHostMainService,
	SSHAuthMethod,
	computeSSHConnectionKey,
	SSHRemoteAgentHostProxiesSettingId,
	type ISSHAgentHostConfig,
	type ISSHAgentHostConfigSanitized,
	type ISSHConnectProgress,
	type ISSHConnectResult,
	type ISSHEndpointCandidate,
	type ISSHEndpointSelection,
	type ISSHEndpointSelectionRequest,
	type ISSHHostKeyVerificationRequest,
	type ISSHHostKeysAnnouncement,
	type ISSHKeyboardInteractivePrompt,
	type ISSHKeyboardInteractiveRequest,
	type ISSHResolvedConfig,
	type SSHAgentHostLifecycle,
	type SSHStrictHostKeyChecking,
	SSHHostKeyDeniedError,
	SSHAuthenticationFailedError,
	SSHConnectFailureCode,
	encodeSSHConnectFailureCode,
	setSSHConnectFailureCode,
} from '../common/sshRemoteAgentHost.js';
import {
	computeHostKeyFingerprint,
	matchKnownHosts,
	parseKnownHosts,
	readHostKeyType,
	type IKnownHostsEntry,
} from './sshKnownHosts.js';
import type { RemoteAgentHostLocationPreference } from '../common/remoteAgentHostLocationPreference.js';
import type { IRelayMessage } from '../common/relayTransport.js';
import { RelayActivityReporter } from '../common/relayActivity.js';
import { AgentHostTelemetryLevelEnvKey } from '../common/agentHostTelemetryEnv.js';
import { telemetryLevelToAgentHostValue } from '../common/agentHostTelemetry.js';
import {
	type AgentHostEndpointAddress,
	type AgentHostServerType,
	type IAgentHostEndpointMetadata,
	isSameAgentHostEndpointIdentity,
	isShareableAgentHostEndpoint,
	selectAgentHostEndpoint,
} from '../common/agentHostEndpointRegistry.js';
import {
	buildAgentHostBaseCommand,
	buildAgentHostSpawnCommand,
	buildAgentRelayCommand,
	extractAgentHostWebSocketURL,
	filterLiveAgentHostEndpoints,
	getNewAgentHostRegistrationTimeoutMs,
	getRemoteAgentHostLogFile,
	getRemoteCLIDataDir,
	redactToken,
	resolveRemotePlatform,
	runAgentEndpoints,
	shellEscape,
	validateAgentHostTelemetryLevel,
	waitForNewStandaloneEndpoint,
} from './sshRemoteAgentHostHelpers.js';
import { ensureRemoteAgentHostCliInstalled, type IRemoteAgentHostCliInstallResult } from './remoteAgentHostCliInstaller.js';
import { parseSSHConfigHostEntries, parseSSHConfigIncludePaths, parseSSHGOutput } from '../common/sshConfigParsing.js';
import { removeAnsiEscapeCodes } from '../../../base/common/strings.js';
import { expandSSHProxyCommand, quoteSSHProxyCommandProgram, SSHProxyCommand } from './sshProxyCommand.js';
import { resolveSSHKnownHostsFiles, SSHKnownHostsResolutionError } from './sshConfigPaths.js';
import { createSSHProxyJump, rememberSSHProxyJump, SSHProxyJump } from './sshProxyJump.js';
import { findHostSshAgent, NodeClientForwardingHost, type IClientForwardingHost } from './clientForwardingHost.js';

/** Minimal subset of ssh2.ClientChannel used by this module (duplex stream). */
interface SSHChannel extends NodeJS.ReadWriteStream {
	on(event: 'data', listener: (data: Buffer) => void): this;
	on(event: 'close', listener: (code: number) => void): this;
	on(event: 'error', listener: (err: Error) => void): this;
	on(event: string, listener: (...args: unknown[]) => void): this;
	stderr: { on(event: 'data', listener: (data: Buffer) => void): void };
	close(): void;
}

interface ISSHKnownHostsEvidence {
	readonly entries: IKnownHostsEntry[];
	readonly strictHostKeyChecking: SSHStrictHostKeyChecking | undefined;
	readonly hostKeyAlias: string | undefined;
}

/** Minimal subset of ssh2.Client used by this module. */
interface SSHClient {
	on(event: 'ready', listener: () => void): SSHClient;
	on(event: 'error', listener: (err: Error & ClientErrorExtensions) => void): SSHClient;
	on(event: 'close', listener: () => void): SSHClient;
	/**
	 * OpenSSH's `UpdateHostKeys` announcement. ssh2 verifies the
	 * `hostkeys-prove-00@openssh.com` signatures before emitting, so these keys
	 * are proven to belong to the connected server.
	 */
	on(event: 'hostkeys', listener: (keys: readonly { getPublicSSH(): Buffer; type: string }[]) => void): SSHClient;
	removeListener(event: 'close', listener: () => void): SSHClient;
	removeListener(event: 'error', listener: (err: Error) => void): SSHClient;
	connect(config: ConnectConfig): void;
	exec(command: string, callback: (err: Error | undefined, stream: SSHChannel) => void): SSHClient;
	forwardOut(srcIP: string, srcPort: number, dstIP: string, dstPort: number, callback: (err: Error | undefined, channel: SSHChannel) => void): SSHClient;
	end(): void;
}

const LOG_PREFIX = '[SSHRemoteAgentHost]';

/**
 * Maximum time to wait for {@link SSHRemoteAgentHostMainService._createWebSocketRelay}
 * to settle while acquiring a relay lease before giving up. A silently
 * dead SSH client (TCP half-open, ssh2 keepalive hasn't fired yet) can leave
 * `forwardOut`'s callback unfired, hanging the whole `connect()` call. Bounding
 * this surfaces a clean failure so the renderer can clear its pending-reconnect
 * flag and retry, and so the dead SSH client gets ended (purging it from the
 * shared-process `_connections` map).
 *
 * The value is just slightly larger than ssh2's default keepalive failure
 * window (`keepaliveInterval * keepaliveCountMax` ~= 15s * 3 = 45s) so that in
 * practice the SSH client itself will surface its own `'close'` first when
 * the network is hard-down. Tests override this to a much smaller value.
 */
const RECONNECT_RELAY_TIMEOUT_MS = 60_000;

/** Opaque handle for the handshake deadline timer; see `_armHandshakeDeadline`. */
type IHandshakeDeadlineHandle = ReturnType<typeof setTimeout>;

/**
 * Deadline for the parts of the handshake that involve no human: TCP connect,
 * key exchange, and authentication. Kept short so an unreachable or stalled
 * server fails promptly.
 */
const HANDSHAKE_TIMEOUT_MS = 30_000;

/**
 * Deadline that applies only while we are waiting on a person — a host key
 * confirmation or a keyboard-interactive prompt.
 *
 * We manage the handshake deadline ourselves (ssh2's `readyTimeout` is
 * disabled) because ssh2's timer covers the whole handshake and keeps running
 * while `hostVerifier` awaits a verdict. Leaving it armed would abort the
 * connection out from under a user doing exactly what the host key dialog asks
 * — going to compare a fingerprint against another source — while simply
 * raising it for the whole handshake would make an unreachable host take
 * minutes to fail. So the deadline is short by default and only stretched for
 * the interval a prompt is actually outstanding.
 */
const INTERACTIVE_TIMEOUT_MS = 300_000;

/**
 * Classifies an ssh2 client error while its `level` is still available, which
 * IPC drops. ssh2 gives handshake failures no structured reason, so this
 * matches its fixed messages. Through a proxy, a lost connection can have any
 * cause, so it is not reported as a network failure.
 */
function getSSHClientFailureCode(error: Error & ClientErrorExtensions, viaProxy: boolean): SSHConnectFailureCode {
	switch (error.level) {
		case 'handshake':
			if (error.message.includes('no matching host key format')) {
				return SSHConnectFailureCode.HostKeyFormat;
			}
			if (error.message.includes('no matching key exchange algorithm')) {
				return SSHConnectFailureCode.KexAlgorithm;
			}
			return SSHConnectFailureCode.Handshake;
		case 'protocol':
			if (error.message !== 'Connection lost before handshake') {
				return SSHConnectFailureCode.Handshake;
			}
			return viaProxy ? SSHConnectFailureCode.Connection : SSHConnectFailureCode.Network;
		case 'client-socket':
		case 'client-dns':
		case 'client-timeout':
			return viaProxy ? SSHConnectFailureCode.Connection : SSHConnectFailureCode.Network;
		default:
			return SSHConnectFailureCode.Connection;
	}
}

/** Records `code` on a failure of `operation`, unless a more specific code was recorded first. */
async function withSSHConnectFailureCode<T>(code: SSHConnectFailureCode, operation: Promise<T>): Promise<T> {
	try {
		return await operation;
	} catch (error) {
		setSSHConnectFailureCode(error, code);
		throw error;
	}
}

function createSSHConnectFailure(message: string, code: SSHConnectFailureCode): Error {
	const error = new Error(message);
	setSSHConnectFailureCode(error, code);
	return error;
}

/** Encodes the failure code of a rejected connect for the renderer; see {@link encodeSSHConnectFailureCode}. */
async function encodingSSHConnectFailureCode<T>(operation: Promise<T>): Promise<T> {
	try {
		return await operation;
	} catch (error) {
		encodeSSHConnectFailureCode(error);
		throw error;
	}
}

/**
 * One entry in the queue of authentication attempts handed to ssh2's
 * `authHandler`. Each attempt corresponds to one of the auth method shapes
 * documented at https://www.npmjs.com/package/ssh2#client-methods.
 *
 * `keyPath` is internal-only metadata for logging — it is stripped before the
 * attempt is returned to ssh2. A `password` attempt without a `password`
 * prompts the user for one.
 */
export type SSHAuthAttempt =
	| { readonly type: 'none'; readonly username: string }
	| { readonly type: 'publickey'; readonly username: string; readonly key: Buffer; readonly keyPath: string; readonly encrypted?: boolean }
	| { readonly type: 'agent'; readonly username: string; readonly agent: string }
	| { readonly type: 'password'; readonly username: string; readonly password?: string }
	| { readonly type: 'keyboard-interactive'; readonly username: string };

function describeAuthAttempt(attempt: SSHAuthAttempt): string {
	switch (attempt.type) {
		case 'none': return 'none';
		case 'publickey': return `publickey ${attempt.keyPath}`;
		case 'agent': return `agent ${attempt.agent}`;
		case 'password': return 'password';
		case 'keyboard-interactive': return 'keyboard-interactive';
	}
}

/**
 * Whether SSH config allows `publickey` or `password` authentication: `PubkeyAuthentication` or
 * `PasswordAuthentication` is not disabled and, when set, `PreferredAuthentications` lists the method.
 */
function allowsSSHAuthentication(resolved: ISSHResolvedConfig | undefined, method: 'publickey' | 'password'): boolean {
	const enabled = method === 'publickey' ? resolved?.pubkeyAuthentication : resolved?.passwordAuthentication;
	return enabled !== false && (!resolved?.preferredAuthentications || resolved.preferredAuthentications.includes(method));
}

/**
 * Callback invoked when the SSH server requests keyboard-interactive
 * authentication. The handler must eventually call `finish` with the
 * user's responses (or an empty array to fail this attempt).
 */
export type SSHKeyboardInteractivePromptHandler = (
	name: string,
	instructions: string,
	prompts: readonly ISSHKeyboardInteractivePrompt[],
	finish: (responses: readonly string[]) => void,
) => void;

export type SSHKeyPassphrasePromptHandler = (
	keyPath: string,
	finish: (passphrase: string | undefined) => void,
) => void;

/**
 * Callback invoked when the SSH server accepts `password` authentication and
 * no password was configured. `finish` receives `undefined` when the prompt
 * was cancelled.
 */
export type SSHPasswordPromptHandler = (
	finish: (password: string | undefined) => void,
) => void;

/** Returned by {@link toAuthMethod} when a prompt will supply the method to ssh2's callback later. */
const PROMPTING = Symbol('prompting');

/**
 * Translate a {@link SSHAuthAttempt} into the payload shape ssh2 expects in
 * its `authHandler` callback. Returns `undefined` when the attempt cannot be
 * realized because it needs a prompt handler that is not available, and
 * {@link PROMPTING} when a prompt is collecting the credential and will
 * invoke `callback` itself.
 *
 * The kbi case is the one place where we still need a callback-bridge: ssh2
 * calls our `prompt` with a `finish(string[])` and we hand the responses to
 * `kbiHandler`. Isolating that here keeps it out of the iteration loop below.
 */
function toAuthMethod(
	attempt: SSHAuthAttempt,
	kbiHandler: SSHKeyboardInteractivePromptHandler | undefined,
	keyPassphraseHandler: SSHKeyPassphrasePromptHandler | undefined,
	passwordHandler: SSHPasswordPromptHandler | undefined,
	callback: (next: AnyAuthMethod | false) => void,
): AnyAuthMethod | typeof PROMPTING | undefined {
	switch (attempt.type) {
		case 'publickey': {
			// Strip our internal `keyPath` metadata before handing to ssh2.
			const { keyPath: _kp, encrypted: _encrypted, ...payload } = attempt;
			if (attempt.encrypted) {
				if (!keyPassphraseHandler) {
					return undefined;
				}
				keyPassphraseHandler(attempt.keyPath, passphrase => {
					if (passphrase === undefined) {
						callback(false);
						return;
					}
					callback({ ...payload, passphrase });
				});
				return PROMPTING;
			}
			return payload;
		}
		case 'password': {
			const { username, password } = attempt;
			if (password !== undefined) {
				return { type: 'password', username, password };
			}
			if (!passwordHandler) {
				return undefined;
			}
			passwordHandler(response => callback(response === undefined ? false : { type: 'password', username, password: response }));
			return PROMPTING;
		}
		case 'agent':
		case 'none':
			return attempt;
		case 'keyboard-interactive': {
			if (!kbiHandler) {
				return undefined;
			}
			return {
				type: 'keyboard-interactive',
				username: attempt.username,
				prompt: (name, instructions, _lang, prompts, finish) => {
					const normalized = prompts.map(p => ({ prompt: p.prompt, echo: p.echo ?? true }));
					kbiHandler(name, instructions, normalized, responses => finish([...responses]));
				},
			};
		}
	}
}

/**
 * `agent` is a publickey-flavored method at the SSH protocol level — servers
 * advertise `publickey`, not `agent`, in `methodsLeft`. Returns true when the
 * server still has the underlying protocol method on offer.
 */
function isMethodAllowedByServer(attempt: SSHAuthAttempt, methodsLeft: AuthenticationType[] | null): boolean {
	if (!methodsLeft) {
		return true;
	}
	const protocolMethod: AuthenticationType = attempt.type === 'agent' ? 'publickey' : attempt.type;
	return methodsLeft.includes(protocolMethod);
}

/**
 * Build an ssh2 `authHandler` callback that walks the given attempts in order,
 * filtering by the server-advertised `methodsLeft` when ssh2 provides one.
 * Returns `false` when the queue is exhausted, which causes ssh2 to surface
 * an authentication failure to the caller.
 *
 * `kbiHandler` (when provided) is invoked by ssh2 if the server picks the
 * `keyboard-interactive` attempt, and is responsible for collecting
 * responses (e.g. by prompting the user). `keyPassphraseHandler` and
 * `passwordHandler` collect the passphrase of an encrypted key and a
 * password that was not configured, respectively.
 */
export function makeAuthHandler(
	attempts: readonly SSHAuthAttempt[],
	logService: ILogService,
	kbiHandler?: SSHKeyboardInteractivePromptHandler,
	keyPassphraseHandler?: SSHKeyPassphrasePromptHandler,
	passwordHandler?: SSHPasswordPromptHandler,
): (methodsLeft: AuthenticationType[] | null, partialSuccess: boolean, callback: (next: AnyAuthMethod | false) => void) => void {
	let index = 0;
	return (methodsLeft, _partialSuccess, callback) => {
		while (index < attempts.length) {
			const attempt = attempts[index++];
			if (!isMethodAllowedByServer(attempt, methodsLeft)) {
				logService.info(`${LOG_PREFIX} Skipping ${describeAuthAttempt(attempt)} — server only allows ${methodsLeft!.join(', ')}`);
				continue;
			}
			const method = toAuthMethod(attempt, kbiHandler, keyPassphraseHandler, passwordHandler, callback);
			if (!method) {
				logService.warn(`${LOG_PREFIX} ${describeAuthAttempt(attempt)} skipped: no prompt handler available`);
				continue;
			}
			logService.info(`${LOG_PREFIX} Trying auth: ${describeAuthAttempt(attempt)}`);
			if (method !== PROMPTING) {
				callback(method);
			}
			return;
		}
		logService.info(`${LOG_PREFIX} No more auth methods to try; giving up`);
		callback(false);
	};
}

function readSSHString(buffer: Buffer, offset: number): { value: string; offset: number } | undefined {
	if (offset + 4 > buffer.length) {
		return undefined;
	}
	const length = buffer.readUInt32BE(offset);
	const valueOffset = offset + 4;
	const nextOffset = valueOffset + length;
	if (nextOffset > buffer.length) {
		return undefined;
	}
	return { value: buffer.toString('utf8', valueOffset, nextOffset), offset: nextOffset };
}

function isEncryptedPrivateKey(key: Buffer): boolean {
	const text = key.toString('utf8');
	if (/-----BEGIN ENCRYPTED PRIVATE KEY-----/.test(text) || /Proc-Type:\s*4,ENCRYPTED/i.test(text)) {
		return true;
	}
	const openSSHKey = /-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]+?)-----END OPENSSH PRIVATE KEY-----/.exec(text);
	if (!openSSHKey) {
		return false;
	}
	const data = Buffer.from(openSSHKey[1].replace(/\s+/g, ''), 'base64');
	const magic = Buffer.from('openssh-key-v1\0', 'utf8');
	if (data.length < magic.length || !data.subarray(0, magic.length).equals(magic)) {
		return false;
	}
	const cipher = readSSHString(data, magic.length);
	return !!cipher && cipher.value !== 'none';
}

function sshExec(client: SSHClient, command: string, opts?: { ignoreExitCode?: boolean; input?: string }): Promise<{ stdout: string; stderr: string; code: number }> {
	return new Promise<{ stdout: string; stderr: string; code: number }>((resolve, reject) => {
		client.exec(command, (err: Error | undefined, stream: SSHChannel) => {
			if (err) {
				reject(err);
				return;
			}

			let stdout = '';
			let stderr = '';
			let settled = false;

			const finish = (error: Error | undefined, code: number | undefined) => {
				if (settled) {
					return;
				}
				settled = true;
				if (error) {
					reject(error);
					return;
				}
				if (code !== 0 && !opts?.ignoreExitCode) {
					reject(new Error(`SSH command failed (exit ${code}): ${command}\nstderr: ${stderr}`));
				} else {
					resolve({ stdout, stderr, code: code ?? 0 });
				}
			};

			stream.on('data', (data: Buffer) => { stdout += data.toString(); });
			stream.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });
			stream.on('error', (streamErr: Error) => finish(streamErr, undefined));
			stream.on('close', (code: number) => finish(undefined, code));
			if (opts?.input !== undefined) {
				stream.end(opts.input);
			}
		});
	});
}

/** Create a bound exec function for the given SSH client. */
function bindSshExec(client: SSHClient): (command: string, opts?: { ignoreExitCode?: boolean }) => Promise<{ stdout: string; stderr: string; code: number }> {
	return (command, opts) => sshExec(client, command, opts);
}

function startRemoteAgentHost(
	client: SSHClient,
	logService: ILogService,
	cliBin: string | undefined,
	serverDataFolderName: string | undefined,
	commandOverride?: string,
	telemetryLevel = TelemetryConfiguration.OFF,
): Promise<{ port: number; connectionToken: string | undefined; pid: number | undefined; stream: SSHChannel }> {
	return new Promise((resolve, reject) => {
		if (!commandOverride && (!cliBin || !serverDataFolderName)) {
			reject(new Error(`${LOG_PREFIX} startRemoteAgentHost requires either a cliBin+serverDataFolderName pair or a commandOverride`));
			return;
		}
		const validatedTelemetryLevel = validateAgentHostTelemetryLevel(telemetryLevel);
		const baseCmd = commandOverride ?? buildAgentHostBaseCommand(cliBin!, serverDataFolderName!, validatedTelemetryLevel);
		// Wrap in a login shell so the agent host process inherits the
		// user's PATH and environment from ~/.bash_profile / ~/.bashrc
		// (ssh2 exec runs a non-interactive non-login shell by default).
		// Echo the PID so we can record it for process reuse detection.
		const cmd = `bash -l -c ${shellEscape(`echo VSCODE_PID=$$ && export ${AgentHostTelemetryLevelEnvKey}=${validatedTelemetryLevel} && exec ${baseCmd}`)}`;
		logService.info(`${LOG_PREFIX} Starting remote agent host: ${cmd}`);

		client.exec(cmd, (err: Error | undefined, stream: SSHChannel) => {
			if (err) {
				reject(err);
				return;
			}

			let resolved = false;
			let outputBuf = '';
			let pid: number | undefined;

			const timeout = setTimeout(() => {
				if (!resolved) {
					resolved = true;
					reject(new Error(`${LOG_PREFIX} Timed out waiting for agent host to start.\noutput so far: ${redactToken(outputBuf)}`));
				}
			}, 60_000);

			const checkForOutput = () => {
				const clean = removeAnsiEscapeCodes(outputBuf);
				if (pid === undefined) {
					const pidMatch = clean.match(/VSCODE_PID=(\d+)/);
					if (pidMatch) {
						pid = parseInt(pidMatch[1], 10);
						logService.info(`${LOG_PREFIX} Remote agent host PID: ${pid}`);
					}
				}

				if (!resolved) {
					const match = extractAgentHostWebSocketURL(clean);
					if (match) {
						resolved = true;
						clearTimeout(timeout);
						logService.info(`${LOG_PREFIX} Remote agent host listening on port ${match.port}`);
						resolve({ port: match.port, connectionToken: match.token, pid, stream });
					}
				}
			};

			stream.stderr.on('data', (data: Buffer) => {
				const text = data.toString();
				outputBuf += text;
				logService.trace(`${LOG_PREFIX} remote stderr: ${redactToken(text.trimEnd())}`);
				checkForOutput();
			});

			stream.on('data', (data: Buffer) => {
				const text = data.toString();
				outputBuf += text;
				logService.trace(`${LOG_PREFIX} remote stdout: ${redactToken(text.trimEnd())}`);
				checkForOutput();
			});

			stream.on('error', (streamErr: Error) => {
				if (!resolved) {
					resolved = true;
					clearTimeout(timeout);
					reject(streamErr);
				}
			});

			stream.on('close', (code: number) => {
				if (!resolved) {
					resolved = true;
					clearTimeout(timeout);
					reject(new Error(`${LOG_PREFIX} Agent host process exited with code ${code} before becoming ready.\noutput: ${redactToken(outputBuf)}`));
				}
			});
		});
	});
}

/**
 * Open an SSH forwarded-out (`direct-tcpip`) channel to a TCP endpoint on the
 * remote host — used for `tcp`-typed agent host endpoints.
 */
function openForwardOutChannel(client: SSHClient, dstHost: string, dstPort: number): Promise<SSHChannel> {
	return new Promise((resolve, reject) => {
		client.forwardOut('127.0.0.1', 0, dstHost, dstPort, (err: Error | undefined, channel: SSHChannel) => {
			if (err) {
				reject(err);
				return;
			}
			resolve(channel);
		});
	});
}

/**
 * Open a raw byte-relay channel to a `socket`-typed agent host endpoint by
 * executing the remote CLI's `agent relay <instance-id>` command. Per the
 * CLI contract, the process relays raw bytes between its stdin/stdout and
 * the exact endpoint's listening socket, so the exec stream itself is the
 * duplex channel WebSocket framing runs over.
 */
function openRelayExecChannel(client: SSHClient, command: string, logService: ILogService): Promise<SSHChannel> {
	return new Promise((resolve, reject) => {
		client.exec(command, (err: Error | undefined, stream: SSHChannel) => {
			if (err) {
				reject(err);
				return;
			}
			stream.stderr.on('data', (data: Buffer) => {
				logService.trace(`${LOG_PREFIX} agent relay stderr: ${redactToken(data.toString().trimEnd())}`);
			});
			resolve(stream);
		});
	});
}

/**
 * Run WebSocket framing (via the `ws` library) over an already-open duplex
 * SSH channel. Shared by both `tcp` (forwardOut) and `socket` (relay exec)
 * endpoint kinds so there is exactly one place that speaks the agent host's
 * WebSocket protocol.
 */
function createWebSocketOverChannel(
	nativeRequire: NodeJS.Require,
	channel: SSHChannel,
	urlHost: string,
	urlPort: number,
	connectionToken: string | undefined,
	logService: ILogService,
	onMessage: (data: string) => void,
	onClose: () => void,
	onActivity: () => void,
): Promise<{ send: (data: string) => void; close: () => void }> {
	return new Promise((resolve, reject) => {
		const WS = nativeRequire('ws') as typeof WebSocket;
		let url = `ws://${urlHost}:${urlPort}`;
		if (connectionToken) {
			url += `?tkn=${encodeURIComponent(connectionToken)}`;
		}

		// The SSH channel (or relay exec stream) is a duplex stream compatible
		// with ws's createConnection, but our minimal SSHChannel interface
		// doesn't carry the full Node Duplex shape.
		const ws = new WS(url, { createConnection: (() => channel) as unknown as WebSocket.ClientOptions['createConnection'] });
		const activity = new RelayActivityReporter(onActivity);

		ws.on('open', () => {
			logService.info(`${LOG_PREFIX} WebSocket relay connected to remote agent host`);
			// ws subscribed to 'data' before emitting 'open', so this runs after it relays any message the chunk completes.
			const onChannelData = () => activity.dataReceived();
			const stopReportingActivity = () => channel.removeListener('data', onChannelData);
			channel.on('data', onChannelData);
			ws.once('close', stopReportingActivity);
			resolve({
				send: (data: string) => {
					if (ws.readyState === ws.OPEN) {
						ws.send(data);
					}
				},
				close: () => {
					// Stop now: bytes arrive until the close handshake ends, and a replacement relay reuses this connection ID.
					stopReportingActivity();
					ws.close();
				},
			});
		});

		ws.on('message', (data: WebSocket.RawData) => {
			activity.messageReceived();
			if (Array.isArray(data)) {
				onMessage(Buffer.concat(data).toString());
			} else if (data instanceof ArrayBuffer) {
				onMessage(Buffer.from(new Uint8Array(data)).toString());
			} else {
				onMessage(data.toString());
			}
		});

		ws.on('close', onClose);

		ws.on('error', (wsErr: unknown) => {
			logService.warn(`${LOG_PREFIX} WebSocket relay error: ${wsErr instanceof Error ? wsErr.message : String(wsErr)}`);
			reject(wsErr);
		});
	});
}

/**
 * Create a WebSocket relay to an exact agent host endpoint. Supports both
 * `tcp` endpoints (via SSH `forwardOut`) and `socket` endpoints (via the
 * remote CLI's `agent relay` raw byte relay); the WebSocket framing itself
 * runs identically over either channel kind. Keeps a single SSH client for
 * both discovery and the data channel.
 */
async function createWebSocketRelayForEndpoint(
	nativeRequire: NodeJS.Require,
	client: SSHClient,
	endpoint: AgentHostEndpointAddress,
	relayCliBin: string,
	relayCliDataDir: string,
	relayInstanceId: string,
	relayUserDataPath: string,
	connectionToken: string | undefined,
	logService: ILogService,
	onMessage: (data: string) => void,
	onClose: () => void,
	onActivity: () => void,
): Promise<{ send: (data: string) => void; close: () => void }> {
	let channel: SSHChannel;
	let urlHost: string;
	let urlPort: number;
	if (endpoint.type === 'tcp') {
		channel = await openForwardOutChannel(client, endpoint.host, endpoint.port);
		urlHost = endpoint.host;
		urlPort = endpoint.port;
	} else {
		const command = buildAgentRelayCommand(relayCliBin, relayCliDataDir, relayInstanceId, relayUserDataPath);
		logService.info(`${LOG_PREFIX} Opening agent relay channel: ${command}`);
		channel = await openRelayExecChannel(client, command, logService);
		// The relay exec stream bypasses real TCP dialing entirely (the
		// `createConnection` override above), so this host/port pair is never
		// actually dialed — it only needs to form a syntactically valid
		// `ws://` URL for the `ws` library to parse.
		urlHost = '127.0.0.1';
		urlPort = 1;
	}
	return createWebSocketOverChannel(nativeRequire, channel, urlHost, urlPort, connectionToken, logService, onMessage, onClose, onActivity);
}

function sanitizeConfig(config: ISSHAgentHostConfig): ISSHAgentHostConfigSanitized {
	const { password: _p, privateKeyPath: _k, ...sanitized } = config;
	return sanitized;
}

/**
 * Shared SSH session state. Renderer protocol clients acquire independent relay
 * leases from this session so no two clients ever share an AHP socket.
 */
class SSHConnection extends Disposable {
	private readonly _onDidClose = new Emitter<void>();
	readonly onDidClose = this._onDidClose.event;

	readonly config: ISSHAgentHostConfigSanitized;
	private _closed = false;
	private readonly _sshCloseListener = () => {
		this._logService.info(`${LOG_PREFIX} SSH client closed for ${this.address}; disposing session`);
		this.dispose();
	};
	private readonly _sshErrorListener = (err?: Error) => {
		this._logService.info(`${LOG_PREFIX} SSH client error for ${this.address}: ${err instanceof Error ? err.message : String(err)}; disposing session`);
		this.dispose();
	};

	constructor(
		fullConfig: ISSHAgentHostConfig,
		readonly connectionKey: string,
		readonly address: string,
		readonly name: string,
		readonly connectionToken: string | undefined,
		/** Exact endpoint address (TCP host/port or remote socket path) this connection is attached to. */
		readonly endpoint: AgentHostEndpointAddress,
		/** Registry-discovered server type, when known (unset for the `remoteAgentHostCommand` override path). */
		readonly serverType: AgentHostServerType | undefined,
		/** Registry `instanceId`, when known (`'override'` sentinel for the `remoteAgentHostCommand` override path). */
		readonly instanceId: string,
		/** Whether this desktop spawned the backing process (`managed`) or attached to one already running (`external`). */
		readonly lifecycle: SSHAgentHostLifecycle,
		/** Resolved remote CLI binary path; empty for the `remoteAgentHostCommand` override path (not applicable). */
		readonly cliBin: string,
		/** Resolved remote CLI data dir; empty for the `remoteAgentHostCommand` override path (not applicable). */
		readonly cliDataDir: string,
		/** Remote user-data path the endpoint registry was resolved against; empty for the `remoteAgentHostCommand` override path (not applicable). */
		readonly userDataPath: string,
		readonly sshClient: SSHClient,
		private readonly _remoteStream: SSHChannel | undefined,
		private readonly _logService: ILogService,
		private readonly _disposeJump: (client: SSHClient) => void,
	) {
		super();

		this.config = sanitizeConfig(fullConfig);

		// Register cleanup first so it fires _onDidClose *before* the Emitter is disposed.
		this._register(toDisposable(() => {
			if (this._closed) {
				return;
			}
			this._closed = true;
			sshClient.removeListener('close', this._sshCloseListener);
			sshClient.removeListener('error', this._sshErrorListener);
			this._remoteStream?.close();
			sshClient.end();
			this._disposeJump(sshClient);
			this._onDidClose.fire();
		}));

		this._register(this._onDidClose);

		sshClient.on('close', this._sshCloseListener);
		sshClient.on('error', this._sshErrorListener);
	}
}

class SSHRelayLease extends Disposable {
	private readonly _onDidClose = new Emitter<void>();
	readonly onDidClose = this._onDidClose.event;
	private _released = false;
	private _physicalCloseNotified = false;

	constructor(
		readonly connectionId: string,
		readonly session: SSHConnection,
		private readonly _relay: { send: (data: string) => void; close: () => void },
	) {
		super();
		this._register(toDisposable(() => {
			this._released = true;
			this._relay.close();
			this._onDidClose.fire();
		}));
		this._register(this._onDidClose);
	}

	relaySend(data: string): void {
		this._relay.send(data);
	}

	notifyPhysicalClose(): boolean {
		if (this._released || this._physicalCloseNotified) {
			return false;
		}
		this._physicalCloseNotified = true;
		return true;
	}
}

export class SSHRemoteAgentHostMainService extends Disposable implements ISSHRemoteAgentHostMainService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeConnections = this._register(new Emitter<void>());
	readonly onDidChangeConnections: Event<void> = this._onDidChangeConnections.event;

	private readonly _onDidCloseConnection = this._register(new Emitter<string>());
	readonly onDidCloseConnection: Event<string> = this._onDidCloseConnection.event;

	private readonly _onDidReportConnectProgress = this._register(new Emitter<ISSHConnectProgress>());
	readonly onDidReportConnectProgress: Event<ISSHConnectProgress> = this._onDidReportConnectProgress.event;

	private readonly _onDidRelayMessage = this._register(new Emitter<IRelayMessage>());
	readonly onDidRelayMessage: Event<IRelayMessage> = this._onDidRelayMessage.event;

	private readonly _onDidRelayActivity = this._register(new Emitter<string>());
	readonly onDidRelayActivity: Event<string> = this._onDidRelayActivity.event;

	private readonly _onDidRelayClose = this._register(new Emitter<string>());
	readonly onDidRelayClose: Event<string> = this._onDidRelayClose.event;

	private readonly _onDidRequestKeyboardInteractive = this._register(new Emitter<ISSHKeyboardInteractiveRequest>());
	readonly onDidRequestKeyboardInteractive: Event<ISSHKeyboardInteractiveRequest> = this._onDidRequestKeyboardInteractive.event;

	private readonly _onDidCancelKeyboardInteractive = this._register(new Emitter<string>());
	readonly onDidCancelKeyboardInteractive: Event<string> = this._onDidCancelKeyboardInteractive.event;

	private readonly _onDidRequestEndpointSelection = this._register(new Emitter<ISSHEndpointSelectionRequest>());
	readonly onDidRequestEndpointSelection: Event<ISSHEndpointSelectionRequest> = this._onDidRequestEndpointSelection.event;

	private readonly _onDidCancelEndpointSelection = this._register(new Emitter<string>());
	readonly onDidCancelEndpointSelection: Event<string> = this._onDidCancelEndpointSelection.event;

	private readonly _onDidRequestHostKeyVerification = this._register(new Emitter<ISSHHostKeyVerificationRequest>());
	readonly onDidRequestHostKeyVerification: Event<ISSHHostKeyVerificationRequest> = this._onDidRequestHostKeyVerification.event;

	private readonly _onDidCancelHostKeyVerification = this._register(new Emitter<string>());
	readonly onDidCancelHostKeyVerification: Event<string> = this._onDidCancelHostKeyVerification.event;

	private readonly _onDidAnnounceHostKeys = this._register(new Emitter<ISSHHostKeysAnnouncement>());
	readonly onDidAnnounceHostKeys: Event<ISSHHostKeysAnnouncement> = this._onDidAnnounceHostKeys.event;

	/**
	 * Pending keyboard-interactive prompts awaiting a response from the renderer.
	 * Keyed by `requestId`. Each entry can either finish the ssh2 prompt with
	 * responses or cancel the owning connect attempt when the user dismisses it.
	 */
	private readonly _pendingKbiRequests = new Map<string, { finish: (responses: readonly string[]) => void; cancelConnect: () => void }>();
	private _kbiRequestCounter = 0;

	/**
	 * Pending endpoint-selection prompts awaiting a response from the
	 * renderer. Keyed by `requestId`; resolved with the user's choice, or
	 * `undefined` on cancellation (rejects the owning connect attempt).
	 */
	private readonly _pendingEndpointSelections = new Map<string, (selection: ISSHEndpointSelection | undefined) => void>();
	private _endpointSelectionCounter = 0;

	/**
	 * Pending host key verifications awaiting a verdict from the renderer,
	 * keyed by `requestId`. Every entry must eventually be settled — leaving
	 * one unanswered suspends the SSH handshake until the deadline elapses.
	 *
	 * `onUserDenied` lets the owning connect attempt distinguish "the renderer
	 * refused this key" from any other handshake failure, so it can surface a
	 * clean error instead of ssh2's internal wording.
	 */
	private readonly _pendingHostKeyRequests = new Map<string, { verify: (trusted: boolean) => void; onUserDenied?: () => void }>();
	private _hostKeyRequestCounter = 0;

	private readonly _connections = this._register(new DisposableMap<string, SSHConnection>());
	private readonly _relayLeases = this._register(new DisposableMap<string, SSHRelayLease>());
	private readonly _pendingSessions = new Map<string, Promise<SSHConnection>>();
	private readonly _pendingReconnects = new Map<string, Promise<ISSHConnectResult>>();
	private readonly _pendingRelayAcquisitions = new Map<SSHConnection, number>();
	private readonly _replacements = new Map<string, string>();

	private _nativeRequire: NodeJS.Require | undefined;
	private readonly _proxies = this._register(new DisposableMap<SSHClient, SSHProxyCommand>());
	private readonly _jumpProxies = this._register(new DisposableMap<SSHClient, SSHProxyJump>());

	/**
	 * Override hook for tests to shorten the relay-creation timeout used on
	 * relay-acquisition path. See {@link RECONNECT_RELAY_TIMEOUT_MS}.
	 */
	protected relayCreationTimeoutMs: number = RECONNECT_RELAY_TIMEOUT_MS;

	constructor(
		@ILogService private readonly _logService: ILogService,
		@IProductService private readonly _productService: IProductService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IConfigurationService private readonly _configurationService?: IConfigurationService,
		private readonly _jumpFactory: { create: typeof createSSHProxyJump } = { create: createSSHProxyJump },
	) {
		super();
	}

	/**
	 * Lazily load a `require` function for native modules (`ssh2`, `ws`).
	 * Uses a dynamic `import('node:module')` so the module is only resolved
	 * when actually needed at runtime — not at file-load time. This matters
	 * because tests override the methods that call this and never trigger
	 * the import, avoiding issues with Electron's ESM loader which cannot
	 * resolve `node:` specifiers.
	 */
	protected async _getNativeRequire(): Promise<NodeJS.Require> {
		if (!this._nativeRequire) {
			const nodeModule = await import('node:module');
			this._nativeRequire = nodeModule.createRequire(import.meta.url);
		}
		return this._nativeRequire;
	}

	async connect(config: ISSHAgentHostConfig, expectedConnectionId?: string): Promise<ISSHConnectResult> {
		return encodingSSHConnectFailureCode(this._connectSession(computeSSHConnectionKey(config), () => this._connect(config), expectedConnectionId));
	}

	private async _connectSession(connectionKey: string, createSession: () => Promise<SSHConnection>, expectedConnectionId?: string): Promise<ISSHConnectResult> {
		const existing = this._connections.get(connectionKey);
		if (existing) {
			return this._acquireRelay(existing, expectedConnectionId);
		}
		const pending = this._pendingSessions.get(connectionKey);
		if (pending) {
			return pending.then(session => this._acquireRelay(session, expectedConnectionId));
		}
		const connect = createSession();
		this._pendingSessions.set(connectionKey, connect);
		void connect.finally(() => {
			if (this._pendingSessions.get(connectionKey) === connect) {
				this._pendingSessions.delete(connectionKey);
			}
		}).catch(() => { /* The caller observes the original rejection. */ });
		return connect.then(session => this._acquireRelay(session, expectedConnectionId));
	}

	private async _connect(config: ISSHAgentHostConfig, resolvedConfig?: ISSHResolvedConfig): Promise<SSHConnection> {
		const connectionKey = computeSSHConnectionKey(config);

		this._logService.info(`${LOG_PREFIX} Connecting to ${connectionKey}`);
		const displayHost = config.sshConfigHost ?? `${config.username}@${config.host}`;
		let sshClient: SSHClient | undefined;
		// The stage reached so far, recorded on a failure that has no more specific code.
		let failureCode: SSHConnectFailureCode = SSHConnectFailureCode.Connection;

		try {
			const reportProgress = (message: string) => {
				this._onDidReportConnectProgress.fire({ connectionKey, message });
			};

			// 1. Establish SSH connection
			reportProgress(localize('sshProgressConnecting', "Establishing SSH connection..."));
			sshClient = await this._connectSSH(config, connectionKey, resolvedConfig);
			failureCode = SSHConnectFailureCode.AgentHost;

			let endpoint: AgentHostEndpointAddress;
			let connectionToken: string | undefined;
			let serverType: AgentHostServerType | undefined;
			let instanceId: string;
			let lifecycle: SSHAgentHostLifecycle;
			let cliBin = '';
			let cliDataDir = '';
			let userDataPath = '';
			let agentStream: SSHChannel | undefined;

			if (config.remoteAgentHostCommand) {
				// Dev override: a custom command bypasses the shared endpoint
				// registry entirely — there is no resolved CLI binary to run
				// `agent endpoints` with, and the override command need not
				// even be our CLI. The command is executed verbatim with no
				// arguments appended; launch restrictions such as telemetry
				// level are supplied through its environment. Always start a
				// fresh process (requirement 6).
				this._logService.info(`${LOG_PREFIX} Using custom agent host command: ${config.remoteAgentHostCommand}; skipping endpoint discovery/selection`);
				reportProgress(localize('sshProgressStartingAgent', "Starting remote agent host..."));
				const result = await this._startRemoteAgentHost(sshClient, undefined, undefined, config.remoteAgentHostCommand, this._effectiveTelemetryLevel);
				endpoint = { type: 'tcp', host: '127.0.0.1', port: result.port };
				connectionToken = result.connectionToken;
				agentStream = result.stream;
				serverType = undefined;
				instanceId = 'override';
				lifecycle = 'managed';
			} else {
				// 2. Resolve the remote CLI first — every registry command
				// (`agent endpoints`/`agent host`/`agent relay`) needs it.
				failureCode = SSHConnectFailureCode.CliInstall;
				const { stdout: unameS } = await sshExec(sshClient, 'uname -s');
				const { stdout: unameM } = await sshExec(sshClient, 'uname -m');
				const platform = resolveRemotePlatform(unameS, unameM);
				if (!platform) {
					throw new Error(`${LOG_PREFIX} Unsupported remote platform: ${unameS.trim()} ${unameM.trim()}`);
				}
				this._logService.info(`${LOG_PREFIX} Remote platform: ${platform.os}-${platform.arch}`);
				reportProgress(localize('sshProgressInstallingCLI', "Checking remote CLI installation..."));
				const proxyEnvironment = this._getDownloadProxyEnvironment(connectionKey);
				const cliInstallation = await this._ensureCLIInstalled(sshClient, platform, reportProgress, proxyEnvironment);
				cliBin = cliInstallation.cliBin;
				cliDataDir = getRemoteCLIDataDir(this._serverDataFolderName);

				// 3. Discover every live endpoint on the remote via the shared registry.
				failureCode = SSHConnectFailureCode.AgentHost;
				reportProgress(localize('sshProgressCheckingAgent', "Checking for existing agent hosts..."));
				const exec = bindSshExec(sshClient);
				const initial = await runAgentEndpoints(exec, cliBin, cliDataDir);
				userDataPath = initial.userDataPath;
				const live = await filterLiveAgentHostEndpoints(exec, initial.endpoints);
				const editors = live.filter(e => e.type === 'editor');
				const standalones = live.filter(e => isShareableAgentHostEndpoint(e, this._quality));

				const spawnDedicated = async (): Promise<IAgentHostEndpointMetadata> => {
					const spawnCommand = buildAgentHostSpawnCommand(cliBin, this._serverDataFolderName, userDataPath, this._effectiveTelemetryLevel);
					reportProgress(localize('sshProgressStartingAgent', "Starting remote agent host..."));
					this._logService.info(`${LOG_PREFIX} Spawning dedicated standalone agent host: ${spawnCommand}`);
					// Fire-and-forget: the spawned process is self-managed via
					// --idle-timeout and outlives this exec channel, so we must
					// not await its stream closing — only poll the registry for
					// the new entry it publishes.
					// Keep proxy credentials out of the SSH exec command and process arguments. A POSIX
					// script on stdin also works when the account's login shell is csh or tcsh.
					const spawn = proxyEnvironment
						? sshExec(sshClient, 'sh -s', { ignoreExitCode: true, input: `${proxyEnvironment}\nexec ${spawnCommand}\n` })
						: exec(spawnCommand, { ignoreExitCode: true });
					spawn.catch(err => {
						this._logService.warn(`${LOG_PREFIX} Spawn command for dedicated agent host reported an error: ${err instanceof Error ? err.message : String(err)}`);
					});
					reportProgress(localize('sshProgressAwaitingAgent', "Waiting for the new agent host to register..."));
					return waitForNewStandaloneEndpoint(exec, cliBin, cliDataDir, userDataPath, live, {
						timeoutMs: getNewAgentHostRegistrationTimeoutMs(cliInstallation.installed),
						progress: elapsedMs => reportProgress(localize('sshProgressStillAwaitingAgent', "Waiting for the new agent host to register... ({0} seconds elapsed)", Math.floor(elapsedMs / 1000))),
						logFile: getRemoteAgentHostLogFile(this._serverDataFolderName, this._quality),
					});
				};

				// Deterministic dedicated (standalone) selection: reuse a live
				// standalone (newest-published first, matching the CLI)
				// when one exists, or spawn a new
				// dedicated one otherwise. Shared by the stored-preference
				// paths below and the silent/background reconnect policy —
				// neither ever opens the picker.
				const selectDedicated = async (): Promise<{ chosen: IAgentHostEndpointMetadata; lifecycle: SSHAgentHostLifecycle }> => {
					const chosen = selectAgentHostEndpoint(live, this._quality, 'dedicated');
					return chosen ? { chosen, lifecycle: 'external' } : { chosen: await spawnDedicated(), lifecycle: 'managed' };
				};

				// Selection policy (requirement 2): with no editor entries,
				// reuse a live standalone deterministically when exactly one
				// exists, otherwise spawn (zero) or prompt (multiple). With
				// any editor entry present, always prompt among every live
				// endpoint plus "spawn", since silent reuse could otherwise
				// steal a session out from under another open editor window.
				//
				// A renderer-supplied `config.preferredAgentLocation` (the
				// stored `IRemoteAgentHostLocationPreferenceService` choice
				// for this host, threaded in from the renderer before this
				// connect/reconnect call) is explicit consent and takes
				// priority over everything below, including
				// `userInitiated`: a stored `editor` preference lets even a
				// silent/background reconnect land on a live `editor`-owned
				// endpoint (falling back to dedicated selection — without
				// mutating the stored preference — if none is live), and a
				// stored `dedicated` preference always selects dedicated.
				// Neither ever emits an endpoint-selection request, since
				// the choice is already known.
				//
				// Without a stored preference, the previous behavior is
				// unchanged: a silent/background reconnect (`config.userInitiated
				// === false`, e.g. the startup/auto-reconnect path) must
				// never open the picker and must never silently attach to
				// an `editor`-owned endpoint — it deterministically reuses a
				// live `standalone` when one exists, or spawns a new
				// dedicated one otherwise. A user-initiated connect with no
				// stored preference still shows the picker when an editor
				// entry exists, giving the renderer's preference-resolution
				// flow (see `_resolveEndpointSelection`) a chance to prompt
				// and persist a fresh choice.
				const selectEndpoint = async (): Promise<{ chosen: IAgentHostEndpointMetadata; lifecycle: SSHAgentHostLifecycle }> => {
					if (config.preferredAgentLocation === 'editor') {
						const chosen = selectAgentHostEndpoint(live, this._quality, 'editor');
						return chosen ? { chosen, lifecycle: 'external' } : { chosen: await spawnDedicated(), lifecycle: 'managed' };
					}
					if (config.preferredAgentLocation === 'dedicated') {
						return selectDedicated();
					}
					if (config.userInitiated === false) {
						return selectDedicated();
					}
					if (editors.length === 0) {
						if (standalones.length === 0) {
							return { chosen: await spawnDedicated(), lifecycle: 'managed' };
						}
						if (standalones.length === 1) {
							return { chosen: standalones[0], lifecycle: 'external' };
						}
						reportProgress(localize('sshProgressAwaitingSelection', "Waiting for endpoint selection..."));
						const selection = await this._requestEndpointSelection(sshClient!, connectionKey, displayHost, standalones);
						if (selection.kind === 'spawn') {
							return { chosen: await spawnDedicated(), lifecycle: 'managed' };
						}
						const found = standalones.find(e => isSameAgentHostEndpointIdentity(e, selection));
						if (!found) {
							throw new Error(`${LOG_PREFIX} Selected agent host endpoint is no longer available`);
						}
						return { chosen: found, lifecycle: 'external' };
					}
					reportProgress(localize('sshProgressAwaitingSelection', "Waiting for endpoint selection..."));
					const selection = await this._requestEndpointSelection(sshClient!, connectionKey, displayHost, live);
					if (selection.kind === 'spawn') {
						return { chosen: await spawnDedicated(), lifecycle: 'managed' };
					}
					const found = live.find(e => isSameAgentHostEndpointIdentity(e, selection));
					if (!found) {
						throw new Error(`${LOG_PREFIX} Selected agent host endpoint is no longer available`);
					}
					// Both a chosen editor and a chosen (reused) standalone
					// become this desktop's primary, externally-owned
					// connection — neither is killed or replaced (requirement 5).
					return { chosen: found, lifecycle: 'external' };
				};

				const selected = await selectEndpoint();
				endpoint = selected.chosen.endpoint;
				connectionToken = selected.chosen.connectionToken;
				serverType = selected.chosen.type;
				instanceId = selected.chosen.instanceId;
				lifecycle = selected.lifecycle;
			}

			// 4. Retain the exact selected endpoint in the shared SSH session.
			const address = connectionKey;
			const conn = new SSHConnection(
				config,
				connectionKey,
				address,
				config.name,
				connectionToken,
				endpoint,
				serverType,
				instanceId,
				lifecycle,
				cliBin,
				cliDataDir,
				userDataPath,
				sshClient,
				agentStream,
				this._logService,
				client => this._jumpProxies.deleteAndDispose(client),
			);

			Event.once(conn.onDidClose)(() => {
				if (this._connections.get(connectionKey) === conn) {
					this._connections.deleteAndDispose(connectionKey);
					for (const [connectionId, lease] of this._relayLeases) {
						if (lease.session === conn) {
							this._relayLeases.deleteAndLeak(connectionId);
							lease.dispose();
							for (const [supersededId, replacementId] of this._replacements) {
								if (supersededId === connectionId || replacementId === connectionId) {
									this._replacements.delete(supersededId);
								}
							}
							this._onDidRelayClose.fire(connectionId);
							this._onDidCloseConnection.fire(connectionId);
						}
					}
					this._onDidChangeConnections.fire();
				}
			});

			this._connections.set(connectionKey, conn);
			sshClient = undefined; // ownership transferred to SSHConnection

			this._onDidChangeConnections.fire();

			return conn;

		} catch (err) {
			setSSHConnectFailureCode(err, failureCode);
			sshClient?.end();
			if (sshClient) {
				this._jumpProxies.deleteAndDispose(sshClient);
			}
			if (!(err instanceof CancellationError)) {
				this._logService.error(`${LOG_PREFIX} Failed to connect to ${displayHost}`, err);
			}
			throw err;
		}
	}


	async disconnect(host: string): Promise<void> {
		for (const [key, conn] of this._connections) {
			if (key === host) {
				conn.dispose();
				return;
			}
		}
		await this.releaseRelay(host);
	}

	async relaySend(connectionId: string, message: string): Promise<void> {
		this._relayLeases.get(connectionId)?.relaySend(message);
	}

	async releaseRelay(connectionId: string): Promise<void> {
		this._releaseRelay(connectionId);
	}

	private _releaseRelay(connectionId: string, notifyRenderer = true): void {
		const lease = this._relayLeases.deleteAndLeak(connectionId);
		if (!lease) {
			return;
		}
		lease.dispose();
		this._pruneReplacements();
		if (notifyRenderer) {
			this._onDidRelayClose.fire(connectionId);
			this._onDidCloseConnection.fire(connectionId);
		}
		if (this._canDisposeSession(lease.session)) {
			lease.session.dispose();
		}
		this._onDidChangeConnections.fire();
	}

	private async _acquireRelay(session: SSHConnection, expectedConnectionId?: string): Promise<ISSHConnectResult> {
		if (expectedConnectionId) {
			const pending = this._pendingReconnects.get(expectedConnectionId);
			if (pending) {
				return pending;
			}
			const previous = this._relayLeases.get(expectedConnectionId);
			if (previous?.session === session) {
				const reconnect = this._createRelayLease(session).then(result => {
					this._replacements.set(expectedConnectionId, result.connectionId);
					this._releaseRelay(expectedConnectionId, false);
					return result;
				});
				this._pendingReconnects.set(expectedConnectionId, reconnect);
				void reconnect.finally(() => {
					if (this._pendingReconnects.get(expectedConnectionId) === reconnect) {
						this._pendingReconnects.delete(expectedConnectionId);
					}
				}).catch(() => { /* The caller observes the original rejection. */ });
				return reconnect;
			}
			const replacement = this._getCurrentLease(expectedConnectionId);
			if (replacement?.session === session) {
				return this._toResult(replacement);
			}
		}
		return this._createRelayLease(session);
	}

	private _getCurrentLease(connectionId: string): SSHRelayLease | undefined {
		let currentId = connectionId;
		const visited = new Set<string>();
		while (!visited.has(currentId)) {
			visited.add(currentId);
			const lease = this._relayLeases.get(currentId);
			if (lease) {
				return lease;
			}
			const replacement = this._replacements.get(currentId);
			if (!replacement) {
				return undefined;
			}
			currentId = replacement;
		}
		return undefined;
	}

	private _pruneReplacements(): void {
		for (const connectionId of this._replacements.keys()) {
			if (!this._getCurrentLease(connectionId)) {
				this._replacements.delete(connectionId);
			}
		}
	}

	private async _createRelayLease(session: SSHConnection): Promise<ISSHConnectResult> {
		const connectionId = generateUuid();
		let lease: SSHRelayLease | undefined;
		const timeoutMs = this.relayCreationTimeoutMs;
		let timedOut = false;
		let relay: { send: (data: string) => void; close: () => void } | undefined;
		this._pendingRelayAcquisitions.set(session, (this._pendingRelayAcquisitions.get(session) ?? 0) + 1);
		try {
			let acceptRelay = true;
			const relayPromise = this._createWebSocketRelay(
				session.sshClient, session.endpoint, session.cliBin, session.cliDataDir, session.instanceId, session.userDataPath, session.connectionToken,
				data => this._onDidRelayMessage.fire({ connectionId, data }),
				() => {
					if (lease?.notifyPhysicalClose()) {
						this._onDidRelayClose.fire(connectionId);
					}
				},
				() => this._onDidRelayActivity.fire(connectionId),
			).then(createdRelay => {
				if (!acceptRelay) {
					createdRelay.close();
					return undefined;
				}
				return createdRelay;
			});
			relay = await raceTimeout(
				relayPromise,
				timeoutMs,
			);
			acceptRelay = false;
			if (!relay) {
				timedOut = true;
				throw new Error(`SSH relay creation timed out after ${timeoutMs}ms (SSH client appears unresponsive)`);
			}
			if (this._connections.get(session.connectionKey) !== session) {
				relay.close();
				throw new Error(`${LOG_PREFIX} SSH session for ${session.connectionKey} was closed while acquiring a relay.`);
			}
			lease = new SSHRelayLease(connectionId, session, relay);
			Event.once(lease.onDidClose)(() => {
				if (this._relayLeases.get(connectionId) === lease) {
					void this.releaseRelay(connectionId);
				}
			});
			this._relayLeases.set(connectionId, lease);
			this._onDidChangeConnections.fire();
			return this._toResult(lease);
		} catch (error) {
			const relayErrorMessage = error instanceof Error ? error.message : String(error);
			this._logService.warn(`${LOG_PREFIX} Failed to connect to selected agent host endpoint: ${relayErrorMessage}`);
			if (!timedOut && this._connections.get(session.connectionKey) === session && session.cliBin && session.cliDataDir) {
				try {
					const endpoints = await raceTimeout(
						runAgentEndpoints(bindSshExec(session.sshClient), session.cliBin, session.cliDataDir, session.userDataPath),
						timeoutMs,
					);
					if (!endpoints) {
						this._logService.warn(`${LOG_PREFIX} Timed out rereading agent host endpoints after relay failure.`);
					}
				} catch (rereadError) {
					this._logService.warn(`${LOG_PREFIX} Failed to reread agent host endpoints after relay failure: ${rereadError instanceof Error ? rereadError.message : String(rereadError)}`);
				}
			}
			session.dispose();
			throw createSSHConnectFailure(`${LOG_PREFIX} Failed to connect to the selected remote agent host: ${relayErrorMessage}. Please retry connecting.`, SSHConnectFailureCode.Relay);
		} finally {
			const remaining = (this._pendingRelayAcquisitions.get(session) ?? 1) - 1;
			if (remaining > 0) {
				this._pendingRelayAcquisitions.set(session, remaining);
			} else {
				this._pendingRelayAcquisitions.delete(session);
				if (!lease && this._canDisposeSession(session)) {
					session.dispose();
				}
			}
		}
	}

	private _canDisposeSession(session: SSHConnection): boolean {
		return !this._pendingRelayAcquisitions.has(session)
			&& ![...this._relayLeases.values()].some(candidate => candidate.session === session);
	}

	private _toResult(lease: SSHRelayLease): ISSHConnectResult {
		const session = lease.session;
		return {
			connectionId: lease.connectionId,
			address: session.address,
			name: session.name,
			connectionToken: session.connectionToken,
			config: session.config,
			sshConfigHost: session.config.sshConfigHost,
			serverType: session.serverType,
			instanceId: session.instanceId,
			primary: true,
			lifecycle: session.lifecycle,
		};
	}

	async reconnect(sshConfigHost: string, name: string, remoteAgentHostCommand?: string, agentForward?: boolean, userInitiated?: boolean, preferredAgentLocation?: RemoteAgentHostLocationPreference, expectedConnectionId?: string): Promise<ISSHConnectResult> {
		this._logService.info(`${LOG_PREFIX} Reconnecting via SSH config host: ${sshConfigHost} (userInitiated=${userInitiated ?? true})`);
		return encodingSSHConnectFailureCode(this._connectSession(
			computeSSHConnectionKey({ sshConfigHost }),
			() => this._connectConfiguredHost(sshConfigHost, name, remoteAgentHostCommand, agentForward, userInitiated, preferredAgentLocation),
			expectedConnectionId,
		));
	}

	private async _connectConfiguredHost(sshConfigHost: string, name: string, remoteAgentHostCommand?: string, agentForward?: boolean, userInitiated?: boolean, preferredAgentLocation?: RemoteAgentHostLocationPreference): Promise<SSHConnection> {
		const resolved = await withSSHConnectFailureCode(SSHConnectFailureCode.Configuration, this.resolveSSHConfig(sshConfigHost));

		// Always use Agent auth — the auth handler will walk through the SSH
		// agent and any default identities. If the user pinned a non-default
		// `IdentityFile` in their ssh config, surface it as the explicit key
		// so it gets tried first.
		let privateKeyPath: string | undefined;
		if (resolved.identityFile.length > 0 && !SSHRemoteAgentHostMainService._isDefaultKeyPath(resolved.identityFile[0])) {
			privateKeyPath = resolved.identityFile[0];
		}
		this._logService.info(`${LOG_PREFIX} reconnect: identityFiles=${JSON.stringify(resolved.identityFile)}, explicit key=${privateKeyPath ?? '(none)'}`);

		return this._connect({
			host: resolved.hostname,
			port: resolved.port !== 22 ? resolved.port : undefined,
			username: resolved.user ?? sshConfigHost,
			authMethod: SSHAuthMethod.Agent,
			privateKeyPath,
			identityAgent: resolved.identityAgent,
			name,
			sshConfigHost,
			remoteAgentHostCommand,
			agentForward: agentForward && resolved.forwardAgent ? true : undefined,
			userInitiated,
			preferredAgentLocation,
		}, resolved);
	}

	async listSSHConfigHosts(): Promise<string[]> {
		const configPath = join(os.homedir(), '.ssh', 'config');
		try {
			const content = await fsp.readFile(configPath, 'utf-8');
			return this._parseSSHConfigHosts(content, dirname(configPath));
		} catch {
			this._logService.info(`${LOG_PREFIX} Could not read SSH config at ${configPath}`);
			return [];
		}
	}

	async ensureUserSSHConfig(): Promise<URI> {
		const sshDir = join(os.homedir(), '.ssh');
		const configPath = join(sshDir, 'config');
		const isPosix = process.platform !== 'win32';
		try {
			await fsp.mkdir(sshDir, { recursive: true, mode: isPosix ? 0o700 : undefined });
		} catch (err) {
			this._logService.warn(`${LOG_PREFIX} Failed to ensure ~/.ssh directory: ${err}`);
			throw err;
		}
		try {
			await fsp.access(configPath);
		} catch {
			try {
				const handle = await fsp.open(configPath, 'a', isPosix ? 0o600 : undefined);
				await handle.close();
			} catch (err) {
				this._logService.warn(`${LOG_PREFIX} Failed to create ${configPath}: ${err}`);
				throw err;
			}
		}
		return URI.file(configPath);
	}

	async listSSHConfigFiles(): Promise<URI[]> {
		const isWindows = process.platform === 'win32';
		const userConfigPath = join(os.homedir(), '.ssh', 'config');
		const systemConfigPath = isWindows
			? join(process.env['ProgramData'] ?? 'C:\\ProgramData', 'ssh', 'ssh_config')
			: '/etc/ssh/ssh_config';

		const result: URI[] = [URI.file(userConfigPath)];
		try {
			await fsp.access(systemConfigPath);
			result.push(URI.file(systemConfigPath));
		} catch {
			// system config file does not exist — skip
		}
		return result;
	}

	async resolveSSHConfig(host: string): Promise<ISSHResolvedConfig> {
		return this._doResolveSSHConfig(host);
	}

	protected async _doResolveSSHConfig(host: string): Promise<ISSHResolvedConfig> {
		return new Promise<ISSHResolvedConfig>((resolve, reject) => {
			cp.execFile('ssh', ['-G', '--', host], { timeout: 5000 }, (err, stdout) => {
				if (err) {
					reject(new Error(`${LOG_PREFIX} ssh -G failed for ${host}: ${err.message}`));
					return;
				}
				const config = this._parseSSHGOutput(stdout);
				resolve(config);
			});
		});
	}

	private async _parseSSHConfigHosts(content: string, configDir: string, visited?: Set<string>): Promise<string[]> {
		const seen = visited ?? new Set<string>();
		const hosts: string[] = [];

		// Extract hosts from this file directly
		hosts.push(...parseSSHConfigHostEntries(content));

		// Follow Include directives
		for (const line of content.split('\n')) {
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith('#')) {
				continue;
			}
			const includeMatch = trimmed.match(/^Include\s+(.+)$/i);
			if (!includeMatch) {
				continue;
			}

			const patterns = parseSSHConfigIncludePaths(includeMatch[1]);
			if (!patterns) {
				this._logService.warn(`${LOG_PREFIX} Skipping invalid SSH Include directive in ${configDir}`);
				continue;
			}

			for (const rawPattern of patterns) {
				const pattern = rawPattern.replace(/^~/, os.homedir());
				const resolvedPattern = isAbsolute(pattern) ? pattern : join(configDir, pattern);

				if (seen.has(resolvedPattern)) {
					continue;
				}
				seen.add(resolvedPattern);

				try {
					const stat = await fsp.stat(resolvedPattern);
					if (stat.isDirectory()) {
						const files = await fsp.readdir(resolvedPattern);
						for (const file of files) {
							try {
								const sub = await fsp.readFile(join(resolvedPattern, file), 'utf-8');
								hosts.push(...await this._parseSSHConfigHosts(sub, resolvedPattern, seen));
							} catch { /* skip unreadable files */ }
						}
					} else {
						const sub = await fsp.readFile(resolvedPattern, 'utf-8');
						hosts.push(...await this._parseSSHConfigHosts(sub, dirname(resolvedPattern), seen));
					}
				} catch {
					const dir = dirname(resolvedPattern);
					const base = basename(resolvedPattern);
					if (base.includes('*')) {
						try {
							const files = await fsp.readdir(dir);
							for (const file of files) {
								const regex = new RegExp('^' + base.replace(/\*/g, '.*') + '$');
								if (regex.test(file)) {
									try {
										const sub = await fsp.readFile(join(dir, file), 'utf-8');
										hosts.push(...await this._parseSSHConfigHosts(sub, dir, seen));
									} catch { /* skip */ }
								}
							}
						} catch { /* skip unreadable dirs */ }
					}
				}
			}
		}
		return hosts;
	}

	private async _parseSSHGOutput(stdout: string): Promise<ISSHResolvedConfig> {
		return rememberSSHProxyJump({ ...parseSSHGOutput(stdout), ...await resolveSSHKnownHostsFiles(stdout) }, stdout);
	}

	protected async _connectSSH(
		config: ISSHAgentHostConfig,
		connectionKey?: string,
		resolvedConfig?: ISSHResolvedConfig,
	): Promise<SSHClient> {
		const originalHost = config.sshConfigHost ?? config.host;
		const displayHost = config.sshConfigHost ?? `${config.username}@${config.host}`;
		// Command failures are best effort; failures resolving configured trust files must remain fatal.
		let resolved = resolvedConfig;
		try {
			resolved ??= await this.resolveSSHConfig(originalHost);
		} catch (err) {
			if (err instanceof SSHKnownHostsResolutionError) {
				setSSHConnectFailureCode(err, SSHConnectFailureCode.Configuration);
				throw err;
			}
			this._logService.warn(`${LOG_PREFIX} Could not resolve SSH config for ${originalHost}: ${err}`);
		}
		config = {
			...config,
			host: resolved?.hostname ?? config.host,
			port: config.port ?? resolved?.port,
			sshConfigHost: originalHost,
			identityAgent: config.identityAgent ?? resolved?.identityAgent,
			privateKeyPath: config.privateKeyPath ?? resolved?.identityFile[0],
		};
		const port = config.port ?? 22;
		const hostKeyHost = resolved?.hostKeyAlias ?? config.host;
		const connectConfig: ConnectConfig = {
			host: config.host,
			port,
			username: config.username,
			// We enforce the handshake deadline ourselves so it can be stretched
			// while a prompt is outstanding; see INTERACTIVE_TIMEOUT_MS.
			readyTimeout: 0,
			keepaliveInterval: 15_000,
		};

		const attempts: SSHAuthAttempt[] = [{ type: 'none', username: config.username }, ...await withSSHConnectFailureCode(SSHConnectFailureCode.Configuration, this._buildAuthAttempts(config, resolved))];
		this._logService.info(`${LOG_PREFIX} Built ${attempts.length} auth attempt(s): ${attempts.map(a => describeAuthAttempt(a)).join(', ')}`);
		// Track requestIds we created during this connect so we can fire
		// onDidCancelKeyboardInteractive for any still-pending prompts when
		// the connect attempt fails or completes.
		const liveKbiRequests = new Set<string>();
		let cancelConnectFromKbi: (() => void) | undefined;
		// Forward reference into the connect promise below. Declared up here so
		// every human-facing prompt can widen the handshake deadline while it
		// is outstanding.
		let armDeadline: ((ms: number) => void) | undefined;
		// Once the user has answered, the human is out of the loop again, so
		// the rest of the handshake goes back to the network-sized deadline.
		const wrapPromptFinish = <T>(finish: (value: T) => void) => (value: T) => {
			armDeadline?.(HANDSHAKE_TIMEOUT_MS);
			finish(value);
		};
		const kbiHandler: SSHKeyboardInteractivePromptHandler | undefined = attempts.some(a => a.type === 'keyboard-interactive')
			? (name, instructions, prompts, finish) => {
				// A human is now in the loop; don't hold them to the
				// network-sized deadline while they find their password.
				armDeadline?.(INTERACTIVE_TIMEOUT_MS);
				const requestId = this._handleKeyboardInteractive(connectionKey ?? displayHost, displayHost, config.username, name, instructions, prompts, wrapPromptFinish(finish), () => cancelConnectFromKbi?.());
				liveKbiRequests.add(requestId);
			}
			: undefined;
		const keyPassphraseHandler: SSHKeyPassphrasePromptHandler | undefined = attempts.some(a => a.type === 'publickey' && a.encrypted)
			? (keyPath, finish) => {
				armDeadline?.(INTERACTIVE_TIMEOUT_MS);
				const requestId = this._handleKeyboardInteractive(
					connectionKey ?? displayHost,
					displayHost,
					config.username,
					localize('sshKeyPassphraseName', "SSH Key Passphrase"),
					'',
					[{ prompt: localize('sshKeyPassphrasePrompt', "Enter passphrase for SSH key {0}.", keyPath), echo: false }],
					wrapPromptFinish((responses: readonly string[]) => finish(responses[0])),
					() => cancelConnectFromKbi?.(),
				);
				liveKbiRequests.add(requestId);
			}
			: undefined;
		const passwordHandler: SSHPasswordPromptHandler | undefined = attempts.some(a => a.type === 'password' && a.password === undefined)
			? finish => {
				armDeadline?.(INTERACTIVE_TIMEOUT_MS);
				const requestId = this._handleKeyboardInteractive(
					connectionKey ?? displayHost,
					displayHost,
					config.username,
					localize('sshPasswordName', "SSH Password"),
					'',
					[{ prompt: localize('sshPasswordAuthPrompt', "Enter the password for {0}@{1}.", config.username, config.host), echo: false }],
					wrapPromptFinish((responses: readonly string[]) => finish(responses[0])),
					() => cancelConnectFromKbi?.(),
				);
				liveKbiRequests.add(requestId);
			}
			: undefined;
		// Cast: the ssh2 @types don't model `false` (give-up) for the
		// callback nor `null` for the first invocation's `methodsLeft`,
		// even though the runtime supports both per the ssh2 docs.
		connectConfig.authHandler = makeAuthHandler(attempts, this._logService, kbiHandler, keyPassphraseHandler, passwordHandler) as unknown as ConnectConfig['authHandler'];

		const cancelLiveKbiRequests = () => {
			for (const requestId of liveKbiRequests) {
				// Pull the pending finish callback (if any) and invoke it with
				// empty responses so ssh2 stops waiting on this attempt — without
				// this, ssh2 hangs until the handshake deadline elapses when a
				// connect attempt is aborted mid-prompt. The renderer also gets
				// notified so it can dismiss any open quick-input UI.
				const pending = this._pendingKbiRequests.get(requestId);
				this._pendingKbiRequests.delete(requestId);
				this._onDidCancelKeyboardInteractive.fire(requestId);
				pending?.finish([]);
			}
			liveKbiRequests.clear();
		};

		if (config.agentForward) {
			const agentSock = await this._getAgentSocket(config);
			if (agentSock) {
				// ssh2 needs `connectConfig.agent` set so it knows which local
				// agent socket to forward to. Without it, agent forwarding is a
				// no-op even if `agentForward: true` is set.
				connectConfig.agent = agentSock;
				connectConfig.agentForward = true;
				this._logService.info(`${LOG_PREFIX} SSH agent forwarding enabled`);
			} else {
				this._logService.warn(`${LOG_PREFIX} SSH agent forwarding requested, but no SSH agent endpoint is available; agent forwarding disabled`);
			}
		}

		// Verify the server's host key during key exchange. Without this, ssh2
		// accepts any key from any server ("Host accepted by default"), which
		// would let an on-path attacker impersonate the remote and collect the
		// password typed into our own keyboard-interactive prompt. hostVerifier
		// runs before authentication, so declining guarantees no credential or
		// forwarded agent access ever reaches an unverified server.
		//
		// Note we deliberately do not set `hostHash`: that would make ssh2
		// pre-hash the key and hand us a hex digest, discarding the raw blob we
		// need to compare against `known_hosts` entries.
		const liveHostKeyRequests = new Set<string>();
		// Set once the connect attempt settles, so a verification that is still
		// gathering evidence at that moment can bail out instead of registering
		// itself after cancellation has already swept the set.
		let hostKeyVerificationAborted = false;
		// Set when the renderer refuses a host key for this attempt, so the
		// resulting handshake failure can be reported as what it actually is.
		let hostKeyDenied = false;
		const cancelLiveHostKeyRequests = () => {
			hostKeyVerificationAborted = true;
			for (const requestId of liveHostKeyRequests) {
				const pending = this._pendingHostKeyRequests.get(requestId);
				this._pendingHostKeyRequests.delete(requestId);
				this._onDidCancelHostKeyVerification.fire(requestId);
				// Fail closed: an aborted connect must never leave ssh2 waiting
				// on a verdict until the deadline elapses.
				pending?.verify(false);
			}
			liveHostKeyRequests.clear();
		};
		connectConfig.hostVerifier = (key: Buffer, verify: (permitted: boolean) => void) => {
			void this._verifyHostKey(
				connectionKey ?? displayHost,
				displayHost,
				config,
				port,
				key,
				verify,
				requestId => {
					liveHostKeyRequests.add(requestId);
					// A human is now in the loop; stop holding them to the
					// network-sized deadline.
					armDeadline?.(INTERACTIVE_TIMEOUT_MS);
					return () => { hostKeyDenied = true; };
				},
				() => hostKeyVerificationAborted,
				() => armDeadline?.(HANDSHAKE_TIMEOUT_MS),
				resolved,
			);
		};

		const proxyCommand = resolved?.proxyCommand && await quoteSSHProxyCommandProgram(resolved.proxyCommand);
		const client = await this._createSSHClient();
		let jumpProxy: SSHProxyJump | undefined;
		try {
			jumpProxy = await this._jumpFactory.create(resolved, {
				host: config.host,
				originalHost,
				port,
				username: config.username,
			}, this._logService);
		} catch (error) {
			client.end();
			setSSHConnectFailureCode(error, SSHConnectFailureCode.Configuration);
			throw error;
		}
		if (jumpProxy) {
			this._jumpProxies.set(client, jumpProxy);
			connectConfig.sock = jumpProxy.stream;
		}
		const viaProxy = !!jumpProxy || !!proxyCommand;
		return new Promise<SSHClient>((resolve, reject) => {
			let settled = false;
			let connected = false;
			let deadlineTimer: IHandshakeDeadlineHandle | undefined;

			const clearDeadline = () => {
				this._clearHandshakeDeadline(deadlineTimer);
				deadlineTimer = undefined;
			};

			// Replaces ssh2's `readyTimeout` (disabled above) so the window can
			// be widened only for the interval a prompt is actually outstanding.
			armDeadline = (ms: number) => {
				if (settled) {
					return;
				}
				clearDeadline();
				deadlineTimer = this._armHandshakeDeadline(ms, () => {
					rejectConnect(createSSHConnectFailure(`SSH handshake to ${config.host} timed out`, viaProxy ? SSHConnectFailureCode.Connection : SSHConnectFailureCode.Network), true);
				});
			};

			const resolveConnect = () => {
				if (settled) {
					return;
				}
				settled = true;
				connected = true;
				clearDeadline();
				this._logService.info(`${LOG_PREFIX} SSH connection established to ${config.host}`);
				cancelLiveKbiRequests();
				cancelLiveHostKeyRequests();
				resolve(client);
			};

			const rejectConnect = (err: Error, endClient: boolean, describeTransport = true) => {
				if (settled) {
					return;
				}
				settled = true;
				clearDeadline();
				cancelLiveKbiRequests();
				cancelLiveHostKeyRequests();
				const finish = (detail?: string) => {
					if (detail) {
						err.message = localize('sshJumpFailed', "{0} ({1})", err.message, detail);
					}
					this._proxies.deleteAndDispose(client);
					this._jumpProxies.deleteAndDispose(client);
					if (endClient) {
						client.end();
					}
					reject(err);
				};
				// The proxy process that carries the connection often knows why it was lost better than ssh2 does.
				const transport = jumpProxy ?? this._proxies.get(client);
				if (transport && describeTransport && !(err instanceof CancellationError) && !hostKeyDenied) {
					void transport.describeFailure().then(finish, () => {
						this._logService.warn(`${LOG_PREFIX} Failed to collect SSH proxy failure details`);
						finish();
					});
				} else {
					finish();
				}
			};

			cancelConnectFromKbi = () => {
				this._logService.info(`${LOG_PREFIX} SSH keyboard-interactive prompt cancelled by user for ${displayHost}`);
				rejectConnect(new CancellationError(), true);
			};

			client.on('ready', () => {
				resolveConnect();
			});

			client.on('error', (err: Error & ClientErrorExtensions) => {
				if (err.level === 'agent') {
					// Like ssh, ssh2 continues with the next agent key or authentication method.
					this._logService.warn(`${LOG_PREFIX} SSH agent error: ${err.message}`);
					return;
				}
				const failureCode = getSSHClientFailureCode(err, viaProxy);
				setSSHConnectFailureCode(err, failureCode);
				if (err instanceof AggregateError && !err.message) {
					// Node's dual-stack connection errors have no message, and IPC drops their nested errors.
					err.message = err.errors.filter((error: unknown): error is Error => error instanceof Error && !!error.message)
						.map(error => error.message).join('\n') || getErrorCode(err) || err.message;
				} else if (failureCode === SSHConnectFailureCode.HostKeyFormat) {
					// ssh2 cannot negotiate OpenSSH host certificates, so a server that offers only
					// those fails key exchange. Servers that also offer a plain key negotiate it instead.
					err.message = localize('sshNoMatchingHostKeyFormat', "{0}. The server only offers host key types that are not supported here, such as OpenSSH host certificates. To connect, the server also needs to offer a plain host key, for example by adding ssh-ed25519 to HostKeyAlgorithms in its sshd_config.", err.message);
				}
				this._logService.error(`${LOG_PREFIX} SSH connection error: ${err.message}`);
				// ssh2 reports a refused host key as "Host denied (verification
				// failed)", which is both jargon and redundant — the host key
				// UI has already told the user what happened.
				rejectConnect(
					hostKeyDenied ? new SSHHostKeyDeniedError(displayHost)
						: err.level === 'client-authentication' ? new SSHAuthenticationFailedError(err.message)
							: err,
					false);
			});

			// A server can drop the connection cleanly mid-handshake (for
			// example sshd refusing a session under MaxStartups), in which case
			// ssh2 emits only 'end'/'close' with no 'error'. Without this the
			// connect promise would never settle and any outstanding host key
			// prompt would be left on screen forever.
			client.on('close', () => {
				if (connected) {
					this._proxies.deleteAndDispose(client);
					this._jumpProxies.deleteAndDispose(client);
				}
				rejectConnect(
					hostKeyDenied
						? new SSHHostKeyDeniedError(displayHost)
						: createSSHConnectFailure(`SSH connection to ${config.host} closed before the handshake completed`, viaProxy ? SSHConnectFailureCode.Connection : SSHConnectFailureCode.Network),
					false);
			});

			// A server may announce its full host key set over the
			// already-authenticated channel (OpenSSH's UpdateHostKeys). ssh2
			// completes the `hostkeys-prove` challenge and verifies the
			// signatures before emitting, so these are safe to persist without
			// prompting — this is what lets a legitimate key rotation be
			// learned silently instead of surfacing as a scary mismatch later.
			client.on('hostkeys', (keys: readonly { getPublicSSH(): Buffer; type: string }[]) => {
				this._handleAnnouncedHostKeys(connectionKey ?? displayHost, hostKeyHost, port, keys);
			});

			armDeadline(HANDSHAKE_TIMEOUT_MS);
			try {
				if (proxyCommand) {
					const proxy = new SSHProxyCommand(expandSSHProxyCommand(proxyCommand, config.host, originalHost, port, config.username), this._logService);
					this._proxies.set(client, proxy);
					proxy.stream.on('error', error => {
						this._logService.error(`${LOG_PREFIX} SSH ProxyCommand failed`, error);
						rejectConnect(error, true, false);
					});
					connectConfig.sock = proxy.stream;
				}
				client.connect(connectConfig);
			} catch (error) {
				// An invalid ProxyCommand or connection setting, such as an unparseable key.
				const failure = error instanceof Error ? error : new Error(String(error));
				setSSHConnectFailureCode(failure, SSHConnectFailureCode.Configuration);
				rejectConnect(failure, true);
			}
		});
	}

	/**
	 * Arm the handshake deadline. Overridable so tests can observe how the
	 * window changes as prompts come and go without waiting on real timers.
	 */
	protected _armHandshakeDeadline(ms: number, onExpired: () => void): IHandshakeDeadlineHandle {
		return setTimeout(onExpired, ms);
	}

	protected _clearHandshakeDeadline(timer: IHandshakeDeadlineHandle | undefined): void {
		if (timer) {
			clearTimeout(timer);
		}
	}

	protected async _createSSHClient(): Promise<SSHClient> {
		const nativeRequire = await this._getNativeRequire();
		const ssh2Module = nativeRequire('ssh2') as { Client: new () => unknown };
		return new ssh2Module.Client() as SSHClient;
	}

	/**
	 * Build the ordered list of authentication attempts to feed to ssh2's
	 * `authHandler`. In `Agent` mode we try the configured agent first (so a
	 * loaded identity short-circuits before we ever touch an encrypted key
	 * file), then any non-default explicit `IdentityFile`, then each readable
	 * default identity in turn. A host that accepts `~/.ssh/id_rsa` still
	 * works even if the agent doesn't have it loaded — without needing an
	 * explicit `IdentityFile` entry in `~/.ssh/config`. `Agent` mode skips the
	 * agent and keys when the resolved SSH config disables public key
	 * authentication.
	 */
	protected async _buildAuthAttempts(config: ISSHAgentHostConfig, resolved?: ISSHResolvedConfig): Promise<SSHAuthAttempt[]> {
		const attempts: SSHAuthAttempt[] = [];
		const username = config.username;

		switch (config.authMethod) {
			case SSHAuthMethod.Agent: {
				// Like OpenSSH, offer no agent or key when SSH config disables public key authentication.
				if (allowsSSHAuthentication(resolved, 'publickey')) {
					// Try the agent first: if it has any of the configured identities
					// loaded, auth succeeds without ever touching on-disk keys. This
					// matches OpenSSH's IdentityAgent semantics and avoids an
					// unnecessary passphrase prompt when an encrypted key file is
					// configured but the agent already holds its unlocked copy.
					const agentSock = await this._getAgentSocket(config);
					if (agentSock) {
						attempts.push({ type: 'agent', username, agent: agentSock });
					}
					const explicitKeyPath = config.privateKeyPath;
					const explicitIsDefault = explicitKeyPath !== undefined && SSHRemoteAgentHostMainService._isDefaultKeyPath(explicitKeyPath);
					if (explicitKeyPath && !explicitIsDefault) {
						const explicit = await this._readKeyFileIfExists(explicitKeyPath);
						if (explicit) {
							attempts.push({ type: 'publickey', username, key: explicit, keyPath: explicitKeyPath, ...(isEncryptedPrivateKey(explicit) ? { encrypted: true } : undefined) });
						}
					}
					for (const keyPath of SSHRemoteAgentHostMainService._defaultKeyPaths) {
						const contents = await this._readKeyFileIfExists(keyPath);
						if (contents) {
							attempts.push({ type: 'publickey', username, key: contents, keyPath, ...(isEncryptedPrivateKey(contents) ? { encrypted: true } : undefined) });
						}
					}
				}
				// Final fallbacks, in OpenSSH's default order: keyboard-interactive
				// (typically a password prompt), then password for servers that
				// disable keyboard-interactive (e.g. Debian's default sshd_config).
				// Keyboard-interactive is always offered because it is also how a
				// `PreferredAuthentications password` host gets its prompt. The auth
				// handler skips whichever the server doesn't advertise. Prompts are
				// forwarded to the renderer via {@link onDidRequestKeyboardInteractive}.
				attempts.push({ type: 'keyboard-interactive', username });
				if (allowsSSHAuthentication(resolved, 'password')) {
					attempts.push({ type: 'password', username });
				}
				break;
			}
			case SSHAuthMethod.KeyFile: {
				// KeyFile mode has no fallbacks — fail fast with a clear error if
				// the key is missing or unreadable, rather than letting it surface
				// downstream as a generic auth failure.
				if (!config.privateKeyPath) {
					throw new Error(localize('ssh.keyFileAuthRequiresPath', "Key file authentication requires a private key path."));
				}
				const explicit = await this._readKeyFileIfExists(config.privateKeyPath);
				if (!explicit) {
					throw new Error(localize('ssh.failedToReadPrivateKey', "Failed to read private key file: {0}", config.privateKeyPath));
				}
				attempts.push({ type: 'publickey', username, key: explicit, keyPath: config.privateKeyPath, ...(isEncryptedPrivateKey(explicit) ? { encrypted: true } : undefined) });
				break;
			}
			case SSHAuthMethod.Password: {
				if (config.password !== undefined) {
					attempts.push({ type: 'password', username, password: config.password });
				}
				break;
			}
		}

		return attempts;
	}

	private static readonly _defaultKeyPaths = [
		'~/.ssh/id_ed25519',
		'~/.ssh/id_rsa',
		'~/.ssh/id_ecdsa',
		'~/.ssh/id_dsa',
		'~/.ssh/id_xmss',
	];

	/**
	 * Expand a leading `~` to the current user's home directory so that paths
	 * coming back from `ssh -G` (always absolute) compare equal to our
	 * `~`-prefixed defaults.
	 */
	private static _normalizeKeyPath(keyPath: string): string {
		return keyPath.replace(/^~/, os.homedir());
	}

	private static _isDefaultKeyPath(keyPath: string): boolean {
		const normalized = SSHRemoteAgentHostMainService._normalizeKeyPath(keyPath);
		return SSHRemoteAgentHostMainService._defaultKeyPaths.some(p => SSHRemoteAgentHostMainService._normalizeKeyPath(p) === normalized);
	}

	/** Test seam: the machine whose SSH agent is used. */
	protected _getAgentHost(): Pick<IClientForwardingHost, 'platform' | 'environment' | 'exists'> {
		return new NodeClientForwardingHost(process.env);
	}

	/**
	 * Returns the SSH agent socket or pipe to use, or undefined when no agent is available.
	 * Like Windows' `ssh.exe`, falls back to the Windows OpenSSH agent's pipe when
	 * `SSH_AUTH_SOCK` is not set.
	 */
	protected async _getAgentSocket(config: ISSHAgentHostConfig): Promise<string | undefined> {
		const host = this._getAgentHost();
		if (config.identityAgent !== undefined) {
			return this._resolveIdentityAgent(host, config.identityAgent);
		}
		return findHostSshAgent(host);
	}

	private async _resolveIdentityAgent(host: Pick<IClientForwardingHost, 'platform' | 'environment' | 'exists'>, identityAgent: string): Promise<string | undefined> {
		const trimmed = identityAgent.trim();
		if (!trimmed || trimmed.toLowerCase() === 'none') {
			return undefined;
		}
		if (trimmed === 'SSH_AUTH_SOCK') {
			return findHostSshAgent(host);
		}
		if (trimmed.startsWith('$')) {
			const envMatch = /^\$\{(?<braced>[A-Za-z_][A-Za-z0-9_]*)\}$|^\$(?<plain>[A-Za-z_][A-Za-z0-9_]*)$/.exec(trimmed);
			const name = envMatch?.groups?.braced ?? envMatch?.groups?.plain;
			if (name === 'SSH_AUTH_SOCK') {
				return findHostSshAgent(host);
			}
			return name ? host.environment[name] || undefined : undefined;
		}
		return trimmed.replace(/^~/, os.homedir());
	}

	/**
	 * Forward a keyboard-interactive challenge from ssh2 to the renderer and
	 * register the `finish` callback so {@link respondKeyboardInteractive} can
	 * supply the user's responses when they arrive. Returns the generated
	 * `requestId` so the caller can track in-flight prompts.
	 */
	protected _handleKeyboardInteractive(
		connectionKey: string,
		displayHost: string,
		username: string,
		name: string,
		instructions: string,
		prompts: readonly ISSHKeyboardInteractivePrompt[],
		finish: (responses: readonly string[]) => void,
		cancelConnect: () => void,
	): string {
		const requestId = `kbi-${++this._kbiRequestCounter}`;
		// Wrap finish so it can only fire once — ssh2 ignores duplicate calls,
		// but we also want to ensure we drop the pending entry exactly once.
		let settled = false;
		const finishOnce = (responses: readonly string[]) => {
			if (settled) {
				return;
			}
			settled = true;
			this._pendingKbiRequests.delete(requestId);
			finish(responses);
		};
		this._pendingKbiRequests.set(requestId, { finish: finishOnce, cancelConnect });
		this._logService.info(`${LOG_PREFIX} keyboard-interactive challenge from ${displayHost}: ${prompts.length} prompt(s)`);
		this._onDidRequestKeyboardInteractive.fire({
			requestId,
			connectionKey,
			displayHost,
			username,
			name,
			instructions,
			prompts: prompts.map(p => ({ prompt: p.prompt, echo: p.echo })),
		});
		return requestId;
	}

	async respondKeyboardInteractive(requestId: string, responses: readonly string[] | undefined): Promise<void> {
		const pending = this._pendingKbiRequests.get(requestId);
		if (!pending) {
			this._logService.warn(`${LOG_PREFIX} respondKeyboardInteractive: no pending request for ${requestId}`);
			return;
		}
		if (responses === undefined) {
			pending.cancelConnect();
			pending.finish([]);
			return;
		}
		pending.finish(responses);
	}

	/**
	 * Read every `known_hosts` file that applies to `host` and return the
	 * parsed entries. Overridable so tests can supply entries without touching
	 * the developer's real SSH setup.
	 *
	 * Uses the connect attempt's resolved settings, or `ssh -G` when called
	 * independently. Command failures use the default known-hosts file;
	 * failures resolving configured trust files remain fatal.
	 */
	protected async _readKnownHostsEntries(host: string, resolvedConfig?: ISSHResolvedConfig): Promise<ISSHKnownHostsEvidence> {
		let resolved = resolvedConfig;
		try {
			resolved ??= await this.resolveSSHConfig(host);
		} catch (err) {
			if (err instanceof SSHKnownHostsResolutionError) {
				throw err;
			}
			this._logService.warn(`${LOG_PREFIX} Could not resolve SSH config for known_hosts lookup of ${host}: ${err}`);
		}

		const paths = [
			...(resolved?.userKnownHostsFiles ?? ['~/.ssh/known_hosts']),
			...(resolved?.globalKnownHostsFiles ?? []),
		];

		const entries: IKnownHostsEntry[] = [];
		for (const path of paths) {
			const expanded = path.replace(/^~/, os.homedir());
			try {
				entries.push(...parseKnownHosts(await fsp.readFile(expanded, 'utf-8')));
			} catch {
				// Missing or unreadable known_hosts files are normal (most
				// systems have no known_hosts2 and no global file).
			}
		}
		return {
			entries,
			strictHostKeyChecking: resolved?.strictHostKeyChecking,
			hostKeyAlias: resolved?.hostKeyAlias,
		};
	}

	/**
	 * Decide whether a presented host key should be trusted, by gathering the
	 * evidence the renderer needs and asking it to apply policy.
	 *
	 * This process only collects facts — the fingerprint and what the user's
	 * `known_hosts` files say. The renderer owns the decision because it holds
	 * the trust store and the UI.
	 */
	private async _verifyHostKey(
		connectionKey: string,
		displayHost: string,
		config: ISSHAgentHostConfig,
		port: number,
		key: Buffer,
		verify: (permitted: boolean) => void,
		onRequest: (requestId: string) => (() => void) | void,
		isAborted: () => boolean,
		onPromptSettled: () => void,
		resolvedConfig: ISSHResolvedConfig | undefined,
	): Promise<void> {
		let settled = false;
		let prompted = false;
		const verifyOnce = (permitted: boolean) => {
			if (settled) {
				return;
			}
			settled = true;
			if (prompted) {
				// The human is out of the loop; restore the network deadline so
				// the rest of the handshake is not held to the long window.
				onPromptSettled();
			}
			verify(permitted);
		};

		try {
			const keyType = readHostKeyType(key);
			if (!keyType) {
				// A blob whose self-declared algorithm we cannot read is not
				// something we can meaningfully show the user or compare, so
				// refuse rather than prompting about an unidentifiable key.
				this._logService.error(`${LOG_PREFIX} Rejecting malformed host key from ${displayHost}`);
				verifyOnce(false);
				return;
			}

			const fingerprint = computeHostKeyFingerprint(key);
			const { entries, strictHostKeyChecking, hostKeyAlias } = await this._readKnownHostsEntries(config.sshConfigHost ?? config.host, resolvedConfig);

			// Gathering evidence is asynchronous, so the connect attempt may
			// have failed while we were reading known_hosts. Registering now
			// would leak a pending entry that nothing will ever settle, and
			// would prompt the user about a connection that is already gone.
			if (isAborted()) {
				this._logService.info(`${LOG_PREFIX} Abandoning host key verification for ${displayHost}: connect attempt already settled`);
				verifyOnce(false);
				return;
			}

			const hostKeyHost = hostKeyAlias ?? config.host;
			const knownHostsMatch = matchKnownHosts(entries, hostKeyHost, port, keyType, key);
			this._logService.info(`${LOG_PREFIX} Host key for ${displayHost}: ${keyType} ${fingerprint} (known_hosts: ${knownHostsMatch})`);

			const requestId = `hostkey-${++this._hostKeyRequestCounter}`;
			prompted = true;
			const onUserDenied = onRequest(requestId) ?? undefined;
			this._pendingHostKeyRequests.set(requestId, { verify: verifyOnce, onUserDenied });
			this._onDidRequestHostKeyVerification.fire({
				requestId,
				connectionKey,
				displayHost,
				host: hostKeyHost,
				resolvedHost: config.host,
				port,
				keyType,
				fingerprint,
				knownHostsMatch,
				...(strictHostKeyChecking ? { strictHostKeyChecking } : undefined),
				userInitiated: config.userInitiated ?? true,
			});
		} catch (err) {
			// Fail closed. Anything unexpected while gathering evidence must
			// deny rather than accept, or a transient error becomes a way to
			// bypass verification entirely.
			this._logService.error(`${LOG_PREFIX} Host key verification failed for ${displayHost}`, err);
			verifyOnce(false);
		}
	}

	async respondHostKeyVerification(requestId: string, trusted: boolean): Promise<void> {
		const pending = this._pendingHostKeyRequests.get(requestId);
		if (!pending) {
			this._logService.warn(`${LOG_PREFIX} respondHostKeyVerification: no pending request for ${requestId}`);
			return;
		}
		this._pendingHostKeyRequests.delete(requestId);
		this._logService.info(`${LOG_PREFIX} Host key ${trusted ? 'accepted' : 'rejected'} for request ${requestId}`);
		if (!trusted) {
			// Let the connect attempt report this as a host key refusal rather
			// than surfacing ssh2's "Host denied (verification failed)".
			pending.onUserDenied?.();
		}
		pending.verify(trusted);
	}

	/**
	 * Surface host keys announced over an authenticated connection. ssh2 has
	 * already proven each key belongs to this server (it runs the
	 * `hostkeys-prove-00@openssh.com` challenge and verifies the signatures
	 * before emitting), so consumers may persist them without prompting.
	 */
	private _handleAnnouncedHostKeys(
		connectionKey: string,
		host: string,
		port: number,
		keys: readonly { getPublicSSH(): Buffer; type: string }[],
	): void {
		const announced: { keyType: string; fingerprint: string }[] = [];
		for (const key of keys) {
			try {
				const blob = key.getPublicSSH();
				const keyType = readHostKeyType(blob);
				// Skip anything whose blob disagrees with its declared type
				// (notably certificates, which ssh2 misparses) rather than
				// persisting trust in a key we did not correctly understand.
				if (keyType && keyType === key.type) {
					announced.push({ keyType, fingerprint: computeHostKeyFingerprint(blob) });
				}
			} catch (err) {
				this._logService.warn(`${LOG_PREFIX} Skipping unreadable announced host key for ${host}: ${err}`);
			}
		}
		if (!announced.length) {
			return;
		}
		this._logService.info(`${LOG_PREFIX} Server ${host} announced ${announced.length} proven host key(s)`);
		this._onDidAnnounceHostKeys.fire({ connectionKey, host, port, keys: announced });
	}

	/**
	 * Ask the renderer to choose among live remote agent host endpoints (or
	 * to spawn a new dedicated one), mirroring the keyboard-interactive
	 * bridge in {@link _handleKeyboardInteractive}. Also settles (rejects)
	 * with a {@link CancellationError} if `client` closes or errors while
	 * the picker is still open, so a dropped SSH connection doesn't leave
	 * the renderer's picker UI stuck waiting forever.
	 */
	private _requestEndpointSelection(
		client: SSHClient,
		connectionKey: string,
		displayHost: string,
		candidates: readonly IAgentHostEndpointMetadata[],
	): Promise<ISSHEndpointSelection> {
		const requestId = `endpoint-${++this._endpointSelectionCounter}`;
		return new Promise<ISSHEndpointSelection>((resolve, reject) => {
			let settled = false;
			const onClientUnavailable = () => {
				if (settled) {
					return;
				}
				settled = true;
				this._pendingEndpointSelections.delete(requestId);
				client.removeListener('close', onClientUnavailable);
				client.removeListener('error', onClientUnavailable);
				this._onDidCancelEndpointSelection.fire(requestId);
				reject(new CancellationError());
			};
			client.on('close', onClientUnavailable);
			client.on('error', onClientUnavailable);

			this._pendingEndpointSelections.set(requestId, selection => {
				if (settled) {
					return;
				}
				settled = true;
				client.removeListener('close', onClientUnavailable);
				client.removeListener('error', onClientUnavailable);
				if (selection === undefined) {
					reject(new CancellationError());
				} else {
					resolve(selection);
				}
			});

			this._logService.info(`${LOG_PREFIX} Requesting endpoint selection for ${displayHost}: ${candidates.length} candidate(s)`);
			this._onDidRequestEndpointSelection.fire({
				requestId,
				connectionKey,
				displayHost,
				candidates: candidates.map((c): ISSHEndpointCandidate => ({ type: c.type, pid: c.pid, instanceId: c.instanceId, quality: c.quality, endpoint: c.endpoint })),
			});
		});
	}

	async respondEndpointSelection(requestId: string, selection: ISSHEndpointSelection | undefined): Promise<void> {
		const pending = this._pendingEndpointSelections.get(requestId);
		if (!pending) {
			this._logService.warn(`${LOG_PREFIX} respondEndpointSelection: no pending request for ${requestId}`);
			return;
		}
		this._pendingEndpointSelections.delete(requestId);
		pending(selection);
	}

	/**
	 * Test seam: read a private key file from disk. Returns `undefined` if the
	 * file doesn't exist; logs and returns `undefined` for any other read error
	 * so a single broken key doesn't abort the whole auth flow.
	 */
	protected async _readKeyFileIfExists(keyPath: string): Promise<Buffer | undefined> {
		const resolved = keyPath.replace(/^~/, os.homedir());
		try {
			return await fsp.readFile(resolved);
		} catch (error) {
			const errorCode = (error as NodeJS.ErrnoException).code;
			if (errorCode === 'ENOENT' || errorCode === 'ENOTDIR') {
				return undefined;
			}
			this._logService.warn(`${LOG_PREFIX} Failed to read SSH key file ${resolved}`, error);
			return undefined;
		}
	}

	private get _quality(): string {
		return this._productService.quality || 'insider';
	}

	private get _serverDataFolderName(): string {
		return this._productService.serverDataFolderName ?? '.vscode-server-oss';
	}

	private get _commit(): string | undefined {
		return this._productService.commit;
	}

	private get _effectiveTelemetryLevel(): TelemetryConfiguration {
		return telemetryLevelToAgentHostValue(this._telemetryService.telemetryLevel);
	}

	protected _startRemoteAgentHost(
		client: SSHClient, cliBin: string | undefined, serverDataFolderName: string | undefined, commandOverride?: string, telemetryLevel?: TelemetryConfiguration,
	): Promise<{ port: number; connectionToken: string | undefined; pid: number | undefined; stream: SSHChannel }> {
		return startRemoteAgentHost(client, this._logService, cliBin, serverDataFolderName, commandOverride, telemetryLevel);
	}

	protected async _createWebSocketRelay(
		client: SSHClient,
		endpoint: AgentHostEndpointAddress,
		relayCliBin: string,
		relayCliDataDir: string,
		relayInstanceId: string,
		relayUserDataPath: string,
		connectionToken: string | undefined,
		onMessage: (data: string) => void, onClose: () => void, onActivity: () => void,
	): Promise<{ send: (data: string) => void; close: () => void }> {
		const nativeRequire = await this._getNativeRequire();
		return createWebSocketRelayForEndpoint(nativeRequire, client, endpoint, relayCliBin, relayCliDataDir, relayInstanceId, relayUserDataPath, connectionToken, this._logService, onMessage, onClose, onActivity);
	}


	private _getDownloadProxyEnvironment(connectionKey: string): string {
		const proxies = this._configurationService?.getValue<Record<string, { httpProxy?: string; httpsProxy?: string }>>(SSHRemoteAgentHostProxiesSettingId);
		const proxy = proxies && Object.hasOwn(proxies, connectionKey) ? proxies[connectionKey] : undefined;
		const assignments: string[] = [];
		for (const [name, value] of [['http_proxy', proxy?.httpProxy], ['https_proxy', proxy?.httpsProxy]] as const) {
			const url = typeof value === 'string' && value ? URL.parse(value) : undefined;
			if (url && (url.protocol === 'http:' || url.protocol === 'https:')) {
				const escaped = shellEscape(url.href);
				assignments.push(`${name}=${escaped}`, `${name.toUpperCase()}=${escaped}`);
			} else if (value) {
				throw new Error(localize('sshInvalidDownloadProxy', "The {0} download proxy for this SSH host must be an HTTP or HTTPS URL.", name));
			}
		}
		return assignments.length ? `export ${assignments.join(' ')}` : '';
	}

	/**
	 * Resolve which CLI binary to run on the remote.
	 *
	 * When the desktop has a `productService.commit` (release builds), we
	 * pin to that commit: install at `~/<serverDataFolderName>/<archive>-<commit>`
	 * (sharing the install root with Remote-SSH), reuse on file existence,
	 * download from the commit-pinned URL on miss, and clean up older
	 * commit-keyed CLIs (keep last 5). The agent host CLI does not
	 * self-update on this path, so the desktop pushes freshness on every
	 * fresh start — but tolerantly: if the download fails and any other
	 * usable CLI is present (other commit-keyed or the legacy
	 * `~/.vscode-cli{,-<quality>}/<archive>`), we fall back to the newest
	 * one rather than refusing to connect.
	 *
	 * In dev/OSS builds with no commit, we keep a loose, non-pinned install
	 * at `~/<serverDataFolderName>/<archive>`. Existing CLIs self-update
	 * against the latest release before reuse.
	 *
	 * Returns the resolved CLI binary path and its install outcome.
	 */
	private async _ensureCLIInstalled(client: SSHClient, platform: { os: string; arch: string }, reportProgress: (message: string) => void, proxyEnvironment: string): Promise<IRemoteAgentHostCliInstallResult> {
		return ensureRemoteAgentHostCliInstalled(bindSshExec(client), platform, {
			// Pass credentials on stdin so they do not appear in the SSH command or its error messages.
			downloadExec: proxyEnvironment ? (command, opts) => sshExec(client, 'sh -s', { ...opts, input: `${proxyEnvironment}\n${command}\n` }) : undefined,
			serverDataFolderName: this._serverDataFolderName,
			quality: this._quality,
			commit: this._commit,
			reportInstalling: () => reportProgress(localize('sshProgressDownloadingCLI', "Installing VS Code CLI on remote...")),
			logService: this._logService,
			logPrefix: LOG_PREFIX,
		});
	}
}
