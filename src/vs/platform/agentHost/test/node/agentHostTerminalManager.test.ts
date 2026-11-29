/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { IPty, IPtyForkOptions, IWindowsPtyForkOptions } from 'node-pty';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IProductService } from '../../../product/common/productService.js';
import { ActionType, StateAction } from '../../common/state/protocol/actions.js';
import { TerminalClaimKind, TerminalContentPart, TerminalLifecycleStatus, type TerminalClaim } from '../../common/state/protocol/state.js';
import { buildChatUri, buildDefaultChatUri, SessionStatus } from '../../common/state/sessionState.js';
import { AgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { AgentHostTerminalManager, formatTerminalText, removeTerminalQueriesSuppressedFromClient, type ITerminalQueryFilterState } from '../../node/agentHostTerminalManager.js';
import { Osc633Event, Osc633EventType, Osc633Parser } from '../../node/osc633Parser.js';

/**
 * Tests for the command detection integration in AgentHostTerminalManager.
 *
 * Since AgentHostTerminalManager.createTerminal requires node-pty, these tests
 * exercise the data-handling logic (OSC parsing → action dispatch → content
 * tracking) in isolation by simulating the internal flow.
 */

// ── Helpers to simulate the terminal manager's data pipeline ─────────

/** Minimal command tracker mirroring AgentHostTerminalManager's ICommandTracker. */
interface ITestCommandTracker {
	readonly parser: Osc633Parser;
	readonly nonce: string;
	commandCounter: number;
	detectionAvailableEmitted: boolean;
	pendingCommandLine?: string;
	activeCommandId?: string;
	activeCommandTimestamp?: number;
}

/**
 * Simplified version of AgentHostTerminalManager's data handling pipeline
 * that can be tested without node-pty or a real AgentHostStateManager.
 */
class TestTerminalDataHandler {
	readonly dispatched: StateAction[] = [];
	content: TerminalContentPart[] = [];
	cwd = '/home/user';
	private readonly _terminalQueryFilterState: ITerminalQueryFilterState = { pendingData: '' };

	constructor(
		readonly uri: string,
		readonly tracker: ITestCommandTracker,
	) { }

	/** Simulates AgentHostTerminalManager._handlePtyData */
	handlePtyData(rawData: string): string {
		let cleanedForClient = '';

		// Data is dispatched in stream order relative to command events: flush
		// pending data before handling each event so subscribers observe
		// CommandExecuted -> data -> CommandFinished exactly like the raw
		// stream — see _handlePtyData.
		let pendingClientData = '';
		const flushClientData = (): void => {
			if (pendingClientData.length === 0) {
				return;
			}
			this.dispatched.push({
				type: ActionType.TerminalData,
				data: pendingClientData,
			});
			cleanedForClient += pendingClientData;
			pendingClientData = '';
		};

		for (const segment of this.tracker.parser.parseSegments(rawData)) {
			if (segment.kind === 'event') {
				flushClientData();
				this._handleOsc633Event(segment.event);
				continue;
			}

			const cleanedData = removeTerminalQueriesSuppressedFromClient(segment.data, this._terminalQueryFilterState);
			if (cleanedData.length > 0) {
				this._appendToContent(cleanedData);
				pendingClientData += cleanedData;
			}
		}

		flushClientData();

		return cleanedForClient;
	}

	private _handleOsc633Event(event: Osc633Event): void {
		if (!this.tracker.detectionAvailableEmitted) {
			this.tracker.detectionAvailableEmitted = true;
			this.dispatched.push({
				type: ActionType.TerminalCommandDetectionAvailable,
			});
		}

		switch (event.type) {
			case Osc633EventType.CommandLine: {
				if (event.nonce === this.tracker.nonce) {
					this.tracker.pendingCommandLine = event.commandLine;
				}
				break;
			}
			case Osc633EventType.CommandExecuted: {
				const commandId = `cmd-${++this.tracker.commandCounter}`;
				const commandLine = this.tracker.pendingCommandLine ?? '';
				const timestamp = Date.now();
				this.tracker.pendingCommandLine = undefined;
				this.tracker.activeCommandId = commandId;
				this.tracker.activeCommandTimestamp = timestamp;

				this.content.push({
					type: 'command',
					commandId,
					commandLine,
					output: '',
					timestamp,
					isComplete: false,
				});

				this.dispatched.push({
					type: ActionType.TerminalCommandExecuted,
					commandId,
					commandLine,
					timestamp,
				});
				break;
			}
			case Osc633EventType.CommandFinished: {
				const finishedCommandId = this.tracker.activeCommandId;
				if (!finishedCommandId) {
					break;
				}
				const durationMs = this.tracker.activeCommandTimestamp !== undefined
					? Date.now() - this.tracker.activeCommandTimestamp
					: undefined;

				for (const part of this.content) {
					if (part.type === 'command' && part.commandId === finishedCommandId) {
						part.isComplete = true;
						part.exitCode = event.exitCode;
						part.durationMs = durationMs;
						break;
					}
				}

				this.tracker.activeCommandId = undefined;
				this.tracker.activeCommandTimestamp = undefined;

				this.dispatched.push({
					type: ActionType.TerminalCommandFinished,
					commandId: finishedCommandId,
					exitCode: event.exitCode,
					durationMs,
				});
				break;
			}
			case Osc633EventType.Property: {
				if (event.key === 'Cwd') {
					this.cwd = event.value;
					this.dispatched.push({
						type: ActionType.TerminalCwdChanged,
						cwd: event.value,
					});
				}
				break;
			}
		}
	}

	private _appendToContent(data: string): void {
		const tail = this.content.length > 0 ? this.content[this.content.length - 1] : undefined;
		if (tail && tail.type === 'command' && !tail.isComplete) {
			tail.output += data;
		} else if (tail && tail.type === 'unclassified') {
			tail.value += data;
		} else {
			this.content.push({ type: 'unclassified', value: data });
		}
	}
}

class TestPty implements IPty {
	readonly pid = 1;
	cols = 80;
	rows = 24;
	process = 'test-shell';
	handleFlowControl = false;
	readonly writes: string[] = [];
	readonly dataListenerRegistered = new DeferredPromise<void>();

	private readonly _onData = new Emitter<string>();
	readonly onData: IPty['onData'] = listener => {
		this.dataListenerRegistered.complete();
		return this._onData.event(data => listener(data));
	};

	private readonly _onExit = new Emitter<{ exitCode: number; signal?: number }>();
	readonly onExit: IPty['onExit'] = listener => this._onExit.event(data => listener(data));

	private readonly _onDidWrite = new Emitter<void>();
	readonly onDidWrite = this._onDidWrite.event;

	fireData(data: string): void {
		this._onData.fire(data);
	}

	fireExit(exitCode: number): void {
		this._onExit.fire({ exitCode });
	}

	resize(columns: number, rows: number): void {
		this.cols = columns;
		this.rows = rows;
	}

	clear(): void { }

	write(data: string | Buffer): void {
		this.writes.push(typeof data === 'string' ? data : data.toString());
		this._onDidWrite.fire();
	}

	kill(): void { }
	readonly flowControl: ('pause' | 'resume')[] = [];
	pause(): void { this.flowControl.push('pause'); }
	resume(): void { this.flowControl.push('resume'); }
}

class TestAgentHostTerminalManager extends AgentHostTerminalManager {
	spawnOptions: IPtyForkOptions | IWindowsPtyForkOptions | undefined;

	constructor(
		stateManager: AgentHostStateManager,
		logService: NullLogService,
		productService: IProductService,
		configurationService: AgentConfigurationService,
		private readonly _pty: TestPty,
	) {
		super(stateManager, logService, productService, configurationService);
	}

	protected override async _spawnPty(_file: string, _args: string[], options: IPtyForkOptions | IWindowsPtyForkOptions): Promise<IPty> {
		this.spawnOptions = options;
		this._pty.cols = options.cols ?? this._pty.cols;
		this._pty.rows = options.rows ?? this._pty.rows;
		return this._pty;
	}
}

function osc633(payload: string): string {
	return `\x1b]633;${payload}\x07`;
}

function createHandler(nonce = 'test-nonce'): TestTerminalDataHandler {
	return new TestTerminalDataHandler('terminal://test', {
		parser: new Osc633Parser(),
		nonce,
		commandCounter: 0,
		detectionAvailableEmitted: false,
	});
}

/** Resolves once the terminal manager has written at least `count` chunks to the PTY. */
async function waitForWrites(pty: TestPty, count: number): Promise<void> {
	if (pty.writes.length < count) {
		await Event.toPromise(Event.filter(pty.onDidWrite, () => pty.writes.length >= count));
	}
}

suite('AgentHostTerminalManager – command detection integration', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('formats command input with terminal enter semantics', () => {
		assert.strictEqual(formatTerminalText('echo first\necho second', { shouldExecute: true }), 'echo first\recho second\r');
		assert.strictEqual(formatTerminalText('echo first\r\necho second', { shouldExecute: true }), 'echo first\recho second\r');
		assert.strictEqual(formatTerminalText('echo first\r', { shouldExecute: true }), 'echo first\r');
		assert.strictEqual(formatTerminalText('answer\n', { shouldExecute: false }), 'answer\r');
		assert.strictEqual(formatTerminalText('/tmp/foo\npwd', { shouldExecute: true }), '/tmp/foo\rpwd\r');
		assert.strictEqual(formatTerminalText('echo first\necho second', { shouldExecute: true, forceBracketedPasteMode: true }), '\x1b[200~echo first\recho second\x1b[201~\r');
		assert.strictEqual(formatTerminalText('answer\n', { shouldExecute: false, forceBracketedPasteMode: true }), '\x1b[200~answer\r\x1b[201~');
	});

	test('a chat\'s terminals are claimed by its new session when it moves (Block 4)', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode' } as IProductService;
		const pty = new TestPty();
		const manager = disposables.add(new TestAgentHostTerminalManager(stateManager, logService, productService, configurationService, pty));
		const source = 'copilot:/move-source';
		const target = 'copilot:/move-target';
		for (const session of [source, target]) {
			stateManager.createSession({ resource: session, defaultChat: buildDefaultChatUri(session), provider: 'copilot', title: 'Test', status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString() });
		}
		const moving = buildChatUri(source, 'moving');
		const staying = buildChatUri(source, 'staying');
		for (const chat of [moving, staying]) {
			stateManager.addChat(source, chat, chat);
		}
		const claim = (chat: string, toolCallId: string): TerminalClaim => ({ kind: TerminalClaimKind.Session, session: source, chat, turnId: 'turn', toolCallId });
		const creating = manager.createTerminal({ channel: 'agenthost-terminal://shell/moving-pty', claim: claim(moving, 'pty'), cwd: process.cwd(), cols: 80, rows: 24 }, { shell: '/bin/bash' });
		await pty.dataListenerRegistered.p;
		pty.fireData('prompt');
		await creating;
		manager.createOutputTerminal('agenthost-terminal://shell/moving-output', { title: 'Output', claim: claim(moving, 'output') });
		manager.createOutputTerminal('agenthost-terminal://shell/staying-output', { title: 'Output', claim: claim(staying, 'other') });

		stateManager.reassignChatOwner(moving, target);

		assert.deepStrictEqual(['moving-pty', 'moving-output', 'staying-output'].map(id => {
			const state = manager.getTerminalState(`agenthost-terminal://shell/${id}`)?.claim;
			return state?.kind === TerminalClaimKind.Session ? state.session : undefined;
		}), [target, target, source]);
	});

	test('writes formatted command input to the PTY', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode' } as IProductService;
		const pty = new TestPty();
		const manager = disposables.add(new TestAgentHostTerminalManager(stateManager, logService, productService, configurationService, pty));

		const createTerminal = manager.createTerminal({
			channel: 'agenthost-terminal://test/command-input',
			claim: { kind: TerminalClaimKind.Client, clientId: 'test-client' },
			cwd: process.cwd(),
			cols: 80,
			rows: 24,
		}, { shell: '/bin/bash' });

		await pty.dataListenerRegistered.p;
		pty.fireData('prompt');
		await createTerminal;

		await manager.sendText('agenthost-terminal://test/command-input', 'echo first\necho second', { shouldExecute: true });

		assert.deepStrictEqual(pty.writes, ['echo first\recho second\r']);
	});

	test('pauses PTY output while any output hold is active', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode' } as IProductService;
		const pty = new TestPty();
		const manager = disposables.add(new TestAgentHostTerminalManager(stateManager, logService, productService, configurationService, pty));
		const uri = 'agenthost-terminal://test/held-output';

		const createTerminal = manager.createTerminal({
			channel: uri,
			claim: { kind: TerminalClaimKind.Client, clientId: 'test-client' },
			cwd: process.cwd(),
			cols: 80,
			rows: 24,
		}, { shell: '/bin/bash' });
		await pty.dataListenerRegistered.p;
		pty.fireData('prompt');
		await createTerminal;

		const first = manager.holdOutput(uri);
		const second = manager.holdOutput(uri);
		first?.dispose();
		first?.dispose();
		const whileSecondHeld = [...pty.flowControl];
		second?.dispose();

		assert.deepStrictEqual({ whileSecondHeld, afterRelease: pty.flowControl, unknownTerminal: manager.holdOutput('agenthost-terminal://test/missing') }, {
			whileSecondHeld: ['pause'],
			afterRelease: ['pause', 'resume'],
			unknownTerminal: undefined,
		});
	});

	test('keeps output read in the same chunk once a hold starts and dispatches it in order on release', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode' } as IProductService;
		const pty = new TestPty();
		const manager = disposables.add(new TestAgentHostTerminalManager(stateManager, logService, productService, configurationService, pty));
		const uri = 'agenthost-terminal://test/held-chunk';

		const createTerminal = manager.createTerminal({
			channel: uri,
			claim: { kind: TerminalClaimKind.Client, clientId: 'test-client' },
			cwd: process.cwd(),
			cols: 80,
			rows: 24,
		}, { shell: process.platform === 'win32' ? 'pwsh.exe' : '/bin/bash' });
		await pty.dataListenerRegistered.p;
		pty.fireData(osc633('A'));
		await createTerminal;

		// A client falls behind as soon as the first action of the chunk is dispatched.
		const dispatched: string[] = [];
		let hold: IDisposable | undefined;
		disposables.add(stateManager.onDidEmitEnvelope(({ action }) => {
			if (action.type === ActionType.TerminalCommandExecuted) {
				dispatched.push('executed');
			} else if (action.type === ActionType.TerminalCommandFinished) {
				dispatched.push('finished');
			} else if (action.type === ActionType.TerminalData) {
				dispatched.push(`data:${action.data}`);
			} else {
				return;
			}
			hold ??= manager.holdOutput(uri);
		}));

		pty.fireData(`${osc633('C')}one${osc633('D;0')}${osc633('C')}two${osc633('D;0')}`);
		const whileHeld = [...dispatched];
		hold?.dispose();

		assert.deepStrictEqual({ whileHeld, dispatched, flowControl: pty.flowControl }, {
			whileHeld: ['executed'],
			dispatched: ['executed', 'data:one', 'finished', 'executed', 'data:two', 'finished'],
			flowControl: ['pause', 'resume'],
		});
	});

	test('reports a PTY exit only after the output it held when the process exited', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode' } as IProductService;
		const pty = new TestPty();
		const manager = disposables.add(new TestAgentHostTerminalManager(stateManager, logService, productService, configurationService, pty));
		const uri = 'agenthost-terminal://test/held-exit';

		const createTerminal = manager.createTerminal({
			channel: uri,
			claim: { kind: TerminalClaimKind.Client, clientId: 'test-client' },
			cwd: process.cwd(),
			cols: 80,
			rows: 24,
		}, { shell: '/bin/bash' });
		await pty.dataListenerRegistered.p;
		pty.fireData('prompt');
		await createTerminal;

		const dispatched: string[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(({ action }) => {
			if (action.type === ActionType.TerminalData) {
				dispatched.push(`data:${action.data}`);
			} else if (action.type === ActionType.TerminalExited) {
				dispatched.push('exited');
			}
		}));
		const hold = manager.holdOutput(uri);
		pty.fireData('last output');
		pty.fireExit(0);
		const whileHeld = [...dispatched];
		hold?.dispose();

		assert.deepStrictEqual({ whileHeld, dispatched }, { whileHeld: [], dispatched: ['data:last output', 'exited'] });
	});

	test('writes bracketed paste command input when enabled by the terminal', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode' } as IProductService;
		const pty = new TestPty();
		const manager = disposables.add(new TestAgentHostTerminalManager(stateManager, logService, productService, configurationService, pty));

		const createTerminal = manager.createTerminal({
			channel: 'agenthost-terminal://test/bracketed-paste',
			claim: { kind: TerminalClaimKind.Client, clientId: 'test-client' },
			cwd: process.cwd(),
			cols: 80,
			rows: 24,
		}, { shell: '/bin/bash' });

		await pty.dataListenerRegistered.p;
		pty.fireData('\x1b[?2004h');
		await createTerminal;

		await manager.sendText('agenthost-terminal://test/bracketed-paste', 'echo first\necho second', { shouldExecute: true, bracketedPasteMode: true });

		assert.deepStrictEqual(pty.writes, ['\x1b[200~echo first\recho second\x1b[201~\r']);
	});

	test('does not write bracketed paste command input when disabled by the terminal', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode' } as IProductService;
		const pty = new TestPty();
		const manager = disposables.add(new TestAgentHostTerminalManager(stateManager, logService, productService, configurationService, pty));

		const createTerminal = manager.createTerminal({
			channel: 'agenthost-terminal://test/bracketed-paste-disabled',
			claim: { kind: TerminalClaimKind.Client, clientId: 'test-client' },
			cwd: process.cwd(),
			cols: 80,
			rows: 24,
		}, { shell: '/bin/bash' });

		await pty.dataListenerRegistered.p;
		pty.fireData('prompt');
		await createTerminal;

		await manager.sendText('agenthost-terminal://test/bracketed-paste-disabled', 'echo first\necho second', { shouldExecute: true, bracketedPasteMode: true });

		assert.deepStrictEqual(pty.writes, ['echo first\recho second\r']);
	});

	test('sets VS Code terminal identity only when requested', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode', version: '1.2.3-test' } as IProductService;

		async function createTestTerminal(id: string, vscodeTerminalIdentity: boolean | undefined) {
			const pty = new TestPty();
			const manager = disposables.add(new TestAgentHostTerminalManager(stateManager, logService, productService, configurationService, pty));
			const createTerminal = manager.createTerminal({
				channel: `agenthost-terminal://test/${id}`,
				claim: { kind: TerminalClaimKind.Client, clientId: 'test-client' },
				cwd: process.cwd(),
			}, { shell: '/test/unsupported-shell', vscodeTerminalIdentity });
			await pty.dataListenerRegistered.p;
			pty.fireData('prompt');
			await createTerminal;
			const env = manager.spawnOptions?.env;
			return { name: env?.TERM_PROGRAM, version: env?.TERM_PROGRAM_VERSION };
		}

		const inherited = { name: process.env['TERM_PROGRAM'], version: process.env['TERM_PROGRAM_VERSION'] };
		assert.deepStrictEqual({
			requested: await createTestTerminal('vscode-identity', true),
			notRequested: await createTestTerminal('inherited-identity', undefined),
			parent: { name: process.env['TERM_PROGRAM'], version: process.env['TERM_PROGRAM_VERSION'] },
		}, {
			requested: { name: 'vscode', version: '1.2.3-test' },
			notRequested: inherited,
			parent: inherited,
		});
	});

	test('sets zsh agent fixups only for session zsh terminals', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode' } as IProductService;

		async function createTestTerminal(
			id: string,
			shell: string,
			claim: TerminalClaim,
			options?: { preventShellHistory?: boolean; nonInteractive?: boolean }
		): Promise<TestAgentHostTerminalManager> {
			const pty = new TestPty();
			const manager = disposables.add(new TestAgentHostTerminalManager(stateManager, logService, productService, configurationService, pty));
			const createTerminal = manager.createTerminal({
				channel: `agenthost-terminal://test/${id}`,
				claim,
				cwd: process.cwd(),
				cols: 80,
				rows: 24,
			}, { shell, ...options });
			await pty.dataListenerRegistered.p;
			pty.fireData('prompt');
			await createTerminal;
			return manager;
		}

		const zshSessionManager = await createTestTerminal('zsh-session-fixups', '/bin/zsh', {
			kind: TerminalClaimKind.Session,
			session: 'copilot:/session-1',
			chat: buildDefaultChatUri('copilot:/session-1'),
			turnId: 'turn-1',
			toolCallId: 'tool-1',
		}, { preventShellHistory: true });
		assert.strictEqual(zshSessionManager.spawnOptions?.env?.VSCODE_AGENT_ZSH_FIXUPS, '1');
		assert.strictEqual(zshSessionManager.spawnOptions?.env?.VSCODE_PREVENT_SHELL_HISTORY, '1');

		const zshClientManager = await createTestTerminal('zsh-client', '/bin/zsh', {
			kind: TerminalClaimKind.Client,
			clientId: 'test-client',
		});
		assert.strictEqual(zshClientManager.spawnOptions?.env?.VSCODE_AGENT_ZSH_FIXUPS, undefined);

		const bashSessionManager = await createTestTerminal('bash-session-history', '/bin/bash', {
			kind: TerminalClaimKind.Session,
			session: 'copilot:/session-1',
			chat: buildDefaultChatUri('copilot:/session-1'),
			turnId: 'turn-1',
			toolCallId: 'tool-2',
		}, { preventShellHistory: true, nonInteractive: true });
		assert.strictEqual(bashSessionManager.spawnOptions?.env?.VSCODE_AGENT_ZSH_FIXUPS, undefined);
		assert.strictEqual(bashSessionManager.spawnOptions?.env?.VSCODE_PREVENT_SHELL_HISTORY, '1');
	});

	test('writes headless DSR responses back to the PTY', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode' } as IProductService;
		const pty = new TestPty();
		const manager = disposables.add(new TestAgentHostTerminalManager(stateManager, logService, productService, configurationService, pty));

		const createTerminal = manager.createTerminal({
			channel: 'agenthost-terminal://test/dsr',
			claim: { kind: TerminalClaimKind.Client, clientId: 'test-client' },
			cwd: process.cwd(),
			cols: 80,
			rows: 24,
		}, { shell: '/bin/bash' });

		await pty.dataListenerRegistered.p;
		pty.fireData('abc\x1b[6n');
		await createTerminal;
		await waitForWrites(pty, 1);

		assert.deepStrictEqual(pty.writes, ['\x1b[1;4R']);
	});

	test('swallows OSC color queries while preserving headless CPR responses', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode' } as IProductService;
		const pty = new TestPty();
		const manager = disposables.add(new TestAgentHostTerminalManager(stateManager, logService, productService, configurationService, pty));
		const uri = 'agenthost-terminal://test/color-query';
		const clientData: string[] = [];

		const createTerminal = manager.createTerminal({
			channel: uri,
			claim: { kind: TerminalClaimKind.Client, clientId: 'test-client' },
			cwd: process.cwd(),
			cols: 80,
			rows: 24,
		}, { shell: '/bin/bash' });

		await pty.dataListenerRegistered.p;
		disposables.add(manager.onData(uri, data => clientData.push(data)));
		pty.fireData('before\x1b]10;?\x1b\\\x1b[6nmid\x1b]11;?\x07\x1b[6nafter');
		await createTerminal;
		await waitForWrites(pty, 2);

		assert.deepStrictEqual({
			clientData,
			ptyWrites: pty.writes,
		}, {
			clientData: ['beforemidafter'],
			ptyWrites: ['\x1b[1;7R', '\x1b[1;10R'],
		});
	});

	test('resolves alt-buffer promise from headless terminal data', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode' } as IProductService;
		const pty = new TestPty();
		const manager = disposables.add(new TestAgentHostTerminalManager(stateManager, logService, productService, configurationService, pty));
		const uri = 'agenthost-terminal://test/alt-buffer';

		const createTerminal = manager.createTerminal({
			channel: uri,
			claim: { kind: TerminalClaimKind.Client, clientId: 'test-client' },
			cwd: process.cwd(),
			cols: 80,
			rows: 24,
		}, { shell: '/bin/bash' });

		await pty.dataListenerRegistered.p;
		pty.fireData('prompt');
		await createTerminal;

		const altBufferStore = disposables.add(new DisposableStore());
		const altBufferPromise = manager.createAltBufferPromise(uri, altBufferStore);

		pty.fireData('\x1b[?1049h');

		await altBufferPromise;
	});

	test('disposed alt-buffer promise listener does not resolve', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode' } as IProductService;
		const pty = new TestPty();
		const manager = disposables.add(new TestAgentHostTerminalManager(stateManager, logService, productService, configurationService, pty));
		const uri = 'agenthost-terminal://test/alt-buffer-disposed';

		const createTerminal = manager.createTerminal({
			channel: uri,
			claim: { kind: TerminalClaimKind.Client, clientId: 'test-client' },
			cwd: process.cwd(),
			cols: 80,
			rows: 24,
		}, { shell: '/bin/bash' });

		await pty.dataListenerRegistered.p;
		pty.fireData('prompt');
		await createTerminal;

		const altBufferStore = new DisposableStore();
		const altBufferPromise = manager.createAltBufferPromise(uri, altBufferStore);
		let didEnterAltBuffer = false;
		void altBufferPromise.then(() => didEnterAltBuffer = true);
		altBufferStore.dispose();
		pty.fireData('\x1b[?1049h');
		await timeout(10);

		assert.strictEqual(didEnterAltBuffer, false);
	});

	test('client-suppressed terminal queries are stripped from client-facing data', () => {
		function filter(data: string): string {
			return removeTerminalQueriesSuppressedFromClient(data, { pendingData: '' });
		}

		assert.strictEqual(filter('before \x1b[6n after'), 'before  after');
		assert.strictEqual(filter('before \x1b[?6n after'), 'before  after');
		assert.strictEqual(filter('before \x1b]10;?\x1b\\ after'), 'before  after');
		assert.strictEqual(filter('before \x1b]10;?\x07 after'), 'before  after');
		assert.strictEqual(filter('before \x1b]11;?\x1b\\ after'), 'before  after');
		assert.strictEqual(filter('before \x1b]11;?\x07 after'), 'before  after');
		assert.strictEqual(filter('\x1b[5n\x1b[c\x1b[0c\x1b[>c\x1b[>0c'), '\x1b[5n\x1b[c\x1b[0c\x1b[>c\x1b[>0c');
		assert.strictEqual(filter('\x1b]10;#ffffff\x1b\\\x1b]11;rgb:0000/0000/0000\x07'), '\x1b]10;#ffffff\x1b\\\x1b]11;rgb:0000/0000/0000\x07');
		assert.strictEqual(filter('\x1b]10;?;#ffffff\x1b\\\x1b]12;?\x1b\\\x1b]4;0;?\x1b\\'), '\x1b]10;?;#ffffff\x1b\\\x1b]12;?\x1b\\\x1b]4;0;?\x1b\\');
		assert.strictEqual(filter('normal output\r\n'), 'normal output\r\n');
	});

	test('client-suppressed terminal queries are stripped across data chunks', () => {
		let state: ITerminalQueryFilterState = { pendingData: '' };
		assert.strictEqual(removeTerminalQueriesSuppressedFromClient('before \x1b[', state), 'before ');
		assert.strictEqual(removeTerminalQueriesSuppressedFromClient('6n after', state), ' after');

		state = { pendingData: '' };
		assert.strictEqual(removeTerminalQueriesSuppressedFromClient('before \x1b[?', state), 'before ');
		assert.strictEqual(removeTerminalQueriesSuppressedFromClient('6n after', state), ' after');

		state = { pendingData: '' };
		assert.strictEqual(removeTerminalQueriesSuppressedFromClient('before \x1b[', state), 'before ');
		assert.strictEqual(removeTerminalQueriesSuppressedFromClient('K after', state), '\x1b[K after');

		state = { pendingData: '' };
		assert.strictEqual(removeTerminalQueriesSuppressedFromClient('before \x1b]10;', state), 'before ');
		assert.strictEqual(removeTerminalQueriesSuppressedFromClient('?\x1b', state), '');
		assert.strictEqual(removeTerminalQueriesSuppressedFromClient('\\ after', state), ' after');

		state = { pendingData: '' };
		assert.strictEqual(removeTerminalQueriesSuppressedFromClient('before \x1b]11;', state), 'before ');
		assert.strictEqual(removeTerminalQueriesSuppressedFromClient('?\x07 after', state), ' after');
	});

	test('manager data path strips CPR queries while preserving surrounding output', () => {
		const handler = createHandler();

		const cleaned = handler.handlePtyData(`before${osc633('A')}\x1b[6nmid\x1b[?6nafter`);

		assert.strictEqual(cleaned, 'beforemidafter');
		assert.deepStrictEqual(handler.content, [{ type: 'unclassified', value: 'beforemidafter' }]);
		assert.deepStrictEqual(handler.dispatched, [
			{ type: ActionType.TerminalData, data: 'before' },
			{ type: ActionType.TerminalCommandDetectionAvailable },
			{ type: ActionType.TerminalData, data: 'midafter' },
		]);
	});

	test('TerminalCommandDetectionAvailable is dispatched on first OSC 633', () => {
		const handler = createHandler();

		handler.handlePtyData(osc633('A'));

		assert.strictEqual(handler.dispatched.length, 1);
		assert.strictEqual(handler.dispatched[0].type, ActionType.TerminalCommandDetectionAvailable);
	});

	test('TerminalCommandDetectionAvailable is dispatched only once', () => {
		const handler = createHandler();

		handler.handlePtyData(osc633('A'));
		handler.handlePtyData(osc633('B'));
		handler.handlePtyData(osc633('A'));

		const detectionActions = handler.dispatched.filter(
			a => a.type === ActionType.TerminalCommandDetectionAvailable
		);
		assert.strictEqual(detectionActions.length, 1);
	});

	test('full command lifecycle dispatches correct actions', () => {
		const handler = createHandler();

		// Shell prompt
		handler.handlePtyData(`${osc633('A')}$ ${osc633('B')}`);
		// Command entered, shell reports command line and executes
		handler.handlePtyData(`${osc633('E;echo\\x20hello;test-nonce')}${osc633('C')}`);
		// Command output
		handler.handlePtyData('hello\r\n');
		// Command finishes
		handler.handlePtyData(osc633('D;0'));

		const actions = handler.dispatched;
		// Expect: DetectionAvailable, CommandExecuted, CommandFinished
		assert.strictEqual(actions[0].type, ActionType.TerminalCommandDetectionAvailable);

		const executed = actions.find(a => a.type === ActionType.TerminalCommandExecuted);
		assert.ok(executed);
		assert.strictEqual(executed.commandId, 'cmd-1');
		assert.strictEqual(executed.commandLine, 'echo hello');

		const finished = actions.find(a => a.type === ActionType.TerminalCommandFinished);
		assert.ok(finished);
		assert.strictEqual(finished.commandId, 'cmd-1');
		assert.strictEqual(finished.exitCode, 0);
	});

	test('content parts are structured correctly after command lifecycle', () => {
		const handler = createHandler();

		// Prompt output (before command)
		handler.handlePtyData(`${osc633('A')}user@host:~ $ ${osc633('B')}`);
		// Command line + execute
		handler.handlePtyData(`${osc633('E;ls;test-nonce')}${osc633('C')}`);
		// Command output
		handler.handlePtyData('file1\nfile2\n');
		// Command finishes
		handler.handlePtyData(osc633('D;0'));
		// New prompt
		handler.handlePtyData(`${osc633('A')}user@host:~ $ `);

		assert.deepStrictEqual(handler.content.map(p => ({
			type: p.type,
			...(p.type === 'unclassified' ? { value: p.value } : {
				commandId: p.commandId,
				commandLine: p.commandLine,
				output: p.output,
				isComplete: p.isComplete,
				exitCode: p.exitCode,
			}),
		})), [
			{ type: 'unclassified', value: 'user@host:~ $ ' },
			{
				type: 'command',
				commandId: 'cmd-1',
				commandLine: 'ls',
				output: 'file1\nfile2\n',
				isComplete: true,
				exitCode: 0,
			},
			{ type: 'unclassified', value: 'user@host:~ $ ' },
		]);
	});

	test('nonce validation rejects untrusted command lines', () => {
		const handler = createHandler('my-secret-nonce');

		// Malicious output containing a fake command line with wrong nonce
		handler.handlePtyData(osc633('E;rm\\x20-rf\\x20/;wrong-nonce'));
		handler.handlePtyData(osc633('C'));

		const executed = handler.dispatched.find(a => a.type === ActionType.TerminalCommandExecuted);
		assert.ok(executed);
		// Command line should be empty because the nonce didn't match
		assert.strictEqual(executed.commandLine, '');
	});

	test('nonce validation accepts trusted command lines', () => {
		const handler = createHandler('my-secret-nonce');

		handler.handlePtyData(osc633('E;echo\\x20safe;my-secret-nonce'));
		handler.handlePtyData(osc633('C'));

		const executed = handler.dispatched.find(a => a.type === ActionType.TerminalCommandExecuted);
		assert.ok(executed);
		assert.strictEqual(executed.commandLine, 'echo safe');
	});

	test('multiple sequential commands get sequential IDs', () => {
		const handler = createHandler();

		// First command
		handler.handlePtyData(`${osc633('E;cmd1;test-nonce')}${osc633('C')}`);
		handler.handlePtyData(osc633('D;0'));

		// Second command
		handler.handlePtyData(`${osc633('E;cmd2;test-nonce')}${osc633('C')}`);
		handler.handlePtyData(osc633('D;1'));

		const executed = handler.dispatched.filter(a => a.type === ActionType.TerminalCommandExecuted);
		assert.strictEqual(executed.length, 2);
		assert.strictEqual(executed[0].commandId, 'cmd-1');
		assert.strictEqual(executed[0].commandLine, 'cmd1');
		assert.strictEqual(executed[1].commandId, 'cmd-2');
		assert.strictEqual(executed[1].commandLine, 'cmd2');

		const finished = handler.dispatched.filter(a => a.type === ActionType.TerminalCommandFinished);
		assert.strictEqual(finished.length, 2);
		assert.strictEqual(finished[0].commandId, 'cmd-1');
		assert.strictEqual(finished[0].exitCode, 0);
		assert.strictEqual(finished[1].commandId, 'cmd-2');
		assert.strictEqual(finished[1].exitCode, 1);
	});

	test('CWD property dispatches TerminalCwdChanged', () => {
		const handler = createHandler();

		handler.handlePtyData(osc633('P;Cwd=/new/working/dir'));

		const cwdAction = handler.dispatched.find(a => a.type === ActionType.TerminalCwdChanged);
		assert.ok(cwdAction);
		assert.strictEqual(cwdAction.cwd, '/new/working/dir');
		assert.strictEqual(handler.cwd, '/new/working/dir');
	});

	test('OSC 633 sequences are stripped from cleaned output', () => {
		const handler = createHandler();

		const cleaned = handler.handlePtyData(
			`before${osc633('A')}prompt${osc633('B')}${osc633('E;ls;test-nonce')}${osc633('C')}output${osc633('D;0')}after`
		);

		assert.strictEqual(cleaned, 'beforepromptoutputafter');
	});

	test('data without shell integration passes through unmodified', () => {
		const handler = new TestTerminalDataHandler('terminal://test', {
			parser: new Osc633Parser(),
			nonce: 'nonce',
			commandCounter: 0,
			detectionAvailableEmitted: false,
		});

		const data = 'regular terminal output with \x1b[31mcolors\x1b[0m';
		const cleaned = handler.handlePtyData(data);

		assert.strictEqual(cleaned, data);
		assert.deepStrictEqual(handler.content, [
			{ type: 'unclassified', value: data },
		]);
		assert.deepStrictEqual(handler.dispatched, [
			{ type: ActionType.TerminalData, data },
		]);
	});

	test('CommandFinished without active command is ignored', () => {
		const handler = createHandler();

		// Emit a PromptStart to trigger detection available, then finish without execute
		handler.handlePtyData(osc633('A'));
		handler.handlePtyData(osc633('D;0'));

		const finished = handler.dispatched.filter(a => a.type === ActionType.TerminalCommandFinished);
		assert.strictEqual(finished.length, 0);
	});

	test('command output is accumulated in the command content part', () => {
		const handler = createHandler();

		handler.handlePtyData(`${osc633('E;test;test-nonce')}${osc633('C')}`);
		handler.handlePtyData('line1\r\n');
		handler.handlePtyData('line2\r\n');
		handler.handlePtyData('line3\r\n');
		handler.handlePtyData(osc633('D;0'));

		const cmdParts = handler.content.filter(p => p.type === 'command');
		assert.strictEqual(cmdParts.length, 1);
		assert.strictEqual(cmdParts[0].type === 'command' && cmdParts[0].output, 'line1\r\nline2\r\nline3\r\n');
	});

	test('output and CommandFinished arriving in one PTY read are attributed to the command', async () => {
		// A fast command (e.g. `echo`) frequently emits its output and the
		// CommandExecuted/CommandFinished markers in a single PTY read. The
		// output that precedes the CommandFinished marker must be attributed to
		// the command before the finished event snapshots it, otherwise it is
		// lost from the command result (regression for the flaky agent-host
		// sandbox smoke test, where the shell tool returned an empty output).
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode' } as IProductService;
		const pty = new TestPty();
		const manager = disposables.add(new TestAgentHostTerminalManager(stateManager, logService, productService, configurationService, pty));
		const uri = 'agenthost-terminal://test/coalesced-command-finished';

		const createTerminal = manager.createTerminal({
			channel: uri,
			claim: { kind: TerminalClaimKind.Client, clientId: 'test-client' },
			cwd: process.cwd(),
			cols: 80,
			rows: 24,
		}, { shell: process.platform === 'win32' ? 'pwsh.exe' : '/bin/bash' });

		await pty.dataListenerRegistered.p;
		pty.fireData(osc633('A'));
		await createTerminal;

		const completions: { readonly exitCode: number | undefined; readonly output: string }[] = [];
		disposables.add(manager.onCommandFinished(uri, event => completions.push({
			exitCode: event.exitCode,
			output: event.output,
		})));

		// Clients rebuild per-command output from the action stream, so the
		// data must also be DISPATCHED between the executed and finished
		// actions, not after the whole chunk.
		const dispatched: { type: string; data?: string }[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			const action = envelope.action;
			if (action.type === ActionType.TerminalCommandExecuted || action.type === ActionType.TerminalCommandFinished) {
				dispatched.push({ type: action.type });
			} else if (action.type === ActionType.TerminalData) {
				dispatched.push({ type: action.type, data: action.data });
			}
		}));

		pty.fireData(`${osc633('C')}hi\r\n${osc633('D;0')}`);

		assert.deepStrictEqual(completions, [{ exitCode: 0, output: 'hi\r\n' }]);
		assert.deepStrictEqual(dispatched, [
			{ type: ActionType.TerminalCommandExecuted },
			{ type: ActionType.TerminalData, data: 'hi\r\n' },
			{ type: ActionType.TerminalCommandFinished },
		]);
	});
});

