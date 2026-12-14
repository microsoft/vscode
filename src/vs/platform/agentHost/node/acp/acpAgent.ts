/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'child_process';
import * as os from 'os';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { observableValue, type IObservable, type ISettableObservable } from '../../../../base/common/observable.js';
import { basename } from '../../../../base/common/path.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { formatSubprocessArguments } from '../../../../base/node/processes.js';
import { localize } from '../../../../nls.js';
import { ILogService } from '../../../log/common/log.js';
import { ACP_AGENT_PROVIDER_PREFIX, type AgentChatMigrationResult, AgentPermissionKind, AgentSession, type AgentSignal, type IActiveClient, type IAgent, type IAgentChatConfigCompletionsParams, type IAgentChatContext, type IAgentChatMetadata, type IAgentChatMetadataOptions, type IAgentChats, type IAgentCreateChatOptions, type IAgentCreateChatResult, type IAgentDescriptor, type IAgentDiscoveredChat, type IAgentMaterializeChatEvent, type IAgentModelInfo, type IAgentPermissionResponseContext, type IAgentResolveChatConfigParams, type IAgentToolPendingConfirmationSignal, resolveAgentChatContext } from '../../common/agent.js';
import { deriveLegacyDefaultChat } from '../../common/agentHostLegacyDefaultChat.js';
import type { IAgentHostAcpAgentConfig } from '../../common/agentHostSchema.js';
import { createAgentModelGroupMeta } from '../../common/agentModelSource.js';
import type { ResolveSessionConfigResult, SessionConfigCompletionsResult } from '../../common/state/protocol/commands.js';
import type { AgentSelection, MessageAttachment, ModelSelection } from '../../common/state/protocol/state.js';
import { MessageAttachmentKind, ToolCallStatus, type Customization, type Turn } from '../../common/state/sessionState.js';
import { IAgentConfigurationService } from '../agentConfigurationService.js';
import { IAgentHostCustomizationEnablementService } from '../agentHostCustomizationEnablementService.js';
import { transportFromChildProcess } from '../shared/stdioJsonRpc.js';
import { AcpClient, type IAcpClient, type IAcpTransport } from './acpClient.js';
import { ACP_AUTH_REQUIRED_ERROR_CODE, ACP_PROTOCOL_VERSION, type AcpContentBlock, type AcpMcpServer, type IAcpAuthMethod, type IAcpInitializeResult, type IAcpPermissionOption, type IAcpRequestPermissionParams, type IAcpRequestPermissionResult, type IAcpSessionConfigOption, type IAcpSessionInfo, type IAcpSessionNotification, type IAcpSessionSetup } from './acpProtocol.js';
import { AcpMcpConfiguration } from './acpMcpConfiguration.js';
import { ACP_AGENT_DEFAULT_MODEL_ID, decodeAcpModelId, encodeAcpModelId } from '../../common/acpModelIds.js';
import { acpModeConfig, readAcpModes, selectedAcpMode, type IAcpModes } from './acpSessionModes.js';
import { AcpTurnMapper } from './acpTurnMapper.js';

export function acpProviderId(config: Pick<IAgentHostAcpAgentConfig, 'id'>): string {
	return `${ACP_AGENT_PROVIDER_PREFIX}${config.id}`;
}

/** Starts the agent process. Injectable so tests can run an in-memory agent. */
export type AcpAgentLauncher = (config: IAgentHostAcpAgentConfig, onStderr: (text: string) => void) => IAcpTransport | Promise<IAcpTransport>;

const spawnAcpAgent: AcpAgentLauncher = async (config, onStderr) => {
	const env = { ...process.env, ...config.env };
	// npm installs agents as `.cmd` shims on Windows, which cannot be spawned without a shell
	// (CVE-2024-27980); this quotes them for a shell exactly like MCP stdio servers.
	const { executable, args, shell } = await formatSubprocessArguments(config.command, config.args ?? [], undefined, env);
	const child = spawn(executable, [...args], { env, shell, stdio: ['pipe', 'pipe', 'pipe'] });
	child.stderr.setEncoding('utf8');
	child.stderr.on('data', chunk => onStderr(String(chunk)));
	// A missing or non-executable command fails asynchronously with `error` and
	// no `exit`; unhandled, it would take down the agent host. Surface it as an exit.
	child.once('error', error => {
		onStderr(`failed to start: ${error.message}`);
		child.emit('exit', null, null);
	});
	return transportFromChildProcess(child);
};

interface IAcpConnection {
	readonly dedicated: boolean;
	readonly client: IAcpClient;
	readonly initialize: IAcpInitializeResult;
	readonly disposables: DisposableStore;
}

interface IAcpChatState {
	modes?: IAcpModes;
	modeConfirmationPending?: boolean;
	preparingTurn?: CancellationTokenSource;
	defaultModelId?: string;
	readonly owner: () => URI;
	mcpServers: readonly AcpMcpServer[];
	readonly chat: URI;
	readonly sessionId: string;
	readonly cwd: string;
	readonly createdAt: number;
	modifiedAt: number;
	/** Connection the native session is bound to; a new connection must resume it. */
	connection: IAcpConnection | undefined;
	configOptions: readonly IAcpSessionConfigOption[];
	turn: AcpTurnMapper | undefined;
}

interface IAcpChatProviderData {
	readonly defaultModelId?: string;
	readonly sessionId: string;
	readonly cwd: string;
}

interface IPendingPermission {
	readonly turn: AcpTurnMapper;
	readonly options: readonly IAcpPermissionOption[];
	readonly resolve: (result: IAcpRequestPermissionResult) => void;
}

