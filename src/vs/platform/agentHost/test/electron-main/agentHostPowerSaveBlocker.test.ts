/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'events';
import { Readable } from 'stream';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { toAgentHostPowerSaveBlockerMessage } from '../../common/agentHostPowerSaveBlocker.js';
import { AgentHostElectronPowerSaveBlocker, watchMacPowerChanges } from '../../electron-main/agentHostPowerSaveBlocker.js';

class FakeMonitorProcess extends EventEmitter {
	readonly stdout = new Readable({ read() { } });
	readonly stderr = new Readable({ read() { } });
	kills = 0;
	kill(): boolean {
		this.kills++;
		return true;
	}
}

suite('AgentHostElectronPowerSaveBlocker', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let onBattery: boolean;
	let probes: number;
	let starts: number;
	let stops: number;
	let warnings: string[];
	let batteryChanged: Emitter<boolean>;

	function createBlocker(
		supportsBatteryPower = true,
		powerSource: () => boolean | Promise<boolean> = () => onBattery,
		watchPowerChanges?: (onChange: () => void, onError: (error: Error) => void) => IDisposable,
	): AgentHostElectronPowerSaveBlocker {
		const log = new class extends NullLogService {
			override warn(message: string): void {
				warnings.push(message);
			}
		}();
		return disposables.add(new AgentHostElectronPowerSaveBlocker(log, {
			supportsBatteryPower,
			pollInterval: 5_000,
			onDidChangeOnBatteryPower: batteryChanged.event,
			watchPowerChanges,
			isOnBatteryPower: () => {
				probes++;
				return powerSource();
			},
			createPowerSaveBlocker: () => {
				starts++;
				return toDisposable(() => stops++);
			},
		}));
	}

	setup(() => {
		onBattery = false;
		probes = 0;
		starts = 0;
		stops = 0;
		warnings = [];
		batteryChanged = disposables.add(new Emitter<boolean>());
	});

	test('acquires on AC, follows battery changes, and releases on request', async () => {
		const blocker = createBlocker();
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: false }));
		await Promise.resolve();
		onBattery = true;
		batteryChanged.fire(true);
		await Promise.resolve();
		onBattery = false;
		batteryChanged.fire(false);
		await Promise.resolve();
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'release' }));
		batteryChanged.fire(true);
		assert.deepStrictEqual({ probes, starts, stops }, { probes: 3, starts: 2, stops: 2 });
	});

	test('allows battery power without probing and ignores invalid messages', () => {
		onBattery = true;
		const blocker = createBlocker();
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: true }));
		blocker.handleMessage({ type: 'invalid' });
		assert.deepStrictEqual({ probes, starts, stops }, { probes: 0, starts: 1, stops: 0 });
	});

	test('releases an unconditional hold when switching to plugged-in only without power source support', () => {
		const blocker = createBlocker(false);
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: true }));
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: false }));
		batteryChanged.fire(false);
		assert.deepStrictEqual({ probes, starts, stops }, { probes: 0, starts: 1, stops: 1 });
	});

	test('polls for power changes without relying on Electron events and retries failures', async () => {
		await runWithFakedTimers({}, async () => {
			let failed = false;
			const blocker = createBlocker(true, async () => {
				if (failed) {
					throw new Error('Unavailable');
				}
				return onBattery;
			});
			onBattery = true;
			blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: false }));
			await timeout(0);
			onBattery = false;
			await timeout(5_000);
			onBattery = true;
			await timeout(5_000);
			onBattery = false;
			await timeout(5_000);
			failed = true;
			await timeout(5_000);
			failed = false;
			await timeout(5_000);
			blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'release' }));
			await timeout(10_000);
			assert.deepStrictEqual({ probes, starts, stops, warnings: warnings.length }, { probes: 6, starts: 3, stops: 3, warnings: 1 });
		});
	});

	test('responds to native power changes and restarts a failed monitor', async () => {
		await runWithFakedTimers({}, async () => {
			let onChange: () => void = () => { throw new Error('No monitor'); };
			let onError: (error: Error) => void = () => { throw new Error('No monitor'); };
			let watches = 0;
			let unwatches = 0;
			const blocker = createBlocker(true, () => onBattery, (change, error) => {
				watches++;
				onChange = change;
				onError = error;
				return toDisposable(() => unwatches++);
			});
			blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: false }));
			await timeout(0);
			onBattery = true;
			onChange();
			await timeout(0);
			onError(new Error('Monitor exited'));
			onBattery = false;
			await timeout(5_000);
			blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'release' }));
			await timeout(5_000);
			assert.deepStrictEqual({ probes, starts, stops, watches, unwatches, warnings: warnings.length }, {
				probes: 3, starts: 2, stops: 2, watches: 2, unwatches: 2, warnings: 1
			});
		});
	});

	test('ignores repeated native status updates while holding on AC', async () => {
		const child = new FakeMonitorProcess();
		const pending = new DeferredPromise<boolean>();
		const blocker = createBlocker(true, () => probes <= 2 ? false : pending.p,
			(change, error) => watchMacPowerChanges(change, error, () => child));
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: false }));
		await Promise.resolve();
		child.stdout.emit('data', Buffer.from('Now drawing from \'AC Power\'\n'));
		await Promise.resolve();
		child.stdout.emit('data', Buffer.from('timeremaining: 120\nNow drawing from \'AC Power\'\n -InternalBattery-0\t99%; charging\n'));
		const afterStatus = { probes, starts, stops };
		child.stdout.emit('data', Buffer.from('Now drawing from \'Battery Power\'\n'));
		const whileProbing = { probes, starts, stops };
		await pending.complete(true);
		assert.deepStrictEqual({ afterStatus, whileProbing, probes, starts, stops }, {
			afterStatus: { probes: 2, starts: 2, stops: 1 },
			whileProbing: { probes: 3, starts: 2, stops: 2 },
			probes: 3, starts: 2, stops: 2
		});
	});

	test('releases on every power notification and only reacquires after a fresh AC result', async () => {
		const pending = [new DeferredPromise<boolean>(), new DeferredPromise<boolean>(), new DeferredPromise<boolean>(), new DeferredPromise<boolean>()];
		let next = 0;
		let onChange: () => void = () => { throw new Error('No monitor'); };
		const blocker = createBlocker(true, () => pending[next++].p, change => {
			onChange = change;
			return toDisposable(() => { });
		});
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: false }));
		await pending[0].complete(false);
		onChange();
		const released = { starts, stops };
		onChange();
		await pending[1].complete(false);
		const afterStaleAC = { starts, stops };
		await pending[2].complete(true);
		const onBattery = { starts, stops };
		onChange();
		const whileProbing = { starts, stops };
		await pending[3].complete(false);
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'release' }));
		assert.deepStrictEqual({ released, afterStaleAC, onBattery, whileProbing, starts, stops }, {
			released: { starts: 1, stops: 1 },
			afterStaleAC: { starts: 1, stops: 1 },
			onBattery: { starts: 1, stops: 1 },
			whileProbing: { starts: 1, stops: 1 },
			starts: 2,
			stops: 2,
		});
	});

	test('ignores a late power monitor event after disposal', async () => {
		let onChange: () => void = () => { throw new Error('No monitor'); };
		let watches = 0;
		const blocker = createBlocker(true, () => onBattery, change => {
			watches++;
			onChange = change;
			return toDisposable(() => { });
		});
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: false }));
		await Promise.resolve();
		blocker.dispose();
		onChange();
		assert.deepStrictEqual({ probes, starts, stops, watches }, { probes: 1, starts: 1, stops: 1, watches: 1 });
	});

	test('ignores stale power results after newer updates, release, or disposal', async () => {
		const pending = [new DeferredPromise<boolean>(), new DeferredPromise<boolean>(), new DeferredPromise<boolean>()];
		let next = 0;
		const blocker = createBlocker(true, () => pending[next++].p);
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: false }));
		batteryChanged.fire(true);
		await pending[1].complete(true);
		await pending[0].complete(false);
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: false }));
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'release' }));
		await pending[2].complete(false);
		const afterRelease = new DeferredPromise<boolean>();
		const disposedBlocker = createBlocker(true, () => afterRelease.p);
		disposedBlocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: false }));
		disposedBlocker.dispose();
		await afterRelease.complete(false);
		assert.deepStrictEqual({ probes, starts, stops, warnings }, { probes: 4, starts: 0, stops: 0, warnings: [] });
	});

	test('switching from always to plugged-in only releases until power is confirmed', async () => {
		const pending = new DeferredPromise<boolean>();
		const blocker = createBlocker(true, () => pending.p);
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: true }));
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: false }));
		await pending.complete(true);
		assert.deepStrictEqual({ probes, starts, stops }, { probes: 1, starts: 1, stops: 1 });
	});

	test('switching to always ignores an earlier failed probe and stops monitoring', async () => {
		const pending = new DeferredPromise<boolean>();
		let unwatches = 0;
		const blocker = createBlocker(true, () => pending.p, () => toDisposable(() => unwatches++));
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: false }));
		blocker.handleMessage(toAgentHostPowerSaveBlockerMessage({ kind: 'acquire', allowOnBattery: true }));
		await pending.error(new Error('Unavailable'));
		assert.deepStrictEqual({ probes, starts, stops, unwatches, warnings }, { probes: 1, starts: 1, stops: 0, unwatches: 1, warnings: [] });
	});
});

