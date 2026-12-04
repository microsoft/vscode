/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Throttler, disposableTimeout } from '../../../base/common/async.js';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { Disposable, MutableDisposable } from '../../../base/common/lifecycle.js';
import { dirname } from '../../../base/common/path.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { ILogService } from '../../log/common/log.js';
import type { AutomationState } from '../common/state/sessionState.js';
import { AutomationOperation, AutomationTriggerKind } from '../common/state/protocol/channels-automation/state.js';
import { nextAutomationCronOccurrence } from '../common/automationCron.js';
import { getAgentHostOneTimeRun } from '../common/meta/agentHostAutomationsMeta.js';
import { defaultAgentHostStorageWriter, type IAgentHostStorageWriter } from './agentHostStorageService.js';

/**
 * Name of the file, next to `agent-host-storage.json`, that holds the earliest time the Automation scheduler has
 * work. A supervising process, such as the `code agent host` CLI, reads it to restart a host that retired because
 * it had no clients. The file contains one ISO-8601 timestamp and no credentials, and is absent when no work remains.
 */
export const AGENT_HOST_NEXT_WAKE_FILE_NAME = 'agent-host-next-wake';

const PUBLISH_RETRY_DELAY_MS = 60_000;

/** Receives the earliest time the Automation scheduler has work, or `undefined` when it has none. */
export interface IAgentHostNextWakePublisher {
	publish(nextWake: number | undefined): void;
	whenIdle(): Promise<void>;
}

/**
 * Returns the earliest time, in epoch milliseconds, an Automation is due: the earliest pending schedule occurrence or
 * one-time trigger of an enabled Automation that may run. Consumed one-time triggers and manual-only Automations have
 * no pending occurrence, so they don't count.
 *
 * An occurrence before `now` was already evaluated by the running scheduler and held, for example because execution
 * isn't available without client-supplied credentials. Held work is still scheduled work: a held recurring Automation
 * contributes its next occurrence after `now`, and overdue one-time work is published only when nothing is due later,
 * so it can't hide a later deadline from the supervisor.
 */
export function getAgentHostNextWake(catalog: AutomationState | undefined, automationsEnabled: boolean, now: number, logService: ILogService): number | undefined {
	if (!catalog || !automationsEnabled) {
		return undefined;
	}
	let next: number | undefined;
	let overdue: number | undefined;
	for (const automation of catalog.entries) {
		if (!automation.definition.enabled || !automation.operations.includes(AutomationOperation.Run) || !automation.nextRunAt) {
			continue;
		}
		const timestamp = Date.parse(automation.nextRunAt);
		if (!Number.isFinite(timestamp)) {
			continue;
		}
		if (timestamp >= now) {
			next = Math.min(next ?? timestamp, timestamp);
			continue;
		}
		for (const trigger of automation.definition.triggers) {
			if (trigger.kind === AutomationTriggerKind.Schedule) {
				try {
					const occurrence = nextAutomationCronOccurrence(trigger.schedule.expression, trigger.schedule.timeZone, new Date(now)).getTime();
					next = Math.min(next ?? occurrence, occurrence);
				} catch (error) {
					logService.error(`[AgentHostNextWake] Failed to compute the next scheduled occurrence: ${toErrorMessage(error)}`);
				}
			} else if (trigger.kind === AutomationTriggerKind.OneTime && !getAgentHostOneTimeRun(automation)) {
				const runAt = Date.parse(trigger.runAt);
				if (Number.isFinite(runAt) && runAt < now) {
					overdue = Math.min(overdue ?? runAt, runAt);
				}
			}
		}
	}
	return next ?? overdue;
}

/** Atomically replaces, or removes, the next-wake file whenever the published time changes. */
export class AgentHostNextWakeFile extends Disposable implements IAgentHostNextWakePublisher {

	private readonly _throttler = this._register(new Throttler());
	private readonly _retry = this._register(new MutableDisposable());
	/** The time last requested by the scheduler. */
	private _desired: number | undefined;
	/** The time the file is known to hold; `null` when unknown, such as before the first write or after a failure. */
	private _written: number | undefined | null = null;
	private _pending: Promise<void> = Promise.resolve();

	constructor(
		private readonly _resource: URI,
		private readonly _logService: ILogService,
		private readonly _writer: IAgentHostStorageWriter = defaultAgentHostStorageWriter,
	) {
		super();
	}

	publish(nextWake: number | undefined): void {
		this._desired = nextWake;
		if (this._store.isDisposed) {
			return;
		}
		// Always queue: a write in flight may be replacing the file with an older value, and `_write` skips the
		// follow-up when the file already holds the desired one.
		this._retry.clear();
		this._pending = this._throttler.queue(() => this._write());
	}

	/** Resolves once the latest publish has been attempted. */
	async whenIdle(): Promise<void> {
		let pending: Promise<void>;
		do {
			pending = this._pending;
			await pending;
		} while (pending !== this._pending);
	}

	private async _write(): Promise<void> {
		const value = this._desired;
		if (value === this._written) {
			return;
		}
		const path = this._resource.fsPath;
		try {
			if (value === undefined) {
				await this._writer.rm(path);
				this._logService.info('[AgentHostNextWake] Cleared next wake: no scheduled Automation work');
			} else {
				await this._writer.mkdir(dirname(path));
				const temporaryPath = `${path}.${generateUuid()}.tmp`;
				try {
					await this._writer.writeFile(temporaryPath, `${new Date(value).toISOString()}\n`);
					await this._writer.rename(temporaryPath, path);
				} finally {
					await this._writer.rm(temporaryPath);
				}
				this._logService.info(value < Date.now()
					? `[AgentHostNextWake] Published overdue held work: ${new Date(value).toISOString()}`
					: `[AgentHostNextWake] Published next wake: ${new Date(value).toISOString()}`);
			}
			this._written = value;
		} catch (error) {
			this._written = null;
			this._logService.error(`[AgentHostNextWake] Failed to publish next wake to ${this._resource.toString()}: ${toErrorMessage(error)}`);
			if (!this._store.isDisposed) {
				this._retry.value = disposableTimeout(() => this.publish(this._desired), PUBLISH_RETRY_DELAY_MS);
			}
		}
	}
}