/**
 * Agent host provider for a user-configured Agent Client Protocol agent
 * (for example `qwen --acp` or `opencode acp`).
 *
 * Sessions without forwarded MCP servers share one ACP connection. Each chat
 * with host-configured servers gets a separate process for its enabled tools.
 */
export class AcpAgent extends Disposable implements IAgent {

	readonly id: string;
	readonly agentHostCapabilities = { workspaceConversion: false } as const;

	private readonly _models: ISettableObservable<readonly IAgentModelInfo[]>;
	readonly models: IObservable<readonly IAgentModelInfo[]>;

	private readonly _onDidChatProgress = this._register(new Emitter<AgentSignal>());
	readonly onDidChatProgress = this._onDidChatProgress.event;

	private readonly _onDidDiscoverChats = this._register(new Emitter<readonly IAgentDiscoveredChat[]>());
	readonly onDidDiscoverChats = this._onDidDiscoverChats.event;

	private readonly _onDidMaterializeChat = this._register(new Emitter<IAgentMaterializeChatEvent>());
	readonly onDidMaterializeChat = this._onDidMaterializeChat.event;
	readonly onDidChangeChatData = Event.None;
	readonly onDidSpawnChat = Event.None;

	private readonly _mcp: AcpMcpConfiguration;
	private _connection: Promise<IAcpConnection> | undefined;
	private readonly _peers = this._register(new DisposableStore());
	private readonly _chats = new Map<string, IAcpChatState>();
	private readonly _provisional = new Map<string, { owner: IAgentChatContext['owner']; options?: IAgentCreateChatOptions; preparing?: CancellationTokenSource }>();
	private readonly _chatBySessionId = new Map<string, IAcpChatState>();
	private readonly _pendingPermissions = new Map<string, IPendingPermission>();
	/** The host session URI behind an ACP session id, for sessions this host created, so discovery does not re-register them under the agent's id. */
	private readonly _hostSessionByAcpId = new Map<string, URI>();

	constructor(
		private readonly _config: IAgentHostAcpAgentConfig,
		private readonly _launch: AcpAgentLauncher = spawnAcpAgent,
		@ILogService private readonly _logService: ILogService,
		@IAgentConfigurationService private readonly _configuration: IAgentConfigurationService,
		@IAgentHostCustomizationEnablementService enablement: IAgentHostCustomizationEnablementService,
	) {
		super();
		this.id = acpProviderId(_config);
		this._mcp = new AcpMcpConfiguration(_configuration, enablement);
		this._models = observableValue<readonly IAgentModelInfo[]>(this, [defaultModel(this.id)]);
		this.models = this._models;
	}

	getDescriptor(): IAgentDescriptor {
		const name = this._displayName;
		return { provider: this.id, displayName: name, description: localize('acp.description', "{0} (Agent Client Protocol)", name) };
	}

	private get _displayName(): string {
		return this._config.displayName || this._config.id;
	}

	// #region Connection

	private _getConnection(): Promise<IAcpConnection> {
		if (!this._connection) {
			const connection = this._connect();
			this._connection = connection;
			// A failed start must not poison later attempts.
			connection.catch(() => {
				if (this._connection === connection) {
					this._connection = undefined;
				}
			});
		}
		return this._connection;
	}

	private async _connect(dedicated = false): Promise<IAcpConnection> {
		this._logService.info(`[ACP:${this._config.id}] starting agent process`);
		const disposables = this._peers.add(new DisposableStore());
		disposables.add(toDisposable(() => this._peers.deleteAndLeak(disposables)));
		let transport: IAcpTransport;
		try {
			transport = await this._launch(this._config, text => this._logService.trace(`[ACP:${this._config.id} stderr] ${text.trimEnd()}`));
		} catch (error) {
			disposables.dispose();
			throw error;
		}
		const client = new AcpClient(transport, (level, message) => this._logService[level](`[ACP:${this._config.id}] ${message}`));
		if (disposables.isDisposed) {
			client.dispose();
			throw new Error(localize('acp.stopped', "{0} was stopped during startup.", this._displayName));
		}
		disposables.add(client);
		disposables.add(client.onNotification('session/update', params => this._handleSessionUpdate(client, params)));
		disposables.add(client.onRequest('session/request_permission', params => this._handlePermissionRequest(client, params).then(result => ({ result }))));
		let connection: IAcpConnection | undefined;
		disposables.add(client.onExit(e => {
			this._logService.info(`[ACP:${this._config.id}] agent process exited (code=${e.code}, signal=${e.signal})`);
			this._handleConnectionLost(connection);
		}));
		try {
			const initialize = await client.request('initialize', {
				protocolVersion: ACP_PROTOCOL_VERSION,
				// fs/* and terminal/* are not advertised: agents keep using their own file access and
				// terminals, as they do from a shell (some route their own state files through fs/*).
				clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
				clientInfo: { name: 'vscode', title: 'Visual Studio Code', version: '1' },
			});
			if (initialize.protocolVersion !== ACP_PROTOCOL_VERSION) {
				throw new Error(localize('acp.unsupportedVersion', "{0} speaks ACP version {1}; only version {2} is supported.", this._displayName, initialize.protocolVersion, ACP_PROTOCOL_VERSION));
			}
			connection = { client, initialize, disposables, dedicated };
			return connection;
		} catch (error) {
			disposables.dispose();
			throw new Error(localize('acp.startFailed', "Failed to start {0} (`{1}`): {2}", this._displayName, this._config.command, toErrorMessage(error)));
		}
	}

