/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { NullLogService } from '../../../log/common/log.js';
import { AgentHostNextWakeFile, getAgentHostNextWake } from '../../node/agentHostNextWake.js';
import type { IAgentHostStorageWriter } from '../../node/agentHostStorageService.js';
import { AutomationOperation, AutomationTriggerKind, type AutomationEntry, type AutomationState } from '../../common/state/protocol/channels-automation/state.js';
import { MessageKind } from '../../common/state/sessionState.js';

class RecordingLogService extends NullLogService {
	readonly errors: string[] = [];
	override error(message: string | Error): void {
		this.errors.push(String(message));
	}
}

suite('AgentHostNextWakeFile', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const resource = URI.file('/data/User/globalStorage/agent-host-next-wake');
	let operations: string[];
	let failures: number;
	let writer: IAgentHostStorageWriter;

	setup(() => {
		operations = [];
		failures = 0;
		const normalize = (path: string) => path.replace(/\\/g, '/').replace(/\.[0-9a-f-]{36}\.tmp$/, '.tmp');
		writer = {
			mkdir: async path => { operations.push(`mkdir ${normalize(path)}`); },
			writeFile: async (path, contents) => {
				if (failures > 0) {
					failures--;
					operations.push(`fail ${normalize(path)}`);
					throw new Error('disk full');
				}
				operations.push(`write ${normalize(path)} ${JSON.stringify(contents)}`);
			},
			rename: async (from, to) => { operations.push(`rename ${normalize(from)} -> ${normalize(to)}`); },
			rm: async path => { operations.push(`rm ${normalize(path)}`); },
		};
	});

	test('atomically replaces the file only when the wake changes, and removes it when cleared', async () => {
		const file = disposables.add(new AgentHostNextWakeFile(resource, new NullLogService(), writer));
		const wake = Date.UTC(2026, 0, 1, 1);
		file.publish(wake);
		await file.whenIdle();
		file.publish(wake);
		await file.whenIdle();
		file.publish(undefined);
		await file.whenIdle();
		const path = resource.fsPath.replace(/\\/g, '/');
		assert.deepStrictEqual(operations, [
			`mkdir ${path.slice(0, path.lastIndexOf('/'))}`,
			`write ${path}.tmp "2026-01-01T01:00:00.000Z\\n"`,
			`rename ${path}.tmp -> ${path}`,
			`rm ${path}.tmp`,
			`rm ${path}`,
		]);
	});

	test('a publish during an in-flight write still leaves the latest wake on disk', async () => {
		const file = disposables.add(new AgentHostNextWakeFile(resource, new NullLogService(), writer));
		const wake = Date.UTC(2026, 0, 1, 1);
		file.publish(wake);
		await file.whenIdle();
		let releaseRemove!: () => void;
		const removing = new Promise<void>(resolve => releaseRemove = resolve);
		const rm = writer.rm;
		writer.rm = async path => { await removing; return rm(path); };
		file.publish(undefined);
		file.publish(wake);
		releaseRemove();
		await file.whenIdle();
		const path = resource.fsPath.replace(/\\/g, '/');
		assert.deepStrictEqual(operations.slice(-5), [
			`rm ${path}`,
			`mkdir ${path.slice(0, path.lastIndexOf('/'))}`,
			`write ${path}.tmp "2026-01-01T01:00:00.000Z\\n"`,
			`rename ${path}.tmp -> ${path}`,
			`rm ${path}.tmp`,
		]);
	});

	test('surfaces a failed publish and retries the latest wake', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const log = new RecordingLogService();
		const file = disposables.add(new AgentHostNextWakeFile(resource, log, writer));
		failures = 1;
		file.publish(Date.UTC(2026, 0, 1, 1));
		await file.whenIdle();
		file.publish(Date.UTC(2026, 0, 1, 2));
		failures = 1;
		await file.whenIdle();
		await timeout(60_000);
		await file.whenIdle();
		assert.deepStrictEqual({
			errors: log.errors.length,
			writes: operations.filter(operation => operation.startsWith('write') || operation.startsWith('fail')).map(operation => operation.split(' ')[0] + (operation.includes('2026-01-01T02') ? ' 02:00' : '')),
		}, {
			errors: 2,
			writes: ['fail', 'fail', 'write 02:00'],
		});
	}));

	test('clearing during an in-flight publish removes the completed write', async () => {
		const entered = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		const rename = writer.rename;
		writer.rename = async (from, to) => {
			await entered.complete();
			await release.p;
			await rename(from, to);
		};
		const file = disposables.add(new AgentHostNextWakeFile(resource, new NullLogService(), writer));
		file.publish(Date.UTC(2026, 0, 1, 1));
		await entered.p;
		file.publish(undefined);
		await release.complete();
		await file.whenIdle();
		const path = resource.fsPath.replace(/\\/g, '/');
		assert.deepStrictEqual(operations.slice(-3), [
			`rename ${path}.tmp -> ${path}`,
			`rm ${path}.tmp`,
			`rm ${path}`,
		]);
	});

	test('draining publication also waits for a newer clear queued during the write', async () => {
		const enteredWrite = new DeferredPromise<void>();
		const releaseWrite = new DeferredPromise<void>();
		const enteredClear = new DeferredPromise<void>();
		const releaseClear = new DeferredPromise<void>();
		const rename = writer.rename;
		writer.rename = async (from, to) => {
			await enteredWrite.complete();
			await releaseWrite.p;
			await rename(from, to);
		};
		const rm = writer.rm;
		writer.rm = async path => {
			if (path === resource.fsPath) {
				await enteredClear.complete();
				await releaseClear.p;
			}
			await rm(path);
		};
		const file = disposables.add(new AgentHostNextWakeFile(resource, new NullLogService(), writer));
		file.publish(Date.UTC(2026, 0, 1, 1));
		await enteredWrite.p;
		let drained = false;
		const draining = file.whenIdle().then(() => { drained = true; });
		file.publish(undefined);
		await releaseWrite.complete();
		await enteredClear.p;
		const completedBeforeClear = drained;
		await releaseClear.complete();
		await draining;
		await file.whenIdle();
		assert.strictEqual(completedBeforeClear, false);
	});
});

