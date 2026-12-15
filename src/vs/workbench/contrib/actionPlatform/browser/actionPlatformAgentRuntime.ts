/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, disposableTimeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { AgentCliId, AgentProcessEvent } from '../../../../platform/actionPlatformRequest/common/actionPlatformAgentProcess.js';
import { cliFeaturesEnabled } from '../../../../platform/actionPlatformRequest/common/actionPlatformCliVersion.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import {
	aggregateUsage,
	AgentEvent,
	commandOf,
	DEFAULT_MCP_SERVER,
	evaluatePolicy,
	IAgentLaunchOptions,
	IAgentOutputParser,
	IAgentProvider,
	IAgentUsage,
	IToolCall,
} from '../common/actionPlatformAgents.js';
import { agentProvider } from '../common/agents/agentProviders.js';
import { guardEvent, IGuardStep } from '../common/contextEngine/executionGuard.js';
import { IActionPlatformService } from './actionPlatformService.js';

export const IActionPlatformAgentRuntime = createDecorator<IActionPlatformAgentRuntime>('actionPlatformAgentRuntime');

export interface IAgentRunRequest {
	readonly provider: AgentCliId;
	readonly options: IAgentLaunchOptions;
	readonly excludeFile?: URI;
	readonly timeoutMinutes: number;
	readonly outputMaxLines: number;
	readonly executionGuard?: boolean;
}

export interface IAgentRunResult {
	readonly exitCode: number | null;
	readonly timedOut: boolean;
	readonly stopped: boolean;
	readonly isError: boolean;
	readonly resultText: string;
	readonly sessionId?: string;
	readonly usage: IAgentUsage;
	readonly lastLines: readonly string[];
	readonly denied?: IToolCall;
	readonly allowed?: IToolCall;
	readonly guardStopped?: string;
}

export interface IAgentRunEvent {
	readonly runId: string;
	readonly event: AgentEvent;
}

export interface IAgentPermissionRequest {
	readonly runId: string;
	readonly call: IToolCall;
	readonly reason: string;
}

/**
 * Launches agent CLIs in task worktrees through the main process and normalizes their output.
 */
export interface IActionPlatformAgentRuntime {
	readonly _serviceBrand: undefined;
	readonly onDidEvent: Event<IAgentRunEvent>;
	readonly onDidRequestPermission: Event<IAgentPermissionRequest>;
	provider(id: AgentCliId): IAgentProvider;
	start(request: IAgentRunRequest): { readonly runId: string; readonly result: Promise<IAgentRunResult> };
	send(runId: string, text: string): Promise<boolean>;
	pause(runId: string): Promise<boolean>;
	resume(runId: string): Promise<boolean>;
	stop(runId: string): Promise<void>;
	resolvePermission(runId: string, allow: boolean): Promise<void>;
	isRunning(runId: string): boolean;
}

interface IRun {
	readonly request: IAgentRunRequest;
	readonly provider: IAgentProvider;
	readonly parser: IAgentOutputParser;
	readonly deferred: DeferredPromise<IAgentRunResult>;
	readonly events: AgentEvent[];
	readonly lines: string[];
	sessionId?: string;
	resultText: string;
	isError: boolean;
	stopped: boolean;
	pending?: { call: IToolCall; reason: string };
	denied?: IToolCall;
	allowed?: IToolCall;
	finishedTurn: boolean;
	grace?: IDisposable;
	guardSteps: readonly IGuardStep[];
	guardWarning?: string;
	guardStopped?: string;
}

const EXIT_GRACE_MS = 20000;

export function allowOncePattern(call: IToolCall): string {
	if (call.name === 'Bash') {
		return `Bash(${commandOf(call.input)})`;
	}

	return call.name;
}

export class ActionPlatformAgentRuntime extends Disposable implements IActionPlatformAgentRuntime {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidEvent = this._register(new Emitter<IAgentRunEvent>());
	readonly onDidEvent = this._onDidEvent.event;

	private readonly _onDidRequestPermission = this._register(new Emitter<IAgentPermissionRequest>());
	readonly onDidRequestPermission = this._onDidRequestPermission.event;

	private readonly runs = new Map<string, IRun>();