	private _handleConnectionLost(connection: IAcpConnection | undefined): void {
		if (connection && this._connection) {
			void this._connection.then(current => {
				if (current === connection) {
					this._connection = undefined;
				}
			}, () => { });
		}
		for (const state of this._chats.values()) {
			if (state.connection === connection) {
				state.connection = undefined;
				if (state.turn && !state.turn.ended) {
					this._fire(state.turn.fail('acpAgentExited', localize('acp.unexpectedExit', "{0} stopped unexpectedly.", this._displayName)));
				}
				this._cancelPermissions(state.turn);
				state.turn = undefined;
			}
		}
		connection?.disposables.dispose();
	}

	/** Makes sure the chat's native session lives on the current connection. */
	private async _ensureBound(state: IAcpChatState): Promise<IAcpConnection> {
		const shared = await this._getConnection();
		const servers = this._mcp.forPeer(state.owner(), shared.initialize.agentCapabilities);
		if (state.connection && JSON.stringify(state.mcpServers) === JSON.stringify(servers)) {
			return state.connection;
		}
		// Some peers keep added MCP servers for their process lifetime, even on resume with [].
		// Never share such a process between chats or reuse it after a server is disabled.
		if (state.connection?.dedicated) {
			state.connection.disposables.dispose();
		}
		state.connection = undefined;
		const connection = servers.length ? await this._connect(true) : shared;
		try {
			const setup = await this._reopenSession(connection, state.sessionId, state.cwd, servers);
			state.connection = connection;
			state.mcpServers = servers;
			state.configOptions = [];
			state.modes = undefined;
			this._applySetup(state, setup);
			if (!state.preparingTurn) {
				// Model selection may rebind before sendMessage. Do not replace the chat's pending mode with the peer default.
				this._refreshModeConfig(state, true);
			}
			return connection;
		} catch (error) {
			if (connection.dedicated) {
				connection.disposables.dispose();
			}
			throw error;
		}
	}

	private async _reopenSession(connection: IAcpConnection, sessionId: string, cwd: string, mcpServers: readonly AcpMcpServer[]): Promise<IAcpSessionSetup | null> {
		const capabilities = connection.initialize.agentCapabilities;
		if (capabilities?.sessionCapabilities?.resume) {
			return connection.client.request('session/resume', { sessionId, cwd, mcpServers });
		}
		if (capabilities?.loadSession) {
			// Replayed history arrives as session/update notifications, which are
			// dropped while no turn is running: the host already has the turns.
			return connection.client.request('session/load', { sessionId, cwd, mcpServers });
		}
		throw new Error(localize('acp.cannotReopen', "{0} cannot reopen an existing session (no ACP resume or load support).", this._displayName));
	}

	// #endregion

	// #region Chats

	readonly chats: IAgentChats = {
		createChat: (chat, context, options) => this._createChat(chat, context, options),
		disposeChat: chat => this._closeChat(chat),
		releaseChat: chat => this._closeChat(chat),
		sendMessage: (chat, prompt, workingDirectories, attachments, turnId) => this._sendMessage(chat, prompt, attachments, turnId, URI.isUri(workingDirectories) ? [workingDirectories] : workingDirectories),
		abort: chat => this._abort(chat),
		changeModel: (chat, model) => this._changeModel(chat, model),
		changeAgent: async (_chat: URI, _agent: AgentSelection | undefined) => { /* ACP modes are not mapped to agents yet. */ },
		getMessages: async (): Promise<readonly Turn[]> => [],
	};

	private async _createChat(chat: URI, _context: URI | IAgentChatContext, options?: IAgentCreateChatOptions): Promise<IAgentCreateChatResult> {
		if (options?.fork) {
			throw new Error(localize('acp.noSelectedFork', "This ACP peer does not support selected-turn forks."));
		}
		const { owner, workspaceless } = resolveAgentChatContext(_context, chat);
		if (!options?.isolationPending) {
			const cwd = options?.workingDirectories?.[0]?.fsPath ?? os.homedir();
			const shared = await this._getConnection();
			const mcpServers = await this._mcp.forNewSession(owner.get(), shared.initialize.agentCapabilities,
				workspaceless ? { kind: 'workspaceless' } : { kind: 'directory', uri: URI.file(cwd) });
			if (mcpServers) {
				return this._createNativeChat(chat, owner, options, cwd, shared, mcpServers);
			}
		}
		// The first send supplies the final folder and its tool enablement.
		this._provisional.set(chat.toString(), { owner, options });
		return { provisional: true };
	}

	private async _createNativeChat(chat: URI, owner: IAgentChatContext['owner'], options: IAgentCreateChatOptions | undefined, cwd: string, shared: IAcpConnection, mcpServers: readonly AcpMcpServer[], token = CancellationToken.None): Promise<IAgentCreateChatResult> {
		let sessionId: string;
		let setup: IAcpSessionSetup | null;
		const connection = mcpServers.length ? await this._connect(true) : shared;
		try {
			const result = await connection.client.request('session/new', { cwd, mcpServers });
			sessionId = result.sessionId;
			setup = result;
		} catch (error) {
			if (connection.dedicated) {
				connection.disposables.dispose();
			}
			throw this._describeError(error, connection);
		}
		if (token.isCancellationRequested) {
			await this._closeNativeSession(sessionId, connection);
			throw new CancellationError();
		}
		const backingSession = hostSessionUri(this.id, sessionId);
		if (!backingSession) {
			await this._closeNativeSession(sessionId, connection);
			throw new Error(localize('acp.badSessionId', "{0} returned a session id the host cannot use.", this._displayName));
		}
		const state = this._track(chat, sessionId, cwd, connection, () => owner.get(), mcpServers);
		this._noteHostSession(sessionId, owner.get());
		try {
			this._applySetup(state, setup);
			const mode = selectedAcpMode(options?.config, this._modeHints);
			if (mode) {
				await this._setMode(state, connection, mode, token);
			}
			if (options?.model) {
				await this._setModel(state, connection, options.model);
			}
		} catch (error) {
			// A failed native creation has no providerData; leave any provisional chat eligible to retry.
			if (this._chats.get(chat.toString()) === state) {
				await this._closeNativeChat(state);
			}
			throw error;
		}
		return { providerData: this._providerData(state), backingSession, resolvedWorkingDirectory: URI.file(cwd) };
	}

