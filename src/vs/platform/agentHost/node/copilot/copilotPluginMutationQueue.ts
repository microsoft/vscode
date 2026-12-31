/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer, timeout } from '../../../../base/common/async.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { CancellationError, getErrorMessage } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ILogService } from '../../../log/common/log.js';
import type { ICopilotPluginCommandApi } from './copilotCustomizationCommandDisplay.js';

/** Serializes host-driven plugin writes, waiting briefly for runtime-owned maintenance to release its mutation lock. */
export class CopilotPluginMutationQueue extends Disposable {
	private readonly _sequencer = new Sequencer();
	private readonly _token = cancelOnDispose(this._store);

	constructor(private readonly _logService: ILogService) {
		super();
	}

	run<T>(operation: string, task: () => Promise<T>): Promise<T> {
		return this.queue(operation, async () => {
			const start = Date.now();
			let waiting = false;
			while (true) {
				if (this._token.isCancellationRequested) {
					throw new CancellationError();
				}
				try {
					return await task();
				} catch (error) {
					// Only this rejection guarantees the runtime refused the mutation before applying it.
					if (!getErrorMessage(error).includes('another plugin mutation is still in progress') || Date.now() - start >= 60_000) {
						throw error;
					}
					if (!waiting) {
						waiting = true;
						this._logService.warn(`[CopilotPlugins] Waiting to ${operation}: another runtime plugin mutation is in progress; retrying for up to 60 seconds`);
					}
					await timeout(1000, this._token);
				}
			}
		});
	}

	/** Serializes multi-step operations without replaying them on failure. */
	queue<T>(operation: string, task: () => Promise<T>): Promise<T> {
		this._logService.info(`[CopilotPlugins] Queued ${operation}`);
		return this._sequencer.queue(async () => {
			const start = Date.now();
			this._logService.info(`[CopilotPlugins] Starting ${operation}`);
			try {
				if (this._token.isCancellationRequested) {
					throw new CancellationError();
				}
				const result = await task();
				this._logService.info(`[CopilotPlugins] Completed ${operation} (${Date.now() - start}ms)`);
				return result;
			} catch (error) {
				this._logService.error(`[CopilotPlugins] Failed ${operation} (${Date.now() - start}ms)`, error);
				throw error;
			}
		});
	}

	wrap(plugins: ICopilotPluginCommandApi): ICopilotPluginCommandApi {
		return {
			...plugins,
			install: params => this.run('install plugin', () => plugins.install(params)),
			uninstall: params => this.run(`uninstall ${params.name}`, () => plugins.uninstall(params)),
			update: params => this.run(`update ${params.name}`, () => plugins.update(params)),
			enable: params => this.run('enable plugins', () => plugins.enable(params)),
			disable: params => this.run('disable plugins', () => plugins.disable(params)),
			marketplaces: {
				...plugins.marketplaces,
				add: params => this.run('add marketplace', () => plugins.marketplaces.add(params)),
				remove: params => this.run(`remove marketplace ${params.name}`, () => plugins.marketplaces.remove(params)),
				refresh: params => this.run(`refresh marketplace ${params?.name ?? '(all)'}`, () => plugins.marketplaces.refresh(params)),
			},
		};
	}
}