suite('getAgentHostNextWake', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function entry(name: string, nextRunAt: string | undefined, enabled = true): AutomationEntry {
		return {
			resource: `ahp-automation:/${name}`,
			definition: { title: name, message: { text: '', origin: { kind: MessageKind.Automation } }, session: {}, enabled, triggers: [] },
			...(nextRunAt ? { nextRunAt } : {}),
			runs: [],
			operations: [AutomationOperation.Run],
			createdAt: '2026-01-01T00:00:00.000Z',
			modifiedAt: '2026-01-01T00:00:00.000Z',
		};
	}

	test('publishes the earliest future occurrence, skipping overdue, disabled and manual-only entries', () => {
		const now = Date.parse('2026-01-01T01:00:00.000Z');
		const catalog: AutomationState = {
			entries: [
				entry('overdue-unrunnable', '2026-01-01T00:30:00.000Z'),
				entry('disabled', '2026-01-01T01:05:00.000Z', false),
				entry('manual-only', undefined),
				entry('later', '2026-01-01T02:00:00.000Z'),
				entry('next', '2026-01-01T01:10:00.000Z'),
			],
		};
		assert.deepStrictEqual([
			getAgentHostNextWake(catalog, true, now, new NullLogService()),
			getAgentHostNextWake(catalog, false, now, new NullLogService()),
			getAgentHostNextWake(undefined, true, now, new NullLogService()),
		], [Date.parse('2026-01-01T01:10:00.000Z'), undefined, undefined]);
	});

	test('keeps future intent for held work: a recurring Automation wakes at its next occurrence, and overdue one-time work is published only when nothing is due later', () => {
		const now = Date.parse('2026-01-01T01:00:00.000Z');
		const heldRecurring: AutomationEntry = {
			...entry('held-recurring', '2026-01-01T00:30:00.000Z'),
			definition: {
				...entry('held-recurring', undefined).definition,
				triggers: [{ kind: AutomationTriggerKind.Schedule, id: 'hourly', schedule: { expression: '30 * * * *', timeZone: 'UTC' } }],
			},
		};
		const heldOneTime: AutomationEntry = {
			...entry('held-one-time', '2026-01-01T00:45:00.000Z'),
			definition: {
				...entry('held-one-time', undefined).definition,
				triggers: [{ kind: AutomationTriggerKind.OneTime, id: 'once', runAt: '2026-01-01T00:45:00.000Z' }],
			},
		};
		assert.deepStrictEqual([
			getAgentHostNextWake({ entries: [heldRecurring, heldOneTime] }, true, now, new NullLogService(), () => true),
			getAgentHostNextWake({ entries: [heldOneTime] }, true, now, new NullLogService(), () => true),
		], [Date.parse('2026-01-01T01:30:00.000Z'), Date.parse('2026-01-01T00:45:00.000Z')]);
	});

	test('preserves unevaluated overdue recurring and one-time work ahead of later occurrences', () => {
		const now = Date.parse('2026-01-01T01:00:00.000Z');
		const recurring: AutomationEntry = {
			...entry('recurring', '2026-01-01T00:30:00.000Z'),
			definition: {
				...entry('recurring', undefined).definition,
				triggers: [{ kind: AutomationTriggerKind.Schedule, id: 'hourly', schedule: { expression: '30 * * * *', timeZone: 'UTC' } }],
			},
		};
		const once: AutomationEntry = {
			...entry('once', '2026-01-01T00:45:00.000Z'),
			definition: {
				...entry('once', undefined).definition,
				triggers: [{ kind: AutomationTriggerKind.OneTime, id: 'once', runAt: '2026-01-01T00:45:00.000Z' }],
			},
		};
		const later = entry('later', '2026-01-01T02:00:00.000Z');
		assert.deepStrictEqual([recurring, once].map(automation => getAgentHostNextWake({ entries: [automation, later] }, true, now, new NullLogService())), [
			Date.parse('2026-01-01T00:30:00.000Z'),
			Date.parse('2026-01-01T00:45:00.000Z'),
		]);
	});
});