	async materializeChat(chat: URI, context: URI | IAgentChatContext, providerData: string | undefined): Promise<IAgentCreateChatResult | void> {
		if (this._chats.has(chat.toString()) || this._provisional.has(chat.toString())) {
			return;
		}
		const hostSession = resolveAgentChatContext(context, chat).owner.get();
		let data = parseProviderData(providerData);
		let recovered = false;
		if (data) {
			this._noteHostSession(data.sessionId, hostSession);
		} else {
			// A discovered session has no persisted provider data: recover the working
			// directory from the agent's own session list and persist it for later restores.
			const acpId = this._acpIdForSession(hostSession);
			const info = acpId !== undefined ? await this._findListedSession(acpId) : undefined;
			if (!info || !info.cwd) {
				throw new Error(localize('acp.noRestore', "{0} has no session to restore for {1}.", this._displayName, chat.toString()));
			}
			data = { sessionId: info.sessionId, cwd: info.cwd };
			recovered = true;
		}
		const state = this._track(chat, data.sessionId, data.cwd, undefined, () => resolveAgentChatContext(context, chat).owner.get(), []);
		state.defaultModelId = data.defaultModelId;
		try {
			await this._ensureBound(state);
		} catch (error) {
			// Leave no half-restored entry behind, so a later materialize can retry.
			this._untrack(state);
			throw error;
		}
		return recovered ? { providerData: this._providerData(state) } : undefined;
	}

	// #region External chat discovery

	/** The most `session/list` pages one discovery pass reads before reporting the catalog truncated. */
	private static readonly LIST_SESSIONS_MAX_PAGES = 100;

	async discoverChat(session: URI): Promise<IAgentDiscoveredChat | undefined> {
		const acpId = this._acpIdForSession(session);
		const info = acpId !== undefined ? await this._findListedSession(acpId) : undefined;
		return info ? this._toDiscoveredChat(info) : undefined;
	}

	async startChatDiscovery(): Promise<void> {
		const listed = await this._listAllSessions();
		if (!listed) {
			return;
		}
		const discovered = listed.map(info => this._toDiscoveredChat(info)).filter(entry => entry !== undefined);
		if (discovered.length > 0) {
			this._onDidDiscoverChats.fire(discovered);
		}
	}

	/** Every session the agent reports, following `nextCursor`; `undefined` when the agent cannot enumerate. */
	private async _listAllSessions(): Promise<readonly IAcpSessionInfo[] | undefined> {
		const connection = await this._getConnection();
		if (!connection.initialize.agentCapabilities?.sessionCapabilities?.list) {
			return undefined;
		}
		const listed: IAcpSessionInfo[] = [];
		let cursor: string | null | undefined;
		for (let page = 0; page < AcpAgent.LIST_SESSIONS_MAX_PAGES; page++) {
			const result = await connection.client.request('session/list', { cursor });
			listed.push(...result.sessions);
			cursor = result.nextCursor ?? null;
			if (cursor === null) {
				return listed;
			}
		}
		this._logService.warn(`[ACP:${this._config.id}] session/list did not finish after ${AcpAgent.LIST_SESSIONS_MAX_PAGES} pages; later sessions are missing`);
		return listed;
	}

	private async _findListedSession(acpId: string): Promise<IAcpSessionInfo | undefined> {
		const listed = await this._listAllSessions();
		return listed?.find(info => info.sessionId === acpId);
	}

	/** The ACP session id behind a host session URI: the recorded one, or the URI's id for sessions minted from discovery. */
	private _acpIdForSession(session: URI): string | undefined {
		for (const [acpId, hostSession] of this._hostSessionByAcpId) {
			if (hostSession.toString() === session.toString()) {
				return acpId;
			}
		}
		return session.scheme === this.id ? AgentSession.id(session) : undefined;
	}

	private _toDiscoveredChat(info: IAcpSessionInfo): IAgentDiscoveredChat | undefined {
		if (!info.sessionId) {
			return undefined;
		}
		const hostSession = this._hostSessionByAcpId.get(info.sessionId);
		const session = hostSession ?? hostSessionUri(this.id, info.sessionId);
		if (!session) {
			return undefined;
		}
		const updatedAt = info.updatedAt ? Date.parse(info.updatedAt) : NaN;
		const modifiedTime = Number.isFinite(updatedAt) ? updatedAt : Date.now();
		return {
			chat: URI.parse(deriveLegacyDefaultChat(session)),
			startTime: modifiedTime,
			modifiedTime,
			...(info.title ? { summary: info.title } : {}),
			...(info.cwd ? { workingDirectories: [URI.file(info.cwd)] } : {}),
			session,
			external: hostSession === undefined,
		};
	}

	private _noteHostSession(acpId: string, hostSession: URI): void {
		this._hostSessionByAcpId.set(acpId, hostSession);
	}

	// #endregion

	private _providerData(state: IAcpChatState): string {
		return JSON.stringify({ sessionId: state.sessionId, cwd: state.cwd, defaultModelId: state.defaultModelId });
	}

