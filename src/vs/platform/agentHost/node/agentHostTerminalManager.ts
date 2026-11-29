/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import { DeferredPromise, raceCancellablePromises, timeout } from '../../../base/common/async.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { dirname, parse as pathParse } from '../../../base/common/path.js';
import * as platform from '../../../base/common/platform.js';
import { getSystemShell } from '../../../base/node/shell.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { AiAgentEnvValue, AiAgentEnvVar } from '../../chat/common/aiAgentEnv.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import { IProductService } from '../../product/common/productService.js';
import { getShellIntegrationInjection } from '../../terminal/node/terminalEnvironment.js';
import { AgentHostConfigKey, agentHostCustomizationConfigSchema } from '../common/agentHostCustomizationConfig.js';
import { ActionType } from '../common/state/protocol/actions.js';
import type { CreateTerminalParams } from '../common/state/protocol/commands.js';
import { TerminalClaim, TerminalContentPart, TerminalInfo, TerminalState, TerminalClaimKind, TerminalLifecycleStatus } from '../common/state/protocol/state.js';
import { isTerminalAction } from '../common/state/sessionActions.js';
import { ROOT_STATE_URI } from '../common/state/sessionState.js';
import { AGENT_HOST_TERMINAL_MAX_CONTENT_LENGTH, AGENT_HOST_TERMINAL_TRIMMED_CONTENT_LENGTH } from '../common/terminalConstants.js';
import { IAgentConfigurationService } from './agentConfigurationService.js';
import { AgentHostHeadlessTerminal } from './agentHostHeadlessTerminal.js';
import { isZsh } from './agentHostShellUtils.js';
import { AgentHostStateManager, IAgentHostStateManager } from './agentHostStateManager.js';
import { Osc633Event, Osc633EventType, Osc633ParseSegment, Osc633Parser } from './osc633Parser.js';

const WAIT_FOR_PROMPT_TIMEOUT = 10_000;
const HEADLESS_TERMINAL_SCROLLBACK = 0;
const DSR_CURSOR_POSITION_QUERY = '\x1b[6n';
const DEC_DSR_CURSOR_POSITION_QUERY = '\x1b[?6n';
const OSC_FOREGROUND_COLOR_QUERY_ST = '\x1b]10;?\x1b\\';
const OSC_FOREGROUND_COLOR_QUERY_BEL = '\x1b]10;?\x07';
const OSC_BACKGROUND_COLOR_QUERY_ST = '\x1b]11;?\x1b\\';
const OSC_BACKGROUND_COLOR_QUERY_BEL = '\x1b]11;?\x07';
const TERMINAL_QUERIES_SUPPRESSED_FROM_CLIENT = [
	DEC_DSR_CURSOR_POSITION_QUERY,
	DSR_CURSOR_POSITION_QUERY,
	OSC_FOREGROUND_COLOR_QUERY_ST,
	OSC_FOREGROUND_COLOR_QUERY_BEL,
	OSC_BACKGROUND_COLOR_QUERY_ST,
	OSC_BACKGROUND_COLOR_QUERY_BEL,
];
const TERMINAL_QUERY_SUPPRESSION_REGEX = /\x1b(?:\[\??6n|\]1[01];\?(?:\x07|\x1b\\))/g;
const TERMINAL_QUERY_PREFIXES_SUPPRESSED_FROM_CLIENT = [...new Set(TERMINAL_QUERIES_SUPPRESSED_FROM_CLIENT.flatMap(query => {
	const prefixes: string[] = [];
	for (let i = 1; i < query.length; i++) {
		prefixes.push(query.substring(0, i));
	}
	return prefixes;
}))].sort((a, b) => b.length - a.length);

export const IAgentHostTerminalManager = createDecorator<IAgentHostTerminalManager>('agentHostTerminalManager');

export interface ICommandFinishedEvent {
	commandId: string;
	exitCode: number | undefined;
	command: string;
	output: string;
}

export interface ITerminalQueryFilterState {
	pendingData: string;
}

export interface ISendTextOptions {
	shouldExecute: boolean;
	/**
	 * Match workbench terminal sendText: wrap in bracketed paste markers only
	 * when requested by the caller and enabled by the terminal.
	 */
	bracketedPasteMode?: boolean;
}

export interface IFormatTerminalTextOptions {
	shouldExecute: boolean;
	forceBracketedPasteMode?: boolean;
}

// Return immediately when no partial query is buffered and this chunk contains no escape character.
export function removeTerminalQueriesSuppressedFromClient(data: string, state: ITerminalQueryFilterState): string {
	if (!state.pendingData && !data.includes('\x1b')) {
		return data;
	}

	const combinedData = state.pendingData + data;
	const pendingData = getTerminalQueryPrefixSuppressedFromClient(combinedData);
	const dataToFilter = pendingData ? combinedData.substring(0, combinedData.length - pendingData.length) : combinedData;
	state.pendingData = pendingData;
	return dataToFilter.replace(TERMINAL_QUERY_SUPPRESSION_REGEX, '');
}

