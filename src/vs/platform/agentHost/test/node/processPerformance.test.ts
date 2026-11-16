/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { AgentHostProcessPerformance, type IAgentHostProcessPerformanceRuntime } from '../../node/chatContributions/processPerformance/processPerformanceContribution.js';

class PerformanceLog extends NullLogService {
	readonly records: Record<string, unknown>[] = [];
	readonly warnings: string[] = [];

	override info(message: string): void {
		assert.ok(message.startsWith(AgentHostProcessPerformance.logPrefix));
		this.records.push(JSON.parse(message.slice(AgentHostProcessPerformance.logPrefix.length)));
	}

	override warn(message: string): void {
		this.warnings.push(message);
	}

	details(phase: string): Record<string, unknown>[] {
		return this.records.filter(record => record.phase === phase).map(record => {
			const { recordKind, schemaVersion, runId, pid, sequence, timestamp, ...details } = record;
			return details;
		});
	}
}

class PerformanceRuntime implements IAgentHostProcessPerformanceRuntime {
	time = 0;
	cpu = { user: 100_000, system: 20_000 };
	residentBytes = 1_000_000;
	heapBytes = 100_000;
	loop = { sampleCount: 0, p95Ms: null as number | null, maxMs: null as number | null };
	callback: (() => void) | undefined;
	monitorDisposed = false;
	timerDisposed = false;
	failCpu = false;
	resets = 0;

	now(): number { return this.time; }
	cpuUsage(): NodeJS.CpuUsage {
		if (this.failCpu) {
			throw new Error('CPU unavailable');
		}
		return { ...this.cpu };
	}
	rss(): number { return this.residentBytes; }
	heapUsed(): number { return this.heapBytes; }
	createLoopMonitor(): ReturnType<IAgentHostProcessPerformanceRuntime['createLoopMonitor']> {
		return {
			read: () => ({ ...this.loop }),
			reset: () => {
				this.resets++;
				this.loop = { sampleCount: 0, p95Ms: null, maxMs: null };
			},
			dispose: () => { this.monitorDisposed = true; },
		};
	}
	schedule(callback: () => void) {
		this.callback = callback;
		return toDisposable(() => {
			this.callback = undefined;
			this.timerDisposed = true;
		});
	}
}