	private _track(chat: URI, sessionId: string, cwd: string, connection: IAcpConnection | undefined, owner: () => URI, mcpServers: readonly AcpMcpServer[]): IAcpChatState {
		const now = Date.now();
		const state: IAcpChatState = { chat, sessionId, cwd, owner, mcpServers, createdAt: now, modifiedAt: now, connection, configOptions: [], turn: undefined };
		this._chats.set(chat.toString(), state);
		this._chatBySessionId.set(sessionId, state);
		return state;
	}

	private _untrack(state: IAcpChatState): void {
		if (this._chats.get(state.chat.toString()) === state) {
			this._chats.delete(state.chat.toString());
		}
		if (this._chatBySessionId.get(state.sessionId) === state) {
			this._chatBySessionId.delete(state.sessionId);
		}
	}

	private async _closeChat(chat: URI): Promise<void> {
		this._provisional.get(chat.toString())?.preparing?.cancel();
		this._provisional.delete(chat.toString());
		const state = this._chats.get(chat.toString());
		if (state) {
			await this._closeNativeChat(state);
		}
	}

	private async _closeNativeChat(state: IAcpChatState): Promise<void> {
		this._untrack(state);
		state.preparingTurn?.cancel();
		this._cancelPermissions(state.turn);
		const connection = state.connection;
		state.connection = undefined;
		await this._closeNativeSession(state.sessionId, connection);
	}

	private async _closeNativeSession(sessionId: string, connection: IAcpConnection | undefined): Promise<void> {
		if (connection?.initialize.agentCapabilities?.sessionCapabilities?.close) {
			await connection.client.request('session/close', { sessionId }).catch(error => {
				this._logService.warn(`[ACP:${this._config.id}] session/close failed: ${error instanceof Error ? error.message : String(error)}`);
			});
		}
		if (connection?.dedicated) {
			connection.disposables.dispose();
		}
	}

	private async _sendMessage(chat: URI, prompt: string, attachments: readonly MessageAttachment[] | undefined, turnId: string | undefined, workingDirectories?: readonly URI[]): Promise<void> {
		const key = chat.toString();
		const pending = this._provisional.get(key);
		// Snapshot the user's choice before any native creation or rebind; later edits belong to the next turn.
		const owner = pending ? pending.owner.get() : this._requireChat(chat).owner();
		const config = this._configuration.getChatConfigValues({ session: owner.toString(), chat: key });
		const selected = selectedAcpMode(config ?? pending?.options?.config, this._modeHints);
		if (pending) {
			if (pending.preparing) {
				throw new Error(localize('acp.busy', "{0} is still working on the previous turn.", this._displayName));
			}
			const preparing = pending.preparing = new CancellationTokenSource();
			try {
				const shared = await this._getConnection();
				const directory = workingDirectories?.[0];
				const servers = await this._mcp.forNewSession(pending.owner.get(), shared.initialize.agentCapabilities, directory ? { kind: 'directory', uri: directory } : { kind: 'workspaceless' });
				if (!servers) {
					throw new Error(localize('acp.pendingWorkspace', "The chat workspace is not ready yet."));
				}
				if (!preparing.token.isCancellationRequested) {
					const result = await this._createNativeChat(chat, pending.owner, { ...pending.options, config: undefined }, directory?.fsPath ?? os.homedir(), shared, servers, preparing.token);
					if (this._provisional.get(key) !== pending) {
						return;
					}
					this._provisional.delete(key);
					this._onDidMaterializeChat.fire({ chat, result, workingDirectories, project: pending.options?.project });
					this._refreshModeConfig(this._requireChat(chat), true);
				}
				if (preparing.token.isCancellationRequested) {
					this._fire(new AcpTurnMapper(chat, turnId ?? generateUuid()).finish('cancelled'));
					return;
				}
			} catch (error) {
				if (!preparing.token.isCancellationRequested) {
					throw error;
				}
				if (this._provisional.get(key) === pending) {
					this._fire(new AcpTurnMapper(chat, turnId ?? generateUuid()).finish('cancelled'));
				}
				return;
			} finally {
				pending.preparing = undefined;
				preparing.dispose();
			}
		}
		const state = this._requireChat(chat);
		if (state.preparingTurn || (state.turn && !state.turn.ended)) {
			throw new Error(localize('acp.busy', "{0} is still working on the previous turn.", this._displayName));
		}
		const previousConnection = state.connection;
		const preparingTurn = new CancellationTokenSource();
		state.preparingTurn = preparingTurn;
		const mapper = new AcpTurnMapper(chat, turnId ?? generateUuid());
		let connection: IAcpConnection;
		try {
			connection = await this._ensureBound(state);
			if (selected !== undefined && !preparingTurn.token.isCancellationRequested) {
				await this._setMode(state, connection, selected, preparingTurn.token);
			}
			if (connection !== previousConnection) {
				this._refreshModeConfig(state);
			}
			if (preparingTurn.token.isCancellationRequested) {
				this._fire(mapper.finish('cancelled'));
				return;
			}
		} catch (error) {
			if (!preparingTurn.token.isCancellationRequested) {
				throw error;
			}
			this._fire(mapper.finish('cancelled'));
			return;
		} finally {
			state.preparingTurn = undefined;
			preparingTurn.dispose();
		}
		state.turn = mapper;
		state.modifiedAt = Date.now();
		const content: AcpContentBlock[] = [{ type: 'text', text: prompt }, ...attachmentsToContent(attachments)];
		// session/prompt resolves only when the turn ends; progress streams as notifications.
		connection.client.request('session/prompt', { sessionId: state.sessionId, prompt: content }).then(
			result => this._fire(mapper.finish(result.stopReason)),
			error => this._fire(mapper.fail('acpError', this._describeError(error, connection).message)),
		).finally(() => this._cancelPermissions(mapper));
	}