function getTerminalQueryPrefixSuppressedFromClient(data: string): string {
	for (const prefix of TERMINAL_QUERY_PREFIXES_SUPPRESSED_FROM_CLIENT) {
		if (data.endsWith(prefix)) {
			return prefix;
		}
	}
	return '';
}

export function formatTerminalText(data: string, options: IFormatTerminalTextOptions): string {
	if (options.forceBracketedPasteMode) {
		data = `\x1b[200~${data}\x1b[201~`;
	}
	data = data.replace(/\r?\n/g, '\r');
	if (options.shouldExecute && !data.endsWith('\r')) {
		data += '\r';
	}
	return data;
}

/**
 * Service interface for terminal management in the agent host.
 */
export interface IAgentHostTerminalManager {
	readonly _serviceBrand: undefined;
	createTerminal(params: CreateTerminalParams, options?: { shell?: string; preventShellHistory?: boolean; nonInteractive?: boolean; vscodeTerminalIdentity?: boolean }): Promise<void>;
	writeInput(uri: string, data: string): void;
	sendText(uri: string, data: string, options: ISendTextOptions): Promise<void>;
	/**
	 * Pauses PTY output for a terminal until the returned hold and every other
	 * hold on it is disposed. Returns `undefined` for terminals without a PTY.
	 */
	holdOutput(uri: string): IDisposable | undefined;
	onData(uri: string, cb: (data: string) => void): IDisposable;
	onExit(uri: string, cb: (exitCode: number) => void): IDisposable;
	onClaimChanged(uri: string, cb: (claim: TerminalClaim) => void): IDisposable;
	onCommandFinished(uri: string, cb: (event: ICommandFinishedEvent) => void): IDisposable;
	createAltBufferPromise(uri: string, store: DisposableStore): Promise<void>;
	getContent(uri: string): string | undefined;
	getClaim(uri: string): TerminalClaim | undefined;
	hasTerminal(uri: string): boolean;
	supportsCommandDetection(uri: string): boolean;
	disposeTerminal(uri: string): void;
	getTerminalInfos(): TerminalInfo[];
	getTerminalState(uri: string): TerminalState | undefined;
	getDefaultShell(): Promise<string>;
	createOutputTerminal(uri: string, options: { title: string; claim: TerminalClaim }): void;
	appendOutputTerminalData(uri: string, data: string): void;
	resetOutputTerminal(uri: string): void;
	replaceOutputTerminalData(uri: string, data: string): void;
	finalizeOutputTerminal(uri: string, exitCode: number | undefined): void;
}

// node-pty is loaded dynamically to avoid bundling issues in non-node environments
let nodePtyModule: typeof import('node-pty') | undefined;
async function getNodePty(): Promise<typeof import('node-pty')> {
	if (!nodePtyModule) {
		nodePtyModule = await import('node-pty');
	}
	return nodePtyModule;
}

/** Per-terminal command detection tracking state. */
interface ICommandTracker {
	readonly parser: Osc633Parser;
	readonly nonce: string;
	commandCounter: number;
	detectionAvailableEmitted: boolean;
	pendingCommandLine?: string;
	activeCommandId?: string;
	activeCommandTimestamp?: number;
}

/** Represents a single managed terminal with its PTY process. */
interface IManagedTerminal {
	readonly uri: string;
	readonly store: DisposableStore;
	readonly pty: import('node-pty').IPty;
	readonly onDataEmitter: Emitter<string>;
	readonly onExitEmitter: Emitter<number>;
	readonly onClaimChangedEmitter: Emitter<TerminalClaim>;
	readonly onCommandFinishedEmitter: Emitter<ICommandFinishedEvent>;
	title: string;
	cwd: string;
	cols: number;
	rows: number;
	content: TerminalContentPart[];
	contentSize: number;
	claim: TerminalClaim;
	lifecycle: TerminalState['lifecycle'];
	commandTracker?: ICommandTracker;
	headlessTerminal?: AgentHostHeadlessTerminal;
	terminalQueryFilterState: ITerminalQueryFilterState;
	/** Active {@link IAgentHostTerminalManager.holdOutput} holds; PTY output is paused while non-zero. */
	outputHolds: number;
	/** Parsed output not yet dispatched because a hold started while it was being dispatched; sent in order on release. */
	heldSegments: Osc633ParseSegment[];
	/** Reports a PTY exit that happened while {@link heldSegments} were waiting, once they are dispatched. */
	heldExit?: () => void;
}

/**
 * A lightweight output-only terminal channel: no PTY behind it, plain-text
 * content appended by its owner (e.g. runtime-executed shell tools). Served
 * to subscribers with `isPty: false` so clients skip VT parsing.
 */
interface IOutputTerminal {
	title: string;
	content: TerminalContentPart[];
	contentSize: number;
	claim: TerminalClaim;
	lifecycle: TerminalState['lifecycle'];
}

/**
 * Manages terminal processes for the agent host. Each terminal is backed by
 * a node-pty instance and identified by a protocol URI.
 *
 * Listens to the {@link AgentHostStateManager} for client-dispatched terminal
 * actions (input, resize, claim changes) and dispatches server-originated
 * PTY output back through the state manager.
 */
export class AgentHostTerminalManager extends Disposable implements IAgentHostTerminalManager {
	declare readonly _serviceBrand: undefined;