suite('AgentHostTerminalManager – output-only terminals', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createManager() {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const productService = { _serviceBrand: undefined, applicationName: 'vscode' } as IProductService;
		const manager = disposables.add(new AgentHostTerminalManager(stateManager, logService, productService, configurationService));
		return { manager, stateManager };
	}

	test('streams appended data, snapshots state with isPty false, and records the exit', () => {
		const { manager, stateManager } = createManager();
		const uri = 'agenthost-terminal://shell/copilotNonPtyShells/tc-1';
		const claim: TerminalClaim = {
			kind: TerminalClaimKind.Session,
			session: 'agent-session://copilot/s1',
			chat: buildDefaultChatUri('agent-session://copilot/s1'),
			toolCallId: 'tc-1',
		};
		const dispatched: StateAction[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === uri) {
				dispatched.push(envelope.action);
			}
		}));

		manager.createOutputTerminal(uri, { title: 'Run Shell Command', claim });
		manager.appendOutputTerminalData(uri, 'tick 1\n');
		manager.appendOutputTerminalData(uri, 'tick 2\n');
		manager.finalizeOutputTerminal(uri, 0);
		manager.finalizeOutputTerminal(uri, 1); // recorded exit is immutable

		assert.deepStrictEqual(manager.getTerminalState(uri), {
			title: 'Run Shell Command',
			content: [{ type: 'unclassified', value: 'tick 1\ntick 2\n' }],
			lifecycle: { status: TerminalLifecycleStatus.Exited, exitCode: 0 },
			claim,
			isPty: false,
		});
		assert.deepStrictEqual(dispatched, [
			{ type: ActionType.TerminalData, data: 'tick 1\n' },
			{ type: ActionType.TerminalData, data: 'tick 2\n' },
			{ type: ActionType.TerminalExited, exitCode: 0 },
		]);
		// Output channels are discovered through tool result content, not generic PTY terminal APIs.
		assert.strictEqual(manager.hasTerminal(uri), false);
		assert.deepStrictEqual(manager.getTerminalInfos(), []);
	});

	test('reset clears content and dispose removes the channel', () => {
		const { manager, stateManager } = createManager();
		const uri = 'agenthost-terminal://shell/copilotNonPtyShells/tc-2';
		const dispatched: StateAction[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === uri) {
				dispatched.push(envelope.action);
			}
		}));

		manager.createOutputTerminal(uri, {
			title: 'Bash',
			claim: {
				kind: TerminalClaimKind.Session,
				session: 'agent-session://copilot/s1',
				chat: buildDefaultChatUri('agent-session://copilot/s1'),
			},
		});
		manager.appendOutputTerminalData(uri, 'old output');
		manager.resetOutputTerminal(uri);
		manager.appendOutputTerminalData(uri, 'fresh output');

		assert.deepStrictEqual(manager.getTerminalState(uri)?.content, [{ type: 'unclassified', value: 'fresh output' }]);
		assert.deepStrictEqual(dispatched.map(action => action.type), [ActionType.TerminalData, ActionType.TerminalCleared, ActionType.TerminalData]);

		manager.disposeTerminal(uri);
		assert.strictEqual(manager.hasTerminal(uri), false);
		assert.strictEqual(manager.getTerminalState(uri), undefined);
	});

	test('replaces streamed content with authoritative completed output', () => {
		const { manager, stateManager } = createManager();
		const uri = 'agenthost-terminal://shell/copilotNonPtyShells/tc-authoritative';
		const dispatched: StateAction[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === uri) {
				dispatched.push(envelope.action);
			}
		}));
		manager.createOutputTerminal(uri, {
			title: 'Bash',
			claim: {
				kind: TerminalClaimKind.Session,
				session: 'agent-session://copilot/s1',
				chat: buildDefaultChatUri('agent-session://copilot/s1'),
			},
		});
		manager.appendOutputTerminalData(uri, 'partial output');
		manager.replaceOutputTerminalData(uri, 'authoritative output');

		assert.deepStrictEqual({
			content: manager.getTerminalState(uri)?.content,
			dispatched,
		}, {
			content: [{ type: 'unclassified', value: 'authoritative output' }],
			dispatched: [
				{ type: ActionType.TerminalData, data: 'partial output' },
				{ type: ActionType.TerminalCleared },
				{ type: ActionType.TerminalData, data: 'authoritative output' },
			],
		});
	});

	test('records an output-only terminal exit without an exit code', () => {
		const { manager, stateManager } = createManager();
		const uri = 'agenthost-terminal://shell/copilotNonPtyShells/tc-3';
		const dispatched: StateAction[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === uri) {
				dispatched.push(envelope.action);
			}
		}));

		manager.createOutputTerminal(uri, {
			title: 'Bash',
			claim: { kind: TerminalClaimKind.Client, clientId: 'test-client' },
		});
		manager.finalizeOutputTerminal(uri, undefined);

		assert.deepStrictEqual({
			lifecycle: manager.getTerminalState(uri)?.lifecycle,
			dispatched,
		}, {
			lifecycle: { status: TerminalLifecycleStatus.Exited },
			dispatched: [{ type: ActionType.TerminalExited }],
		});
	});

});