	private async _abort(chat: URI): Promise<void> {
		this._provisional.get(chat.toString())?.preparing?.cancel();
		const state = this._chats.get(chat.toString());
		if (state?.preparingTurn) {
			state.preparingTurn.cancel();
			return;
		}
		if (!state?.connection || !state.turn || state.turn.ended) {
			return;
		}
		this._cancelPermissions(state.turn);
		state.connection.client.notify('session/cancel', { sessionId: state.sessionId });
	}

	private async _changeModel(chat: URI, model: ModelSelection): Promise<void> {
		const pending = this._provisional.get(chat.toString());
		if (pending) {
			pending.options = { ...pending.options, model };
			return;
		}
		const state = this._requireChat(chat);
		return this._setModel(state, await this._ensureBound(state), model);
	}

	private async _setModel(state: IAcpChatState, connection: IAcpConnection, model: ModelSelection): Promise<void> {
		const option = modelOption(state.configOptions);
		const offered = new Set(option ? peerModelChoices([option]).map(choice => choice.value) : []);
		const id = decodeAcpModelId(model.id, offered) ?? state.defaultModelId;
		if (!id || option?.currentValue === id) {
			return;
		}
		if (!option || !offered.has(id)) {
			throw new Error(localize('acp.missingModel', "{0} does not offer model \"{1}\" for this session.", this._displayName, id));
		}
		const result = await connection.client.request('session/set_config_option', { sessionId: state.sessionId, configId: option.id, value: id });
		if (state.connection === connection) {
			const previous = state.modes;
			this._applySetup(state, { configOptions: result.configOptions });
			this._publishModeChange(state, previous);
		}
	}

	private async _setMode(state: IAcpChatState, connection: IAcpConnection, mode: string, token = CancellationToken.None): Promise<void> {
		const modes = state.modes;
		if (!modes?.choices.some(choice => choice.id === mode)) {
			throw new Error(localize('acp.missingMode', "{0} does not offer mode \"{1}\" for this session.", this._displayName, mode));
		}
		if (mode === modes.current && !state.modeConfirmationPending) {
			return;
		}
		state.modeConfirmationPending = true;
		if (modes.configId !== undefined) {
			const result = await connection.client.request('session/set_config_option', { sessionId: state.sessionId, configId: modes.configId, value: mode }, token);
			if (state.connection === connection) {
				this._applySetup(state, { configOptions: result.configOptions });
				this._publishModeChange(state, modes);
			}
		} else {
			await connection.client.request('session/set_mode', { sessionId: state.sessionId, modeId: mode }, token);
			if (state.connection === connection) {
				state.modes = { ...modes, current: mode };
			}
		}
		if (state.connection !== connection || state.modes?.current !== mode) {
			throw new Error(localize('acp.unconfirmedMode', "{0} did not confirm the selected mode.", this._displayName));
		}
		state.modeConfirmationPending = false;
	}

	private _publishModeChange(state: IAcpChatState, previous: IAcpModes | undefined): void {
		const before = previous?.current;
		const hasCurrent = state.modes?.choices.some(choice => choice.id === state.modes?.current);
		const target = { session: state.owner().toString(), chat: state.chat.toString() };
		const selected = selectedAcpMode(this._configuration.getChatConfigValues(target), this._modeHints);
		if (!equals(previous?.choices, state.modes?.choices) || previous?.choices.some(choice => choice.id === before) !== hasCurrent) {
			this._refreshModeConfig(state, selected !== undefined && selected !== before);
		} else if (state.modes && before !== state.modes.current && !state.preparingTurn) {
			if (selected === undefined || selected === before) {
				this._configuration.updateChatConfig(target, acpModeConfig(state.modes, this._modeHints).values);
			}
		}
	}

	private _requireChat(chat: URI): IAcpChatState {
		const state = this._chats.get(chat.toString());
		if (!state) {
			throw new Error(localize('acp.notOpen', "{0} chat is not open: {1}", this._displayName, chat.toString()));
		}
		return state;
	}

	private _refreshModeConfig(state: IAcpChatState, keepSelection = false): void {
		const target = { session: state.owner().toString(), chat: state.chat.toString() };
		this._configuration.refreshChatConfig(target, current => {
			const result = acpModeConfig(state.modes, this._modeHints, current);
			// A newer selection made while the peer was answering belongs to the next turn.
			if (keepSelection || state.preparingTurn) {
				const pending = selectedAcpMode(current.values, this._modeHints);
				if (pending && state.modes?.choices.some(choice => choice.id === pending)) {
					return acpModeConfig({ ...state.modes, current: pending }, this._modeHints, current);
				}
			}
			return result;
		});
	}

	private _applySetup(state: IAcpChatState, setup: IAcpSessionSetup | null | undefined): void {
		const modes = readAcpModes(setup);
		if (modes || (setup?.configOptions && state.modes?.configId !== undefined)) {
			// Config options are a full snapshot; an omitted select no longer exists.
			state.modes = modes;
		}
		if (setup?.configOptions) {
			state.configOptions = setup.configOptions;
			const current = modelOption(setup.configOptions)?.currentValue;
			if (!state.defaultModelId && typeof current === 'string') {
				state.defaultModelId = current;
			}
			const models = modelsFromConfigOptions(this.id, setup.configOptions);
			if (models.length) {
				this._models.set([defaultModel(this.id), ...models], undefined);
			}
		}
	}

	// #endregion

	// #region Agent → client traffic