	private readonly _terminals = new Map<string, IManagedTerminal>();
	private readonly _outputTerminals = new Map<string, IOutputTerminal>();

	constructor(
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@ILogService private readonly _logService: ILogService,
		@IProductService private readonly _productService: IProductService,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
	) {
		super();

		// React to client-dispatched terminal actions flowing through the state manager
		this._register(this._stateManager.onDidEmitEnvelope(envelope => {
			const action = envelope.action;
			if (!isTerminalAction(action)) {
				return;
			}
			const channel = envelope.channel;
			switch (action.type) {
				case ActionType.TerminalInput:
					this._writeInput(channel, action.data);
					break;
				case ActionType.TerminalResized:
					this._resize(channel, action.cols, action.rows);
					break;
				case ActionType.TerminalClaimed:
					this._setClaim(channel, action.claim);
					break;
				case ActionType.TerminalTitleChanged:
					this._setTitle(channel, action.title);
					break;
				case ActionType.TerminalCleared:
					this._clearContent(channel);
					break;
			}
		}));

		// A chat that moves to another session (Block 4) takes its terminals along: they belong to the chat's runtime,
		// so their session claims name the new owner, and deleting the previous owner leaves them running.
		this._register(this._stateManager.onDidChangeChatOwner(({ chat, previous, current }) => {
			for (const [uri, claim] of [
				...[...this._terminals.values()].map(terminal => [terminal.uri, terminal.claim] as const),
				...[...this._outputTerminals].map(([uri, terminal]) => [uri, terminal.claim] as const),
			]) {
				if (claim.kind === TerminalClaimKind.Session && claim.chat === chat && claim.session === previous) {
					this._stateManager.dispatchServerAction(uri, { type: ActionType.TerminalClaimed, claim: { ...claim, session: current } });
				}
			}
		}));
	}

	/** Get metadata for all active terminals (for root state). */
	getTerminalInfos(): TerminalInfo[] {
		return [...this._terminals.values()].map(t => ({
			resource: t.uri,
			title: t.title,
			claim: t.claim,
			lifecycle: t.lifecycle,
		}));
	}

	/** Get the full state for a terminal (for subscribe snapshots). */
	getTerminalState(uri: string): TerminalState | undefined {
		const outputTerminal = this._outputTerminals.get(uri);
		if (outputTerminal) {
			return {
				title: outputTerminal.title,
				content: outputTerminal.content,
				lifecycle: outputTerminal.lifecycle,
				claim: outputTerminal.claim,
				isPty: false,
			};
		}
		const terminal = this._terminals.get(uri);
		if (!terminal) {
			return undefined;
		}
		return {
			title: terminal.title,
			cwd: terminal.cwd,
			cols: terminal.cols,
			rows: terminal.rows,
			content: terminal.content,
			lifecycle: terminal.lifecycle,
			claim: terminal.claim,
			supportsCommandDetection: terminal.commandTracker?.detectionAvailableEmitted,
			isPty: true,
		};
	}

