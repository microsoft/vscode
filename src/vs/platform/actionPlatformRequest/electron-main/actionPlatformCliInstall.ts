/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { dirname, join } from '../../../base/common/path.js';
import { isWindows } from '../../../base/common/platform.js';
import { ILogService } from '../../log/common/log.js';
import {
	CliInstallState,
	cliInstallSteps,
	IActionPlatformCliPin,
	ICliCandidate,
	ICliResolution,
	isHealthyPinned,
	resolveCliSource,
	venvCliPath,
	venvPythonPath,
} from '../common/actionPlatformCliVersion.js';
import { childEnv, cliVersion, ICliLocator, run, which } from './actionPlatformAgents.js';

const INSTALL_STEP_TIMEOUT = 10 * 60_000;
const STALE_LOCK = 30 * 60_000;

/** Resolves the action-platform CLI and keeps the pinned private install under user data. */
export class ActionPlatformCliManager extends Disposable implements ICliLocator {

	private resolution: Promise<ICliResolution> | undefined;
	private installing: Promise<ICliResolution> | undefined;
	private state: CliInstallState = 'idle';
	private error: string | undefined;

	private readonly emitter = this._register(new Emitter<ICliResolution>());
	readonly onDidChange: Event<ICliResolution> = this.emitter.event;

	constructor(
		private readonly userDataPath: string,
		private readonly pin: IActionPlatformCliPin | undefined,
		private readonly logService: ILogService,
	) {
		super();
	}

	/** Resolves in the background and installs the pinned CLI when it is missing or broken. */
	start(): void {
		this.resolve().then(resolution => {
			if (this.pin && resolution.source !== 'pinned') {
				return this.install();
			}

			return resolution;
		}).catch(err => this.logService.error('[action-platform cli] resolve failed', err));
	}

	resolve(refresh = false): Promise<ICliResolution> {
		if (!this.resolution || refresh) {
			this.resolution = this.compute();
			this.resolution.then(resolution => this.emitter.fire(resolution), () => undefined);
		}

		return this.resolution;
	}

	async executable(): Promise<string | undefined> {
		return (await this.resolve()).path;
	}

	async binDir(): Promise<string | undefined> {
		const resolution = await this.resolve();

		return resolution.source === 'pinned' && resolution.path ? dirname(resolution.path) : undefined;
	}

	install(): Promise<ICliResolution> {
		if (!this.installing) {
			this.installing = this.doInstall().finally(() => this.installing = undefined);
		}

		return this.installing;
	}

	private get root(): string | undefined {
		return this.pin ? join(this.userDataPath, 'actionPlatform', 'cli', this.pin.pinned) : undefined;
	}

	private async compute(): Promise<ICliResolution> {
		const [pinned, onPath] = await Promise.all([this.pinnedCandidate(), this.pathCandidate()]);

		return resolveCliSource({ pin: this.pin, pinned, onPath, install: this.state, installError: this.error });
	}

	private async pinnedCandidate(): Promise<ICliCandidate | undefined> {
		const root = this.root;

		if (!root) {
			return undefined;
		}

		const path = join(root, ...venvCliPath(isWindows));

		try {
			await fs.access(path, fs.constants.X_OK);
		} catch {
			return undefined;
		}

		return { path, version: await cliVersion(path).catch(() => undefined) };
	}

	private async pathCandidate(): Promise<ICliCandidate | undefined> {
		const path = await which('action-platform');

		return path ? { path, version: await cliVersion(path).catch(() => undefined) } : undefined;
	}

	private setState(state: CliInstallState, error?: string): Promise<ICliResolution> {
		this.state = state;
		this.error = error;

		return this.resolve(true);
	}

	private async doInstall(): Promise<ICliResolution> {
		const root = this.root;
		const pin = this.pin;

		if (!root || !pin) {
			return this.setState('unavailable');
		}

		const [uv, python] = await Promise.all([which('uv'), which(isWindows ? 'python' : 'python3')]);
		const steps = cliInstallSteps({ uv, python }, root, join(root, ...venvPythonPath(isWindows)), pin.pinned);

		if (!steps) {
			this.logService.warn('[action-platform cli] neither uv nor python3 found, pinned install skipped');

			return this.setState('unavailable');
		}

		const lock = `${root}.lock`;

		await fs.mkdir(dirname(root), { recursive: true });

		if (!await this.acquireLock(lock)) {
			this.logService.info('[action-platform cli] another install is running');

			return this.setState('installing');
		}

		await this.setState('installing');

		try {
			await fs.rm(root, { recursive: true, force: true });

			for (const [file, ...args] of steps) {
				this.logService.info(`[action-platform cli] ${file} ${args.join(' ')}`);
				const result = await run(file, args, dirname(root), await childEnv(), INSTALL_STEP_TIMEOUT);

				if (result.code !== 0) {
					throw new Error(result.timedOut ? `${file} timed out` : result.output.trim().slice(-500) || `${file} exited with ${result.code}`);
				}
			}

			const installed = await this.pinnedCandidate();

			if (!isHealthyPinned(installed, pin)) {
				throw new Error(`installed CLI reports ${installed?.version ?? 'no version'}, expected ${pin.pinned}`);
			}

			this.logService.info(`[action-platform cli] pinned ${pin.pinned} installed`);

			return await this.setState('installed');
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);

			this.logService.error(`[action-platform cli] install failed: ${message}`);
			await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);

			return await this.setState('failed', message);
		} finally {
			await fs.rm(lock, { force: true }).catch(() => undefined);
		}
	}

	private async acquireLock(lock: string): Promise<boolean> {
		const stat = await fs.stat(lock).catch(() => undefined);

		if (stat && Date.now() - stat.mtimeMs < STALE_LOCK) {
			return false;
		}

		await fs.rm(lock, { force: true });

		try {
			await (await fs.open(lock, 'wx')).close();

			return true;
		} catch {
			return false;
		}
	}
}
