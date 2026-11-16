/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { monitorEventLoopDelay } from 'perf_hooks';
import { IntervalTimer } from '../../../../../base/common/async.js';
import { Disposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { ILogService } from '../../../../log/common/log.js';
import type { IAgentHostChatContribution, IAgentHostChatContributionContext, IOutgoingTurn, ITurnEnd } from '../../../common/agentHostChatContributionsService.js';

const SAMPLE_INTERVAL_MS = 1000;
const LOOP_RESOLUTION_MS = 10;

export interface IAgentHostProcessPerformanceRuntime {
	now(): number;
	cpuUsage(): NodeJS.CpuUsage;
	rss(): number;
	heapUsed(): number;
	createLoopMonitor(): IDisposable & {
		read(): { sampleCount: number; p95Ms: number | null; maxMs: number | null };
		reset(): void;
	};
	schedule(callback: () => void): IDisposable;
}

const defaultRuntime: IAgentHostProcessPerformanceRuntime = {
	now: () => performance.now(),
	cpuUsage: () => process.cpuUsage(),
	rss: () => process.memoryUsage.rss(),
	heapUsed: () => process.getBuiltinModule('v8').getHeapStatistics().used_heap_size,
	createLoopMonitor: () => {
		const histogram = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
		histogram.enable();
		return {
			read: () => ({
				sampleCount: histogram.count,
				p95Ms: histogram.count > 0 ? histogram.percentile(95) / 1e6 : null,
				maxMs: histogram.count > 0 ? histogram.max / 1e6 : null,
			}),
			reset: () => histogram.reset(),
			dispose: () => histogram.disable(),
		};
	},
	schedule: callback => {
		const timer = new IntervalTimer();
		timer.cancelAndSet(callback, SAMPLE_INTERVAL_MS);
		return timer;
	},
};

/** Samples process CPU/RSS and the host isolate's heap/event loop without depending on survival work. */
export class AgentHostProcessPerformance extends Disposable {
	static readonly logPrefix = '[AgentHostProcessPerformance] ';

	private readonly _runId = generateUuid();
	private readonly _startedAt: number;
	private _lastSampleAt: number;
	private _previousCpu: NodeJS.CpuUsage | undefined;
	private _sequence = 0;
	private readonly _monitor;
	private readonly _timer;

	constructor(
		private readonly _logService: ILogService,
		private readonly _runtime: IAgentHostProcessPerformanceRuntime = defaultRuntime,
	) {
		super();
		this._startedAt = this._lastSampleAt = this._runtime.now();
		this._monitor = this._register(this._runtime.createLoopMonitor());
		this._write({ phase: 'lifecycle', status: 'started', sampleIntervalMs: SAMPLE_INTERVAL_MS, loopResolutionMs: LOOP_RESOLUTION_MS });
		this._sample('initial');
		this._timer = this._register(this._runtime.schedule(() => this._sample('interval')));
	}

	markRequest(phase: 'requestStart' | 'requestEnd', sessionId: string, chatId: string, requestId: string | undefined, outcome?: ITurnEnd['reason']['kind']): void {
		if (!this._store.isDisposed) {
			this._write({ phase, sessionId, chatId, requestId: requestId ?? null, ...(outcome === undefined ? {} : { outcome }) });
		}
	}

	override dispose(): void {
		if (this._store.isDisposed) {
			return;
		}
		this._timer.dispose();
		this._sample('dispose');
		this._write({ phase: 'lifecycle', status: 'stopped' });
		super.dispose();
	}

	private _sample(reason: 'initial' | 'interval' | 'dispose'): void {
		const now = this._runtime.now();
		const intervalMs = now - this._lastSampleAt;
		try {
			const cpu = this._runtime.cpuUsage();
			const rssBytes = this._runtime.rss();
			const heapUsedBytes = this._runtime.heapUsed();
			const eventLoop = this._monitor.read();
			const cpuUserMs = this._previousCpu && intervalMs > 0 ? (cpu.user - this._previousCpu.user) / 1000 : null;
			const cpuSystemMs = this._previousCpu && intervalMs > 0 ? (cpu.system - this._previousCpu.system) / 1000 : null;
			this._previousCpu = cpu;
			this._write({
				phase: 'sample', status: 'measured', reason, intervalMs,
				cpu: {
					scope: 'processIncludingWorkersExcludingChildren',
					status: cpuUserMs === null ? 'noBaseline' : 'available',
					userMs: cpuUserMs, systemMs: cpuSystemMs,
					utilizationPercent: cpuUserMs === null || cpuSystemMs === null ? null : (cpuUserMs + cpuSystemMs) / intervalMs * 100,
				},
				memory: { rssBytes, hostHeapUsedBytes: heapUsedBytes },
				eventLoop: { ...eventLoop, status: eventLoop.sampleCount > 0 ? 'available' : 'noSamples', resolutionMs: LOOP_RESOLUTION_MS },
			}, now);
		} catch (error) {
			this._previousCpu = undefined;
			this._logService.warn('[AgentHostProcessPerformance] Sample failed', error);
			this._write({ phase: 'sample', status: 'failed', reason, intervalMs }, now);
		} finally {
			this._lastSampleAt = now;
			this._monitor.reset();
		}
	}

	private _write(details: object, now = this._runtime.now()): void {
		this._logService.info(`${AgentHostProcessPerformance.logPrefix}${JSON.stringify({
			recordKind: 'agentHostProcessPerformance', schemaVersion: 1,
			runId: this._runId, pid: process.pid, sequence: ++this._sequence,
			timestamp: new Date().toISOString(), elapsedMs: now - this._startedAt,
			...details,
		})}`);
	}
}

export class ProcessPerformanceContribution extends Disposable implements IAgentHostChatContribution {
	static readonly id = 'processPerformance';
	readonly order = 75;
	private readonly _sampler: AgentHostProcessPerformance | undefined;

	constructor(
		_context: IAgentHostChatContributionContext,
		@ILogService logService: ILogService,
	) {
		super();
		if (process.env.VSCODE_AGENT_HOST_PROCESS_PERF_LOG === '1') {
			this._sampler = this._register(new AgentHostProcessPerformance(logService));
		}
	}

	onOutgoingTurn(turn: IOutgoingTurn): undefined {
		this._sampler?.markRequest('requestStart', turn.session, turn.chat, turn.turnId);
		return undefined;
	}

	onTurnEnd(turn: ITurnEnd): void {
		this._sampler?.markRequest('requestEnd', turn.session, turn.channel, turn.turnId, turn.reason.kind);
	}
}