	/**
	 * Create a new terminal backed by node-pty.
	 * Spawns the user's default shell.
	 */
	async createTerminal(params: CreateTerminalParams, options?: { shell?: string; preventShellHistory?: boolean; nonInteractive?: boolean; vscodeTerminalIdentity?: boolean }): Promise<void> {
		const uri = params.channel;
		if (this._terminals.has(uri)) {
			throw new Error(`Terminal already exists: ${uri}`);
		}

		const cwd = await this._resolveCwd(params.cwd, uri);
		const cols = params.cols ?? 80;
		const rows = params.rows ?? 24;

		const shell = options?.shell ?? await this.getDefaultShell();
		const name = platform.isWindows ? 'cmd' : 'xterm-256color';

		this._logService.info(`[TerminalManager] Creating terminal ${uri}: shell=${shell}, cwd=${cwd}, cols=${cols}, rows=${rows}`);

		// Shell integration — inject scripts so the shell emits OSC 633 sequences
		const nonce = generateUuid();
		const env: Record<string, string> = { ...process.env as Record<string, string> };
		if (options?.vscodeTerminalIdentity) {
			// Match the identity workbench terminals set in addTerminalEnvironmentKeys.
			env['TERM_PROGRAM'] = 'vscode';
			env['TERM_PROGRAM_VERSION'] = this._productService.version;
		}
		// Attribute these commands to VS Code. Already inherited from the agent
		// host process; set here as defense in depth.
		env[AiAgentEnvVar] = AiAgentEnvValue;
		if (options?.preventShellHistory) {
			// Picked up by the shell integration scripts to set HISTCONTROL=ignorespace
			// (bash) / HIST_IGNORE_SPACE (zsh), or suppress PSReadLine history (pwsh).
			// Combined with the leading-space prefix applied at command-write time, this
			// prevents agent-executed commands from polluting the user's shell history.
			env['VSCODE_PREVENT_SHELL_HISTORY'] = '1';
		}
		// Zsh-specific fixups for agent tool terminals: disable bang history
		// expansion and enable inline # comments.
		if (params.claim?.kind === TerminalClaimKind.Session && isZsh(shell)) {
			env['VSCODE_AGENT_ZSH_FIXUPS'] = '1';
		}
		if (options?.nonInteractive) {
			// Suppress paging and interactive prompts so that tool-spawned
			// terminals produce clean, machine-friendly output. An empty
			// string disables paging in git, less, and most CLI tools and
			// is safe on all platforms (unlike 'cat' which isn't on Windows PATH).
			env['LC_ALL'] = 'C.UTF-8';
			env['PAGER'] = '';
			env['GIT_PAGER'] = '';
			env['GH_PAGER'] = '';
			env['GIT_TERMINAL_PROMPT'] = '0';
			env['DEBIAN_FRONTEND'] = 'noninteractive';
		}
		let shellArgs: string[] = [];
		if (platform.isMacintosh) {
			const shellName = pathParse(shell).name;
			if (shellName.match(/(zsh|bash)/)) {
				shellArgs = ['--login'];
			}
		}

		const injection = await getShellIntegrationInjection(
			{ executable: shell, args: shellArgs, forceShellIntegration: true },
			{
				shellIntegration: { enabled: true, suggestEnabled: false, nonce },
				windowsUseConptyDll: false,
				environmentVariableCollections: undefined,
				workspaceFolder: undefined,
				isScreenReaderOptimized: false,
			},
			undefined,
			this._logService,
			this._productService,
		);

		let commandTracker: ICommandTracker | undefined;

		if (injection.type === 'injection') {
			this._logService.info(`[TerminalManager] Shell integration injected for ${uri}`);
			if (injection.envMixin) {
				for (const [key, value] of Object.entries(injection.envMixin)) {
					if (value !== undefined) {
						env[key] = value;
					}
				}
			}
			if (injection.newArgs) {
				shellArgs = injection.newArgs;
			}
			if (injection.filesToCopy) {
				for (const f of injection.filesToCopy) {
					try {
						await fs.promises.mkdir(dirname(f.dest), { recursive: true });
						await fs.promises.copyFile(f.source, f.dest);
					} catch {
						// Swallow — another process may be using the same temp dir
					}
				}
			}
			commandTracker = {
				parser: new Osc633Parser(),
				nonce,
				commandCounter: 0,
				detectionAvailableEmitted: false,
			};
		} else {
			this._logService.info(`[TerminalManager] Shell integration not available for ${uri}: ${injection.reason}`);
		}

		const ptyProcess = await this._spawnPty(shell, shellArgs, {
			name,
			cwd,
			env,
			cols,
			rows,
		});

		const store = new DisposableStore();
		const claim: TerminalClaim = params.claim ?? { kind: TerminalClaimKind.Client, clientId: '' };

		const onDataEmitter = store.add(new Emitter<string>());
		const onExitEmitter = store.add(new Emitter<number>());
		const onClaimChangedEmitter = store.add(new Emitter<TerminalClaim>());
		const onCommandFinishedEmitter = store.add(new Emitter<ICommandFinishedEvent>());
		const headlessTerminal = store.add(new AgentHostHeadlessTerminal({
			cols,
			rows,
			scrollback: HEADLESS_TERMINAL_SCROLLBACK,
			logService: this._logService,
		}));

		const managed: IManagedTerminal = {
			uri,
			store,
			pty: ptyProcess,
			onDataEmitter,
			onExitEmitter,
			onClaimChangedEmitter,
			onCommandFinishedEmitter,
			title: params.name ?? shell,
			cwd,
			cols,
			rows,
			content: [],
			contentSize: 0,
			claim,
			lifecycle: { status: TerminalLifecycleStatus.Running },
			commandTracker,
			headlessTerminal,
			terminalQueryFilterState: { pendingData: '' },
			outputHolds: 0,
			heldSegments: [],
		};

		this._terminals.set(uri, managed);
		store.add(headlessTerminal.onResponseData(data => {
			this._logService.debug(`[TerminalManager] Writing headless terminal response for ${uri}: ${JSON.stringify(data)}`);
			try {
				ptyProcess.write(data);
			} catch (err) {
				this._logService.debug(`[TerminalManager] Failed to write headless terminal response for ${uri}: ${err instanceof Error ? err.message : String(err)}`);
			}
		}));

		// Wire PTY events → protocol events
		store.add(toDisposable(() => {
			try { ptyProcess.kill(); } catch { /* already dead */ }
		}));

		const onFirstData = new DeferredPromise<void>();
		const dataListener = ptyProcess.onData(rawData => {
			void managed.headlessTerminal?.writePtyData(rawData);
			this._handlePtyData(managed, rawData);
			onFirstData.complete();
		});
		store.add(toDisposable(() => dataListener.dispose()));

		const exitListener = ptyProcess.onExit(e => {
			onFirstData.complete();
			const reportExit = () => {
				managed.lifecycle = { status: TerminalLifecycleStatus.Exited, exitCode: e.exitCode };
				managed.onExitEmitter.fire(e.exitCode);
				this._stateManager.dispatchServerAction(uri, {
					type: ActionType.TerminalExited,
					exitCode: e.exitCode,
				});
				this._broadcastTerminalList();
			};
			// Held output was read before the exit, so report the exit only after it is dispatched.
			if (managed.heldSegments.length > 0) {
				managed.heldExit = reportExit;
			} else {
				reportExit();
			}
		});
		store.add(toDisposable(() => exitListener.dispose()));

		// Poll for title changes (non-Windows)
		if (!platform.isWindows) {
			const titleInterval = setInterval(() => {
				const newTitle = ptyProcess.process;
				if (newTitle && newTitle !== managed.title) {
					managed.title = newTitle;
					this._stateManager.dispatchServerAction(uri, {
						type: ActionType.TerminalTitleChanged,
						title: newTitle,
					});
					this._broadcastTerminalList();
				}
			}, 200);
			store.add(toDisposable(() => clearInterval(titleInterval)));
		}

		await raceCancellablePromises([onFirstData.p, timeout(WAIT_FOR_PROMPT_TIMEOUT)]);

		this._broadcastTerminalList();
	}

