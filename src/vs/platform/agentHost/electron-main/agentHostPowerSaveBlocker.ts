/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'child_process';
import { Readable } from 'stream';
import { RunOnceScheduler } from '../../../base/common/async.js';
import { Event } from '../../../base/common/event.js';
import { Disposable, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { isMacintosh, isWindows } from '../../../base/common/platform.js';
import { createPowerSaveBlocker, isOnBatteryPower, onDidChangeOnBatteryPower } from '../../native/electron-main/power.js';
import { ILogService } from '../../log/common/log.js';
import { parseAgentHostPowerSaveBlockerMessage } from '../common/agentHostPowerSaveBlocker.js';
import { isOnBatteryPower as isOnBatteryPowerNative } from '../node/agentHostPowerSaveBlocker.js';

interface IAgentHostPowerRuntime {
	readonly supportsBatteryPower: boolean;
	readonly pollInterval: number;
	readonly onDidChangeOnBatteryPower: Event<boolean>;
	isOnBatteryPower(): boolean | Promise<boolean>;
	watchPowerChanges?(onChange: () => void, onError: (error: Error) => void): IDisposable;
	createPowerSaveBlocker(): IDisposable;
}

interface IPowerMonitorProcess {
	readonly stdout: Readable;
	readonly stderr: Readable;
	on(event: 'error', listener: (error: Error) => void): unknown;
	on(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
	kill(): boolean;
}

/**
 * Watches the native power source stream; a separate probe confirms the initial source and each change.
 */
export function watchMacPowerChanges(
	onChange: () => void,
	onError: (error: Error) => void,
	spawnMonitor: () => IPowerMonitorProcess = () => spawn('/usr/bin/pmset', ['-g', 'pslog'], { stdio: ['ignore', 'pipe', 'pipe'] }),
): IDisposable {
	const child = spawnMonitor();
	let disposed = false;
	let stdout = '';
	let lastPowerSource: string | undefined;
	let stderr = '';
	child.stdout.on('data', (data: Buffer) => {
		if (disposed) {
			return;
		}
		const lines = (stdout + data.toString()).split('\n');
		stdout = lines.pop()!.slice(-4096);
		for (const line of lines) {
			const powerSource = /Now drawing from '(?<source>[^']+)'/.exec(line)?.groups?.source;
			if (powerSource !== undefined && powerSource !== lastPowerSource) {
				lastPowerSource = powerSource;
				onChange();
			}
		}
	});
	child.stderr.on('data', (data: Buffer) => stderr = (stderr + data.toString()).slice(-4096));
	child.on('error', error => {
		if (!disposed) {
			onError(error);
		}
	});
	child.on('close', (code, signal) => {
		if (!disposed) {
			onError(new Error(`Power source monitor exited (${code ?? signal}): ${stderr}`));
		}
	});
	return toDisposable(() => {
		disposed = true;
		child.kill();
	});
}

const electronPowerRuntime: IAgentHostPowerRuntime = {
	supportsBatteryPower: isMacintosh || isWindows,
	pollInterval: isMacintosh ? 5_000 : 30_000,
	onDidChangeOnBatteryPower,
	isOnBatteryPower: isMacintosh ? isOnBatteryPowerNative : isOnBatteryPower,
	watchPowerChanges: isMacintosh ? watchMacPowerChanges : undefined,
	createPowerSaveBlocker: () => createPowerSaveBlocker('prevent-app-suspension'),
};

export class AgentHostElectronPowerSaveBlocker extends Disposable {
	private readonly _blocker = this._register(new MutableDisposable<IDisposable>());
	private readonly _powerWatcher = this._register(new MutableDisposable<IDisposable>());
	private readonly _poll: RunOnceScheduler;
	private _allowOnBattery: boolean | undefined;
	private _updateId = 0;

	constructor(
		private readonly _logService: ILogService,
		private readonly _powerRuntime: IAgentHostPowerRuntime = electronPowerRuntime,
	) {
		super();
		this._poll = this._register(new RunOnceScheduler(() => void this._update(), _powerRuntime.pollInterval));
		if (_powerRuntime.supportsBatteryPower) {
			this._register(_powerRuntime.onDidChangeOnBatteryPower(() => this._onPowerChanged()));
		}
	}

	handleMessage(message: unknown): void {
		const request = parseAgentHostPowerSaveBlockerMessage(message);
		if (!request) {
			return;
		}

		if (request.kind === 'release' || (!request.allowOnBattery && !this._powerRuntime.supportsBatteryPower)) {
			this._allowOnBattery = undefined;
			this._updateId++;
			this._poll.cancel();
			this._powerWatcher.clear();
			this._blocker.clear();
			return;
		}

		if (request.allowOnBattery) {
			this._powerWatcher.clear();
		}
		if (!request.allowOnBattery && this._allowOnBattery) {
			this._blocker.clear();
		}
		this._allowOnBattery = request.allowOnBattery;
		void this._update();
	}

	private _onPowerChanged(): void {
		if (this._allowOnBattery === false) {
			// A notification invalidates the last AC reading before the next probe completes.
			this._blocker.clear();
		}
		void this._update();
	}

	private async _update(): Promise<void> {
		if (this._allowOnBattery === undefined || this._store.isDisposed) {
			return;
		}

		const updateId = ++this._updateId;
		this._poll.cancel();
		try {
			if (!this._allowOnBattery && !this._powerWatcher.value && this._powerRuntime.watchPowerChanges) {
				this._powerWatcher.value = this._powerRuntime.watchPowerChanges(() => this._onPowerChanged(), error => {
					this._powerWatcher.clear();
					this._logService.warn('[AgentHostKeepAwake] Cannot monitor power source changes', error);
				});
			}
			const allowed = this._allowOnBattery || !await this._powerRuntime.isOnBatteryPower();
			if (this._store.isDisposed || updateId !== this._updateId) {
				return;
			}
			if (allowed) {
				this._blocker.value ??= this._powerRuntime.createPowerSaveBlocker();
			} else {
				this._blocker.clear();
			}
		} catch (error) {
			if (this._store.isDisposed || updateId !== this._updateId) {
				return;
			}
			this._blocker.clear();
			this._logService.warn('[AgentHostKeepAwake] Cannot inhibit idle sleep on this host', error);
		}

		if (!this._store.isDisposed && updateId === this._updateId) {
			this._poll.schedule();
		}
	}
}