	private _handleSessionUpdate(client: IAcpClient, params: IAcpSessionNotification): void {
		const state = this._chatBySessionId.get(params.sessionId);
		if (!state || state.connection?.client !== client) {
			// Replayed history (session/load) or updates after a turn ended.
			return;
		}
		if (params.update.sessionUpdate === 'current_mode_update' || params.update.sessionUpdate === 'config_option_update') {
			const previous = state.modes;
			if (params.update.sessionUpdate === 'config_option_update') {
				this._applySetup(state, { configOptions: (params.update as { configOptions: readonly IAcpSessionConfigOption[] }).configOptions });
			} else if (state.modes && hasKey(params.update, { currentModeId: true }) && typeof params.update.currentModeId === 'string') {
				state.modes = { ...state.modes, current: params.update.currentModeId };
			}
			this._publishModeChange(state, previous);
			return;
		}
		const update = params.update;
		if (!state.turn) {
			return;
		}
		this._fire(state.turn.map(update));
	}

	private _handlePermissionRequest(client: IAcpClient, params: IAcpRequestPermissionParams): Promise<IAcpRequestPermissionResult> {
		const state = this._chatBySessionId.get(params.sessionId);
		if (!state?.turn || state.connection?.client !== client || state.turn.ended) {
			return Promise.resolve({ outcome: { outcome: 'cancelled' } });
		}
		const turn = state.turn;
		const toolCallId = turn.hostToolCallId(params.toolCall.toolCallId);
		const title = params.toolCall.title || params.toolCall.kind || localize('acp.tool', "Tool");
		return new Promise(resolve => {
			this._pendingPermissions.set(toolCallId, { turn, options: params.options, resolve });
			this._fire(turn.beginPermission(params.toolCall));
			const signal: IAgentToolPendingConfirmationSignal = {
				kind: 'pending_confirmation',
				chat: state.chat,
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId,
					toolName: params.toolCall.kind || 'other',
					displayName: title,
					invocationMessage: title,
					toolInput: turn.toolInput(toolCallId),
					confirmationTitle: title,
				},
				permissionKind: permissionKindForTool(params.toolCall.kind ?? undefined),
			};
			this._onDidChatProgress.fire(signal);
		});
	}

	respondToPermissionRequest(requestId: string, approved: boolean, context?: IAgentPermissionResponseContext): void {
		const pending = this._pendingPermissions.get(requestId);
		if (!pending) {
			return;
		}
		this._pendingPermissions.delete(requestId);
		const optionId = choosePermissionOption(pending.options, approved, context?.selectedOptionId);
		pending.resolve(optionId ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } });
	}

	private _cancelPermissions(turn: AcpTurnMapper | undefined): void {
		for (const [toolCallId, pending] of this._pendingPermissions) {
			if (pending.turn === turn) {
				this._pendingPermissions.delete(toolCallId);
				pending.resolve({ outcome: { outcome: 'cancelled' } });
			}
		}
	}

	// #endregion

	// #region Required IAgent surface without ACP-specific behavior

	async getChatMetadata(chat: URI, context?: URI | IAgentChatContext, providerData?: string, options?: IAgentChatMetadataOptions): Promise<IAgentChatMetadata | undefined> {
		if (context && !this._chats.has(chat.toString()) && options?.activation === 'restore') {
			await this.materializeChat(chat, context, providerData);
		}
		const state = this._chats.get(chat.toString());
		if (state) {
			const current = modelOption(state.configOptions)?.currentValue;
			return { chat, startTime: state.createdAt, modifiedTime: state.modifiedAt, workingDirectories: [URI.file(state.cwd)], ...(typeof current === 'string' ? { model: { id: encodeAcpModelId(current) } } : {}) };
		}
		const data = parseProviderData(providerData);
		return data && options?.registryFallback ? { chat, ...options.registryFallback, workingDirectories: [URI.file(data.cwd)] } : undefined;
	}

	async listChatsToMigrate(): Promise<AgentChatMigrationResult> {
		return [];
	}

	getOrCreateActiveClient(_chat: URI, _context: URI | IAgentChatContext, client: { readonly clientId: string; readonly displayName?: string }): IActiveClient {
		return { clientId: client.clientId, displayName: client.displayName, tools: [], customizations: [] };
	}

	removeActiveClient(): void { }

	onClientToolCallComplete(): void { }

	respondToUserInputRequest(): void { }

	async resolveChatConfig(params: IAgentResolveChatConfigParams): Promise<ResolveSessionConfigResult> {
		const hints = this._modeHints;
		const selected = selectedAcpMode(params.config, hints);
		const result = acpModeConfig({ choices: hints, current: selected ?? hints[0]?.id }, hints);
		// The first hint labels the draft control; only a user selection overrides the peer's own default.
		return { schema: result.schema, values: { ...params.config, ...(selected ? result.values : {}) } };
	}

	private get _modeHints() {
		return this._config.modes ?? [];
	}

	getBoundChatConfig(chat: URI, base: ResolveSessionConfigResult | undefined): ResolveSessionConfigResult | undefined {
		const state = this._chats.get(chat.toString());
		return state ? acpModeConfig(state.modes, this._modeHints, base) : base;
	}

	getInheritedChatConfig(): undefined {
		return undefined;
	}

	async chatConfigCompletions(_params: IAgentChatConfigCompletionsParams): Promise<SessionConfigCompletionsResult> {
		return { items: [] };
	}

	async getChatCustomizations(chat: URI, context: URI | IAgentChatContext): Promise<readonly Customization[]> {
		const state = this._chats.get(chat.toString());
		return this._mcp.customizations(this.id, resolveAgentChatContext(context, chat).owner.get(), state?.connection ? state.mcpServers : []);
	}

	async setWorkingDirectory(): Promise<void> {
		throw new Error(localize('acp.workingDirectory', "{0} sessions cannot change their working directory.", this._displayName));
	}

	getProtectedResources() {
		return [];
	}

	async authenticate(): Promise<boolean> {
		return true;
	}

	async shutdown(): Promise<void> {
		for (const pending of this._provisional.values()) {
			pending.preparing?.cancel();
		}
		this._provisional.clear();
		this._peers.clear();
		const connection = this._connection;
		this._connection = undefined;
		for (const pending of this._pendingPermissions.values()) {
			pending.resolve({ outcome: { outcome: 'cancelled' } });
		}
		this._pendingPermissions.clear();
		if (connection) {
			(await connection.catch(() => undefined))?.disposables.dispose();
		}
	}

	override dispose(): void {
		void this.shutdown();
		super.dispose();
	}

	// #endregion

	private _fire(signals: readonly AgentSignal[]): void {
		for (const signal of signals) {
			this._onDidChatProgress.fire(signal);
		}
	}

	private _describeError(error: unknown, connection: IAcpConnection): Error {
		const code = (error as { code?: unknown } | undefined)?.code;
		if (code === ACP_AUTH_REQUIRED_ERROR_CODE) {
			return new Error(describeAuthRequired(this._displayName, connection.initialize.authMethods));
		}
		return error instanceof Error ? error : new Error(String(error));
	}
}