	constructor(
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IFileService private readonly fileService: IFileService,
	) {
		super();
		this._register(platform.onAgentProcessEvent(event => this.onProcessEvent(event)));
	}

	provider(id: AgentCliId): IAgentProvider {
		return agentProvider(id);
	}

	isRunning(runId: string): boolean {
		return this.runs.has(runId);
	}

	start(request: IAgentRunRequest): { readonly runId: string; readonly result: Promise<IAgentRunResult> } {
		const runId = generateUuid();
		const provider = agentProvider(request.provider);
		const run: IRun = { request, provider, parser: provider.createParser(), deferred: new DeferredPromise(), events: [], lines: [], resultText: '', isError: false, stopped: false, finishedTurn: false, guardSteps: [] };

		this.runs.set(runId, run);
		this.launch(runId, run, request.options).catch(err => this.finish(runId, null, false, String(err?.message ?? err)));

		return { runId, result: run.deferred.p };
	}

	private async launch(runId: string, run: IRun, options: IAgentLaunchOptions): Promise<void> {
		const worktree = URI.file(options.worktree);
		const cli = await this.platform.cliResolution().catch(() => undefined);
		const files = cli && cliFeaturesEnabled(cli) && cli.path ? run.provider.configureMcp({ ...DEFAULT_MCP_SERVER, command: cli.path }) : [];

		for (const file of files) {
			await this.fileService.writeFile(joinPath(worktree, file.relativePath), VSBuffer.fromString(file.content));
		}

		if (run.request.excludeFile && files.length) {
			await this.addExcludes(run.request.excludeFile, files.map(file => `/${file.relativePath.split('/')[0]}`));
		}

		const launch = run.provider.buildLaunch(options);

		await this.platform.agentSpawn({
			id: runId,
			command: launch.command,
			args: launch.args,
			cwd: launch.cwd,
			env: launch.env,
			stdin: launch.stdin,
			keepStdinOpen: launch.keepStdinOpen,
			timeoutMs: run.request.timeoutMinutes * 60_000
		});
	}

	private async addExcludes(file: URI, entries: readonly string[]): Promise<void> {
		let content = '';

		try {
			content = (await this.fileService.readFile(file)).value.toString();
		} catch {
			content = '';
		}

		const lines = content.split('\n');
		const missing = entries.filter(entry => !lines.includes(entry));

		if (missing.length) {
			await this.fileService.writeFile(file, VSBuffer.fromString(`${content}${content && !content.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`));
		}
	}

	private onProcessEvent(event: AgentProcessEvent): void {
		const run = this.runs.get(event.id);

		if (!run) {
			return;
		}

		switch (event.kind) {
			case 'stdout':
				this.collect(event.id, run, run.parser.push(event.data), event.data);
				break;
			case 'stderr':
				this.remember(run, event.data);
				break;
			case 'error':
				this.emit(event.id, run, { kind: 'error', message: event.message });
				break;
			case 'exit':
				this.collect(event.id, run, run.parser.flush(), '');
				this.finish(event.id, event.code, event.timedOut);
				break;
		}
	}

	private remember(run: IRun, data: string): void {
		for (const line of data.split('\n').filter(Boolean)) {
			run.lines.push(line);
		}

		if (run.lines.length > run.request.outputMaxLines) {
			run.lines.splice(0, run.lines.length - run.request.outputMaxLines);
		}
	}

	private collect(runId: string, run: IRun, events: AgentEvent[], raw: string): void {
		this.remember(run, raw);

		for (const event of events) {
			this.emit(runId, run, event);
		}
	}

	private emit(runId: string, run: IRun, event: AgentEvent): void {
		run.events.push(event);

		if (run.events.length > run.request.outputMaxLines) {
			run.events.splice(0, run.events.length - run.request.outputMaxLines);
		}

		this._onDidEvent.fire({ runId, event });

		switch (event.kind) {
			case 'session':
				run.sessionId = event.sessionId;
				break;
			case 'toolCall':
				this.check(runId, run, event.call);
				break;
			case 'permission':
				run.denied = event.call;
				break;
			case 'result':
				run.resultText = event.text;
				run.isError = event.isError;
				run.finishedTurn = true;

				if (run.provider.supportsStreamingInput && !run.pending) {
					this.platform.agentWrite({ id: runId, text: '', end: true });
				}

				run.grace?.dispose();
				run.grace = disposableTimeout(() => {
					if (this.runs.has(runId)) {
						this.platform.agentSignal({ id: runId, signal: 'interrupt' });
					}
				}, EXIT_GRACE_MS);

				break;
		}

		this.guard(runId, run, event);
	}