suite('watchMacPowerChanges', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function watch(child: FakeMonitorProcess) {
		let changes = 0;
		const errors: string[] = [];
		const watcher = disposables.add(watchMacPowerChanges(() => changes++, error => errors.push(error.message), () => child));
		return { get changes() { return changes; }, errors, watcher };
	}

	test('reports source changes, not unrelated output or repeated source status', () => {
		const child = new FakeMonitorProcess();
		const monitor = watch(child);
		child.stdout.emit('data', Buffer.from('pmset is in logging mode now.\n'));
		const afterUnrelated = monitor.changes;
		child.stdout.emit('data', Buffer.from('Now drawing from \'AC Power\'\n'));
		child.stdout.emit('data', Buffer.from('timeremaining: 120\nNow drawing from \'AC Power\'\n'));
		const afterRepeatedAC = monitor.changes;
		child.stdout.emit('data', Buffer.from('Now drawing from \'Battery'));
		const afterPartialLine = monitor.changes;
		child.stdout.emit('data', Buffer.from(' Power\'\n -InternalBattery-0\t99%; discharging\n'));
		child.stdout.emit('data', Buffer.from('Now drawing from \'Battery Power\'\n'));
		const afterBattery = monitor.changes;
		child.stdout.emit('data', Buffer.from('Now drawing from \'AC Power\'\nNow drawing from \'Battery Power\'\n'));
		monitor.watcher.dispose();
		monitor.watcher.dispose();
		child.stdout.emit('data', Buffer.from('Now drawing from \'AC Power\'\n'));
		child.emit('error', new Error('Late error'));
		child.emit('close', null, 'SIGTERM');
		assert.deepStrictEqual({ afterUnrelated, afterRepeatedAC, afterPartialLine, afterBattery, changes: monitor.changes, errors: monitor.errors, kills: child.kills }, {
			afterUnrelated: 0, afterRepeatedAC: 1, afterPartialLine: 1, afterBattery: 2, changes: 4, errors: [], kills: 1
		});
	});

	test('reports process errors and unexpected exits with stderr', () => {
		const child = new FakeMonitorProcess();
		const { errors, watcher } = watch(child);
		child.emit('error', new Error('spawn failed'));
		child.stderr.emit('data', Buffer.from('pmset: unavailable'));
		child.emit('close', 1, null);
		watcher.dispose();
		assert.deepStrictEqual({ errors, kills: child.kills }, { errors: ['spawn failed', 'Power source monitor exited (1): pmset: unavailable'], kills: 1 });
	});
});