	protected async _spawnPty(file: string, args: string[], options: import('node-pty').IPtyForkOptions | import('node-pty').IWindowsPtyForkOptions): Promise<import('node-pty').IPty> {
		const nodePty = await getNodePty();
		return nodePty.spawn(file, args, options);
	}

	/** Send input data to a terminal's PTY process (from client-dispatched actions). */
	private _writeInput(uri: string, data: string): void {
		this.writeInput(uri, data);
	}

	/**
	 * Pauses reading the terminal's PTY until the returned hold and every
	 * other hold on it is disposed, so a program writing faster than a client
	 * can receive blocks instead of queueing unbounded output. Output already
	 * read when the hold starts is dispatched once the last hold is released.
	 */
	holdOutput(uri: string): IDisposable | undefined {
		const terminal = this._terminals.get(uri);
		if (!terminal) {
			return undefined;
		}
		if (terminal.outputHolds++ === 0) {
			this._setPtyPaused(terminal, true);
		}
		let released = false;
		return toDisposable(() => {
			if (released) {
				return;
			}
			released = true;
			if (--terminal.outputHolds !== 0 || this._terminals.get(uri) !== terminal) {
				return;
			}
			const held = terminal.heldSegments;
			terminal.heldSegments = [];
			this._dispatchSegments(terminal, held);
			const heldExit = terminal.heldExit;
			if (heldExit && terminal.heldSegments.length === 0) {
				terminal.heldExit = undefined;
				heldExit();
			}
			// Dispatching held output can start a new hold, which keeps the PTY paused.
			if (terminal.outputHolds === 0) {
				this._setPtyPaused(terminal, false);
			}
		});
	}