	private guard(runId: string, run: IRun, event: AgentEvent): void {
		if (!run.request.executionGuard || run.guardStopped) {
			return;
		}

		const { steps, decision } = guardEvent(run.guardSteps, event);

		run.guardSteps = steps;

		if (decision.action === 'stop') {
			run.guardStopped = decision.reason;
			this.emit(runId, run, { kind: 'error', message: `Execution guard stopped the run: ${decision.reason}` });
			this.platform.agentSignal({ id: runId, signal: 'interrupt' });

			return;
		}

		if (decision.action === 'warn' && decision.reason !== run.guardWarning) {
			run.guardWarning = decision.reason;
			this.emit(runId, run, { kind: 'raw', text: `Execution guard warning: ${decision.reason}` });
		}
	}

	private check(runId: string, run: IRun, call: IToolCall): void {
		const decision = evaluatePolicy(call, run.request.options.worktree, run.request.options.policy, run.request.options.testCommand);

		if (decision.allowed || run.request.options.allowOnce?.includes(allowOncePattern(call))) {
			return;
		}

		run.pending = { call, reason: decision.reason ?? call.name };

		if (run.provider.supportsPause) {
			this.platform.agentSignal({ id: runId, signal: 'pause' });
		}

		this._onDidRequestPermission.fire({ runId, call, reason: run.pending.reason });
	}

	private finish(runId: string, exitCode: number | null, timedOut: boolean, error?: string): void {
		const run = this.runs.get(runId);

		if (!run) {
			return;
		}

		this.runs.delete(runId);
		run.grace?.dispose();

		if (error) {
			run.lines.push(error);
		}

		run.deferred.complete({
			exitCode,
			timedOut,
			stopped: run.stopped,
			isError: run.isError || !!error || (exitCode !== 0 && !run.finishedTurn),
			resultText: run.resultText || error || '',
			sessionId: run.sessionId,
			usage: aggregateUsage(run.events),
			lastLines: run.lines.slice(-50),
			denied: run.pending?.call ?? run.denied,
			allowed: run.allowed,
			guardStopped: run.guardStopped,
		});
	}

	async send(runId: string, text: string): Promise<boolean> {
		const run = this.runs.get(runId);
		const input = run?.provider.formatInput(text);

		if (!run || input === undefined || run.finishedTurn) {
			return false;
		}

		this.emit(runId, run, { kind: 'input', text });

		return this.platform.agentWrite({ id: runId, text: input });
	}

	pause(runId: string): Promise<boolean> {
		return this.platform.agentSignal({ id: runId, signal: 'pause' });
	}

	resume(runId: string): Promise<boolean> {
		return this.platform.agentSignal({ id: runId, signal: 'resume' });
	}

	async stop(runId: string): Promise<void> {
		const run = this.runs.get(runId);

		if (!run) {
			return;
		}

		run.stopped = true;
		await this.platform.agentSignal({ id: runId, signal: 'interrupt' });
	}

	async resolvePermission(runId: string, allow: boolean): Promise<void> {
		const run = this.runs.get(runId);

		if (!run?.pending) {
			return;
		}

		const pending = run.pending;

		run.pending = undefined;
		this.emit(runId, run, { kind: 'input', text: allow ? `Allowed once: ${pending.call.name}` : `Denied: ${pending.call.name}` });

		if (allow) {
			run.allowed = pending.call;
			await this.platform.agentSignal({ id: runId, signal: 'interrupt' });

			return;
		}

		await this.platform.agentSignal({ id: runId, signal: 'resume' });

		if (run.provider.supportsStreamingInput && !run.finishedTurn) {
			await this.platform.agentWrite({ id: runId, text: run.provider.formatInput(`Do not run ${pending.call.name}: ${pending.reason} is outside the autopilot policy. Continue without it.`) ?? '' });
		}
	}
}

registerSingleton(IActionPlatformAgentRuntime, ActionPlatformAgentRuntime, InstantiationType.Delayed);