function parseProviderData(providerData: string | undefined): IAcpChatProviderData | undefined {
	if (!providerData) {
		return undefined;
	}
	try {
		const data = JSON.parse(providerData) as Partial<IAcpChatProviderData>;
		if (typeof data?.sessionId !== 'string' || typeof data.cwd !== 'string') {
			return undefined;
		}
		return { sessionId: data.sessionId, cwd: data.cwd, defaultModelId: typeof data.defaultModelId === 'string' ? data.defaultModelId : undefined };
	} catch {
		return undefined;
	}
}

function attachmentsToContent(attachments: readonly MessageAttachment[] | undefined): AcpContentBlock[] {
	const blocks: AcpContentBlock[] = [];
	for (const attachment of attachments ?? []) {
		if (attachment.type === MessageAttachmentKind.Resource) {
			const uri = URI.parse(attachment.uri);
			blocks.push({ type: 'resource_link', uri: attachment.uri, name: attachment.label || basename(uri.path) });
		}
	}
	return blocks;
}

/** The host session URI for a session id the peer chose, or undefined when it cannot form one (a leading `/` is rejected by `URI`). */
function hostSessionUri(provider: string, peerSessionId: string): URI | undefined {
	try {
		return AgentSession.uri(provider, peerSessionId);
	} catch {
		return undefined;
	}
}

function defaultModel(provider: string): IAgentModelInfo {
	return { provider, id: ACP_AGENT_DEFAULT_MODEL_ID, name: localize('acp.defaultModel', "Agent Default"), supportsVision: false };
}

/** The option that picks the model: the first select the peer categorizes as `model`. */
function modelOption(options: readonly IAcpSessionConfigOption[]): IAcpSessionConfigOption | undefined {
	return options.find(o => o.category === 'model' && o.type === 'select');
}

function peerModelChoices(options: readonly IAcpSessionConfigOption[]): { readonly value: string; readonly name: string }[] {
	const option = modelOption(options);
	const choices: { value: string; name: string }[] = [];
	const seen = new Set<string>();
	for (const entry of option?.options ?? []) {
		for (const choice of hasKey(entry, { options: true }) ? entry.options : [entry]) {
			if (!seen.has(choice.value)) {
				seen.add(choice.value);
				choices.push({ value: choice.value, name: choice.name });
			}
		}
	}
	return choices;
}

/** The catalog of a peer's models. Their ids are escaped where the host or workbench give an id a meaning. */
export function modelsFromConfigOptions(provider: string, options: readonly IAcpSessionConfigOption[]): IAgentModelInfo[] {
	return peerModelChoices(options).map(choice => ({ provider, id: encodeAcpModelId(choice.value), name: choice.name, supportsVision: false, _meta: createAgentModelGroupMeta(provider) }));
}

export function choosePermissionOption(options: readonly IAcpPermissionOption[], approved: boolean, selectedOptionId: string | undefined): string | undefined {
	const preferred = approved ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always'];
	if (selectedOptionId && options.some(o => o.optionId === selectedOptionId && preferred.includes(o.kind))) {
		return selectedOptionId;
	}
	for (const kind of preferred) {
		const option = options.find(o => o.kind === kind);
		if (option) {
			return option.optionId;
		}
	}
	return undefined;
}

function permissionKindForTool(kind: string | undefined): IAgentToolPendingConfirmationSignal['permissionKind'] {
	switch (kind) {
		case 'edit':
		case 'delete':
		case 'move':
			return AgentPermissionKind.Write;
		case 'execute':
			return AgentPermissionKind.Shell;
		case 'read':
		case 'search':
			return AgentPermissionKind.Read;
		case 'fetch':
			return AgentPermissionKind.Url;
		default:
			return undefined;
	}
}

export function describeAuthRequired(displayName: string, methods: readonly IAcpAuthMethod[] | undefined): string {
	const hints = (methods ?? []).map(m => m.description || m.name).filter(Boolean);
	return hints.length
		? localize('acp.authHints', "{0} needs you to sign in: {1}", displayName, hints.join('; '))
		: localize('acp.authRequired', "{0} needs you to sign in. Run the agent in a terminal to complete authentication.", displayName);
}