suite('Agent Host Process Performance', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('records a baseline and delayed intervals with process CPU above one core', () => {
		const log = new PerformanceLog();
		const runtime = new PerformanceRuntime();
		disposables.add(new AgentHostProcessPerformance(log, runtime));
		runtime.time = 1500;
		runtime.cpu = { user: 2_500_000, system: 620_000 };
		runtime.residentBytes = 2_000_000;
		runtime.heapBytes = 200_000;
		runtime.loop = { sampleCount: 90, p95Ms: 12, maxMs: 60 };
		runtime.callback?.();
		assert.deepStrictEqual(log.details('sample'), [
			{
				phase: 'sample', status: 'measured', reason: 'initial', elapsedMs: 0, intervalMs: 0,
				cpu: { scope: 'processIncludingWorkersExcludingChildren', status: 'noBaseline', userMs: null, systemMs: null, utilizationPercent: null },
				memory: { rssBytes: 1_000_000, hostHeapUsedBytes: 100_000 },
				eventLoop: { sampleCount: 0, p95Ms: null, maxMs: null, status: 'noSamples', resolutionMs: 10 },
			},
			{
				phase: 'sample', status: 'measured', reason: 'interval', elapsedMs: 1500, intervalMs: 1500,
				cpu: { scope: 'processIncludingWorkersExcludingChildren', status: 'available', userMs: 2400, systemMs: 600, utilizationPercent: 200 },
				memory: { rssBytes: 2_000_000, hostHeapUsedBytes: 200_000 },
				eventLoop: { sampleCount: 90, p95Ms: 12, maxMs: 60, status: 'available', resolutionMs: 10 },
			},
		]);
	});

	test('resets per-window delay and computes subsequent CPU deltas, not cumulative percentages', () => {
		const log = new PerformanceLog();
		const runtime = new PerformanceRuntime();
		disposables.add(new AgentHostProcessPerformance(log, runtime));
		runtime.time = 1000;
		runtime.cpu.user += 500_000;
		runtime.loop = { sampleCount: 50, p95Ms: 15, maxMs: 100 };
		runtime.callback?.();
		runtime.time = 3000;
		runtime.cpu.system += 100_000;
		runtime.callback?.();
		const latest = log.details('sample').at(-1);
		assert.deepStrictEqual({
			intervalMs: latest?.intervalMs, cpu: latest?.cpu, eventLoop: latest?.eventLoop, resets: runtime.resets,
		}, {
			intervalMs: 2000,
			cpu: { scope: 'processIncludingWorkersExcludingChildren', status: 'available', userMs: 0, systemMs: 100, utilizationPercent: 5 },
			eventLoop: { sampleCount: 0, p95Ms: null, maxMs: null, status: 'noSamples', resolutionMs: 10 },
			resets: 3,
		});
	});

	test('failed samples are explicit and recovery does not bridge an unmeasured interval', () => {
		const log = new PerformanceLog();
		const runtime = new PerformanceRuntime();
		disposables.add(new AgentHostProcessPerformance(log, runtime));
		runtime.time = 1000;
		runtime.failCpu = true;
		runtime.callback?.();
		runtime.time = 2000;
		runtime.failCpu = false;
		runtime.callback?.();
		assert.deepStrictEqual({
			failure: log.details('sample')[1],
			recoveryCpu: log.details('sample')[2].cpu,
			warnings: log.warnings,
		}, {
			failure: { phase: 'sample', status: 'failed', reason: 'interval', elapsedMs: 1000, intervalMs: 1000 },
			recoveryCpu: { scope: 'processIncludingWorkersExcludingChildren', status: 'noBaseline', userMs: null, systemMs: null, utilizationPercent: null },
			warnings: ['[AgentHostProcessPerformance] Sample failed'],
		});
	});

	test('a zero-duration interval has no CPU percentage rather than infinity', () => {
		const log = new PerformanceLog();
		const runtime = new PerformanceRuntime();
		disposables.add(new AgentHostProcessPerformance(log, runtime));
		runtime.cpu.user += 1000;
		runtime.callback?.();
		assert.deepStrictEqual(log.details('sample').at(-1)?.cpu, {
			scope: 'processIncludingWorkersExcludingChildren', status: 'noBaseline', userMs: null, systemMs: null, utilizationPercent: null,
		});
	});

	test('request markers do not reset sampling and disposal records the final partial interval once', () => {
		const log = new PerformanceLog();
		const runtime = new PerformanceRuntime();
		const sampler = disposables.add(new AgentHostProcessPerformance(log, runtime));
		runtime.time = 100;
		sampler.markRequest('requestStart', 'session', 'chat', 'request');
		runtime.time = 250;
		sampler.markRequest('requestEnd', 'session', 'chat', 'request', 'cancelled');
		runtime.time = 500;
		runtime.cpu.user += 250_000;
		sampler.dispose();
		const recordCount = log.records.length;
		sampler.dispose();
		sampler.markRequest('requestEnd', 'session', 'chat', 'late', 'success');
		assert.deepStrictEqual({
			markers: [...log.details('requestStart'), ...log.details('requestEnd')],
			finalSample: log.details('sample').at(-1),
			lifecycle: log.details('lifecycle'),
			sameCount: log.records.length === recordCount,
			resources: [runtime.monitorDisposed, runtime.timerDisposed, runtime.callback],
			sequences: log.records.map(record => record.sequence),
			runCount: new Set(log.records.map(record => record.runId)).size,
			schemas: [...new Set(log.records.map(record => [record.recordKind, record.schemaVersion].join(':')))],
		}, {
			markers: [
				{ phase: 'requestStart', elapsedMs: 100, sessionId: 'session', chatId: 'chat', requestId: 'request' },
				{ phase: 'requestEnd', elapsedMs: 250, sessionId: 'session', chatId: 'chat', requestId: 'request', outcome: 'cancelled' },
			],
			finalSample: {
				phase: 'sample', status: 'measured', reason: 'dispose', elapsedMs: 500, intervalMs: 500,
				cpu: { scope: 'processIncludingWorkersExcludingChildren', status: 'available', userMs: 250, systemMs: 0, utilizationPercent: 50 },
				memory: { rssBytes: 1_000_000, hostHeapUsedBytes: 100_000 },
				eventLoop: { sampleCount: 0, p95Ms: null, maxMs: null, status: 'noSamples', resolutionMs: 10 },
			},
			lifecycle: [
				{ phase: 'lifecycle', status: 'started', elapsedMs: 0, sampleIntervalMs: 1000, loopResolutionMs: 10 },
				{ phase: 'lifecycle', status: 'stopped', elapsedMs: 500 },
			],
			sameCount: true, resources: [true, true, undefined], sequences: [1, 2, 3, 4, 5, 6],
			runCount: 1, schemas: ['agentHostProcessPerformance:1'],
		});
	});
});