	private _setPtyPaused(terminal: IManagedTerminal, paused: boolean): void {
		try {
			if (paused) {
				terminal.pty.pause();
			} else {
				terminal.pty.resume();
			}
		} catch (err) {
			this._logService.debug(`[TerminalManager] Failed to ${paused ? 'pause' : 'resume'} PTY output for ${terminal.uri}: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	/** Send input data to a terminal's PTY process. */
	writeInput(uri: string, data: string): void {
		const terminal = this._terminals.get(uri);
		if (terminal?.lifecycle.status === TerminalLifecycleStatus.Running) {
			terminal.pty.write(data);
		}
	}

	/** Send formatted text to a terminal's PTY process. */
	async sendText(uri: string, data: string, options: ISendTextOptions): Promise<void> {
		const terminal = this._terminals.get(uri);
		let forceBracketedPasteMode = false;
		if (options.bracketedPasteMode) {
			await terminal?.headlessTerminal?.whenPtyDataFlushed();
			forceBracketedPasteMode = !!terminal?.headlessTerminal?.isBracketedPasteMode();
		}
		this.writeInput(uri, formatTerminalText(data, { shouldExecute: options.shouldExecute, forceBracketedPasteMode }));
	}

	/** Register a callback for PTY data events on a terminal. */
	onData(uri: string, cb: (data: string) => void): IDisposable {
		const terminal = this._terminals.get(uri);
		if (!terminal) {
			return toDisposable(() => { });
		}
		return terminal.onDataEmitter.event(cb);
	}

	/** Register a callback for PTY exit events on a terminal. */
	onExit(uri: string, cb: (exitCode: number) => void): IDisposable {
		const terminal = this._terminals.get(uri);
		if (!terminal) {
			return toDisposable(() => { });
		}
		return terminal.onExitEmitter.event(cb);
	}

	/** Register a callback for terminal claim changes. */
	onClaimChanged(uri: string, cb: (claim: TerminalClaim) => void): IDisposable {
		const terminal = this._terminals.get(uri);
		if (!terminal) {
			return toDisposable(() => { });
		}
		return terminal.onClaimChangedEmitter.event(cb);
	}

	/** Register a callback for command completion events (requires shell integration). */
	onCommandFinished(uri: string, cb: (event: ICommandFinishedEvent) => void): IDisposable {
		const terminal = this._terminals.get(uri);
		if (!terminal) {
			return toDisposable(() => { });
		}
		return terminal.onCommandFinishedEmitter.event(cb);
	}

	createAltBufferPromise(uri: string, store: DisposableStore): Promise<void> {
		const terminal = this._terminals.get(uri);
		if (!terminal?.headlessTerminal) {
			return new Promise(() => { });
		}
		return terminal.headlessTerminal.createAltBufferPromise(store);
	}

	/** Get accumulated scrollback content for a terminal as raw text. */
	getContent(uri: string): string | undefined {
		const terminal = this._terminals.get(uri);
		if (!terminal) {
			return undefined;
		}
		return terminal.content.map(p => p.type === 'command' ? p.output : p.value).join('');
	}

	/** Get the current claim for a terminal. */
	getClaim(uri: string): TerminalClaim | undefined {
		return this._terminals.get(uri)?.claim;
	}

	/** Check whether a terminal exists. */
	hasTerminal(uri: string): boolean {
		return this._terminals.has(uri);
	}

	/** Whether the terminal has shell integration active for command detection. */
	supportsCommandDetection(uri: string): boolean {
		const terminal = this._terminals.get(uri);
		return terminal?.commandTracker?.detectionAvailableEmitted ?? false;
	}

	/** Resize a terminal. */
	private _resize(uri: string, cols: number, rows: number): void {
		const terminal = this._terminals.get(uri);
		if (terminal?.lifecycle.status === TerminalLifecycleStatus.Running) {
			terminal.cols = cols;
			terminal.rows = rows;
			terminal.pty.resize(cols, rows);
			terminal.headlessTerminal?.resize(cols, rows);
		}
	}

	/** Update a terminal's claim. */
	private _setClaim(uri: string, claim: TerminalClaim): void {
		const outputTerminal = this._outputTerminals.get(uri);
		if (outputTerminal) {
			outputTerminal.claim = claim;
			return;
		}
		const terminal = this._terminals.get(uri);
		if (terminal) {
			terminal.claim = claim;
			terminal.onClaimChangedEmitter.fire(claim);
			this._broadcastTerminalList();
		}
	}

	/** Update a terminal's title. */
	private _setTitle(uri: string, title: string): void {
		const terminal = this._terminals.get(uri);
		if (terminal) {
			terminal.title = title;
			this._broadcastTerminalList();
		}
	}

	/** Clear a terminal's scrollback buffer. */
	private _clearContent(uri: string): void {
		const terminal = this._terminals.get(uri);
		if (terminal) {
			terminal.content = [];
			terminal.contentSize = 0;
			terminal.headlessTerminal?.clear();
		}
	}

	/** Process raw PTY output: parse OSC 633 sequences, dispatch actions, track content. */
	private _handlePtyData(managed: IManagedTerminal, rawData: string): void {
		const tracker = managed.commandTracker;

		// Without command detection there are no OSC 633 sequences to
		// interleave — the whole chunk is command output. With a tracker,
		// process cleaned-data and events in stream order so that output which
		// arrives before a CommandFinished marker (commonly in the same PTY
		// read for fast commands) is appended to the command's output BEFORE the
		// finished event snapshots it. Handling all events first would emit
		// CommandFinished with the not-yet-appended output missing.
		const segments: Osc633ParseSegment[] = tracker
			? tracker.parser.parseSegments(rawData)
			: (rawData.length > 0 ? [{ kind: 'data', data: rawData }] : []);
		this._dispatchSegments(managed, segments);
	}

	/**
	 * Dispatches parsed output in stream order. While output is held, the rest
	 * is kept for {@link holdOutput}'s release, so output read before the PTY
	 * paused, or a hold that starts mid-chunk, does not overflow a client.
	 */
	private _dispatchSegments(managed: IManagedTerminal, segments: Osc633ParseSegment[]): void {
		if (managed.heldSegments.length > 0) {
			managed.heldSegments.push(...segments);
			return;
		}
		const tracker = managed.commandTracker;

		// Preserve OSC 633 stream order when emitting AHP actions: command data must remain between
		// TerminalCommandExecuted and TerminalCommandFinished, matching the AHP contract and xterm.
		let pendingClientData = '';
		const flushClientData = (): void => {
			if (pendingClientData.length === 0) {
				return;
			}
			managed.onDataEmitter.fire(pendingClientData);
			this._stateManager.dispatchServerAction(managed.uri, {
				type: ActionType.TerminalData,
				data: pendingClientData,
			});
			pendingClientData = '';
		};

		for (let i = 0; i < segments.length; i++) {
			const segment = segments[i];
			if (segment.kind === 'event') {
				flushClientData();
			}
			// Dispatching an action can start a hold, so check before each segment.
			if (managed.outputHolds > 0) {
				managed.heldSegments = segments.slice(i);
				break;
			}
			if (segment.kind === 'event') {
				this._handleOsc633Event(managed, tracker!, segment.event);
				continue;
			}

			// Agent Host's server-side headless terminal answers CPR but cannot answer
			// OSC color queries. Hide both from client xterms so terminal responses
			// cannot flow back out of order through AgentHostPty.input.
			const cleanedData = removeTerminalQueriesSuppressedFromClient(segment.data, managed.terminalQueryFilterState);
			if (cleanedData.length > 0) {
				this._appendToContent(managed, cleanedData);
				pendingClientData += cleanedData;
			}
		}

		flushClientData();

		// Trim content if too large
		this._trimContent(managed);
	}

	/** Handle a parsed OSC 633 event by dispatching the appropriate protocol actions. */
	private _handleOsc633Event(managed: IManagedTerminal, tracker: ICommandTracker, event: Osc633Event): void {
		// Emit TerminalCommandDetectionAvailable on first sequence
		if (!tracker.detectionAvailableEmitted) {
			tracker.detectionAvailableEmitted = true;
			this._stateManager.dispatchServerAction(managed.uri, {
				type: ActionType.TerminalCommandDetectionAvailable,
			});
		}

		switch (event.type) {
			case Osc633EventType.CommandLine: {
				// Only trust command lines with a valid nonce
				if (event.nonce === tracker.nonce) {
					tracker.pendingCommandLine = event.commandLine;
				}
				break;
			}

			case Osc633EventType.CommandExecuted: {
				const commandId = `cmd-${++tracker.commandCounter}`;
				const commandLine = tracker.pendingCommandLine ?? '';
				const timestamp = Date.now();
				tracker.pendingCommandLine = undefined;
				tracker.activeCommandId = commandId;
				tracker.activeCommandTimestamp = timestamp;

				// Push a new command content part
				managed.content.push({
					type: 'command',
					commandId,
					commandLine,
					output: '',
					timestamp,
					isComplete: false,
				});

				this._stateManager.dispatchServerAction(managed.uri, {
					type: ActionType.TerminalCommandExecuted,
					commandId,
					commandLine,
					timestamp,
				});
				break;
			}

			case Osc633EventType.CommandFinished: {
				const finishedCommandId = tracker.activeCommandId;
				if (!finishedCommandId) {
					break;
				}
				const durationMs = tracker.activeCommandTimestamp !== undefined
					? Date.now() - tracker.activeCommandTimestamp
					: undefined;

				// Mark the command content part as complete and collect output
				let commandLine = '';
				let commandOutput = '';
				for (const part of managed.content) {
					if (part.type === 'command' && part.commandId === finishedCommandId) {
						part.isComplete = true;
						part.exitCode = event.exitCode;
						part.durationMs = durationMs;
						commandLine = part.commandLine;
						commandOutput = part.output;
						break;
					}
				}

				tracker.activeCommandId = undefined;
				tracker.activeCommandTimestamp = undefined;

				managed.onCommandFinishedEmitter.fire({
					commandId: finishedCommandId,
					exitCode: event.exitCode,
					command: commandLine,
					output: commandOutput,
				});

				this._stateManager.dispatchServerAction(managed.uri, {
					type: ActionType.TerminalCommandFinished,
					commandId: finishedCommandId,
					exitCode: event.exitCode,
					durationMs,
				});
				break;
			}

			case Osc633EventType.Property: {
				if (event.key === 'Cwd') {
					managed.cwd = event.value;
					this._stateManager.dispatchServerAction(managed.uri, {
						type: ActionType.TerminalCwdChanged,
						cwd: event.value,
					});
				}
				break;
			}
		}
	}

	/** Append cleaned data to the terminal's structured content array. */
	private _appendToContent(managed: { content: TerminalContentPart[]; contentSize: number }, data: string): void {
		const tail = managed.content.length > 0 ? managed.content[managed.content.length - 1] : undefined;

		if (tail?.type === 'command' && !tail.isComplete) {
			// Active command — append to its output
			tail.output += data;
			managed.contentSize += data.length;
		} else if (tail?.type === 'unclassified') {
			// Extend the existing unclassified part
			tail.value += data;
			managed.contentSize += data.length;
		} else {
			// Start a new unclassified part
			managed.content.push({ type: 'unclassified', value: data });
			managed.contentSize += data.length;
		}
	}

	private _getContentPartSize(part: TerminalContentPart): number {
		return part.type === 'command' ? part.output.length : part.value.length;
	}

	/** Trim content parts to stay within the rolling buffer limit. */
	private _trimContent(managed: { content: TerminalContentPart[]; contentSize: number }): void {
		const maxSize = AGENT_HOST_TERMINAL_MAX_CONTENT_LENGTH;
		const targetSize = AGENT_HOST_TERMINAL_TRIMMED_CONTENT_LENGTH;
		if (managed.contentSize <= maxSize) {
			return;
		}
		// Drop whole parts from the front while possible
		while (managed.contentSize > targetSize && managed.content.length > 1) {
			const removed = managed.content.shift()!;
			managed.contentSize -= this._getContentPartSize(removed);
		}
		// If the single remaining (or first) part is still over budget, trim its text
		if (managed.contentSize > targetSize && managed.content.length > 0) {
			const head = managed.content[0];
			const excess = managed.contentSize - targetSize;
			if (head.type === 'command') {
				head.output = head.output.slice(excess);
			} else {
				head.value = head.value.slice(excess);
			}
			managed.contentSize -= excess;
		}
	}

	/**
	 * Create an output-only terminal channel. Unlike {@link createTerminal}
	 * there is no PTY behind it: the owner appends plain-text output via
	 * {@link appendOutputTerminalData}. The channel is not announced on the
	 * root terminal list — clients discover it through the tool result's
	 * terminal content block and subscribe to its URI.
	 */
	createOutputTerminal(uri: string, options: { title: string; claim: TerminalClaim }): void {
		if (this._terminals.has(uri) || this._outputTerminals.has(uri)) {
			throw new Error(`Terminal already exists: ${uri}`);
		}
		this._outputTerminals.set(uri, {
			title: options.title,
			content: [],
			contentSize: 0,
			claim: options.claim,
			lifecycle: { status: TerminalLifecycleStatus.Running },
		});
	}

	/** Append plain-text data to an output-only terminal and stream it to subscribers. */
	appendOutputTerminalData(uri: string, data: string): void {
		const terminal = this._outputTerminals.get(uri);
		if (!terminal || data.length === 0) {
			return;
		}
		this._appendToContent(terminal, data);
		this._trimContent(terminal);
		this._stateManager.dispatchServerAction(uri, {
			type: ActionType.TerminalData,
			data,
		});
	}

	/** Clear an output-only terminal's content (e.g. when cumulative source output was rewritten). */
	resetOutputTerminal(uri: string): void {
		const terminal = this._outputTerminals.get(uri);
		if (!terminal) {
			return;
		}
		terminal.content = [];
		terminal.contentSize = 0;
		this._stateManager.dispatchServerAction(uri, {
			type: ActionType.TerminalCleared,
		});
	}

	/** Replace an output-only terminal with its authoritative completed content. */
	replaceOutputTerminalData(uri: string, data: string): void {
		const terminal = this._outputTerminals.get(uri);
		if (!terminal) {
			return;
		}
		terminal.content = data ? [{ type: 'unclassified', value: data }] : [];
		terminal.contentSize = data.length;
		this._stateManager.dispatchServerAction(uri, {
			type: ActionType.TerminalCleared,
		});
		if (data) {
			this._stateManager.dispatchServerAction(uri, {
				type: ActionType.TerminalData,
				data,
			});
		}
	}

	/** Record the command's exit on an output-only terminal and notify subscribers. */
	finalizeOutputTerminal(uri: string, exitCode: number | undefined): void {
		const terminal = this._outputTerminals.get(uri);
		if (!terminal || terminal.lifecycle.status === TerminalLifecycleStatus.Exited) {
			return;
		}
		terminal.lifecycle = exitCode === undefined
			? { status: TerminalLifecycleStatus.Exited }
			: { status: TerminalLifecycleStatus.Exited, exitCode };
		this._stateManager.dispatchServerAction(uri, exitCode === undefined
			? { type: ActionType.TerminalExited }
			: { type: ActionType.TerminalExited, exitCode });
	}

	/** Dispose a terminal: kill the process and remove it. */
	disposeTerminal(uri: string): void {
		if (this._outputTerminals.delete(uri)) {
			return;
		}
		const terminal = this._terminals.get(uri);
		if (terminal) {
			this._terminals.delete(uri);
			terminal.store.dispose();
			this._broadcastTerminalList();
		}
	}

	async getDefaultShell(): Promise<string> {
		const configured = this._configurationService.getRootValue(agentHostCustomizationConfigSchema, AgentHostConfigKey.DefaultShell);
		if (configured) {
			try {
				await fs.promises.access(configured, fs.constants.X_OK);
				return configured;
			} catch (err) {
				this._logService.warn(`[TerminalManager] Configured defaultShell '${configured}' is not accessible, falling back to system shell: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
		return getSystemShell(platform.OS, process.env);
	}

	/**
	 * Resolves the cwd string from {@link CreateTerminalParams} to an
	 * accessible filesystem path, falling back to $HOME if the requested
	 * directory is missing (otherwise node-pty exits silently with code 1).
	 * Accepts either a `file://` URI string or a raw absolute filesystem path.
	 */
	private async _resolveCwd(cwd: string | undefined, terminalURI: string): Promise<string> {
		let resolved = cwd;
		if (cwd) {
			const parsed = URI.parse(cwd);
			if (parsed.scheme === 'file' && parsed.fsPath && parsed.fsPath !== '/') {
				resolved = parsed.fsPath;
			} else {
				this._logService.warn(`[TerminalManager] Ignoring non-file cwd for ${terminalURI}: ${cwd}`);
			}
		}

		try {
			if (resolved) {
				const stat = await fs.promises.stat(resolved);
				if (stat.isDirectory()) {
					return resolved;
				}
			}
		} catch {
			// fall through to fallback
		}

		const fallback = process.env['HOME'] || process.env['USERPROFILE'] || process.cwd();
		this._logService.warn(`[TerminalManager] cwd '${resolved}' is not accessible, falling back to ${fallback}`);
		return fallback;
	}

	/** Dispatch root/terminalsChanged with the current terminal list. */
	private _broadcastTerminalList(): void {
		this._stateManager.dispatchServerAction(ROOT_STATE_URI, {
			type: ActionType.RootTerminalsChanged,
			terminals: this.getTerminalInfos(),
		});
	}

	override dispose(): void {
		for (const terminal of this._terminals.values()) {
			terminal.store.dispose();
		}
		this._terminals.clear();
		this._outputTerminals.clear();
		super.dispose();
	}
}
