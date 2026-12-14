/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ActionPlatformTaskSettings } from '../common/actionPlatformDefaults.js';
import { agentInput, EventRing, EventSource, IActionPlatformEvent, IEventFilter, isExpired, laneTransitions, redactSecrets } from '../common/actionPlatformEvents.js';
import { ITask, ITaskApp } from '../common/actionPlatformTasks.js';
import { describeEvent, IActionPlatformTaskEngine } from './actionPlatformTaskEngineService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';

export const IActionPlatformEventBus = createDecorator<IActionPlatformEventBus>('actionPlatformEventBus');

export interface IEmitRequest {
	readonly taskId: string;
	readonly appId?: string;
	readonly kind: string;
	readonly text: string;
	readonly source?: EventSource;
	readonly at?: number;
}

/**
 * Shared stream of agent output, inputs and lane milestones across every task, redacted and kept per lane in memory.
 */
export interface IActionPlatformEventBus {
	readonly _serviceBrand: undefined;
	readonly onDidEmit: Event<readonly IActionPlatformEvent[]>;
	readonly ready: Promise<void>;
	emit(request: IEmitRequest): void;
	query(filter: IEventFilter, limit: number): IActionPlatformEvent[];
}

const DEFAULT_RETENTION_LINES = 5000;
const DEFAULT_RETENTION_DAYS = 14;

class ActionPlatformEventBus extends Disposable implements IActionPlatformEventBus {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidEmit = this._register(new Emitter<readonly IActionPlatformEvent[]>());
	readonly onDidEmit = this._onDidEmit.event;

	private readonly ring: EventRing;
	private readonly lanes = new Map<string, ITaskApp>();
	private readonly issues = new Map<string, number | undefined>();
	private pending: IActionPlatformEvent[] = [];
	private readonly flush = this._register(new RunOnceScheduler(() => this.fire(), 100));
	private nextId = 1;
	readonly ready: Promise<void>;

	constructor(
		@IActionPlatformTaskEngine engine: IActionPlatformTaskEngine,
		@IActionPlatformTasksService private readonly tasks: IActionPlatformTasksService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
		this.ring = new EventRing(this.retentionLines());
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ActionPlatformTaskSettings.OutputRetentionLines)) {
				this.ring.setLimit(this.retentionLines());
			}
		}));
		this._register(engine.onDidAgentEvent(({ taskId, appId, event }) => {
			const text = describeEvent(event);

			if (text && event.kind !== 'input') {
				this.emit({ taskId, appId, kind: event.kind, text, source: 'agent' });
			}
		}));
		this._register(engine.onDidChangeLane(({ taskId, appId, lane }) => this.onLane(taskId, appId, lane)));
		this._register(tasks.onDidChangeTasks(ids => ids.forEach(id => this.onTask(tasks.get(id)))));
		this.ready = this.load();
	}

	private retentionLines(): number {
		const value = this.configurationService.getValue<number>(ActionPlatformTaskSettings.OutputRetentionLines);

		return typeof value === 'number' && value > 0 ? value : DEFAULT_RETENTION_LINES;
	}

	private async load(): Promise<void> {
		await this.tasks.ready;

		const days = this.configurationService.getValue<number>(ActionPlatformTaskSettings.OutputRetentionDays) || DEFAULT_RETENTION_DAYS;
		const now = Date.now();

		for (const task of this.tasks.tasks) {
			this.issues.set(task.id, task.issue?.number);

			for (const lane of task.apps) {
				this.lanes.set(`${task.id}/${lane.appId}`, lane);
			}

			if (task.archived) {
				continue;
			}

			for (const record of await this.tasks.readEvents(task.id)) {
				if (!isExpired(record.at, now, days)) {
					this.ring.push({ id: this.nextId++, at: record.at, taskId: task.id, appId: record.appId, kind: record.kind, text: redactSecrets(record.text), source: record.kind === 'input' ? 'engine' : 'agent' });
				}
			}
		}
	}

	emit(request: IEmitRequest): void {
		const event: IActionPlatformEvent = { id: this.nextId++, at: request.at ?? Date.now(), taskId: request.taskId, appId: request.appId, kind: request.kind, text: redactSecrets(request.text), source: request.source };

		this.ring.push(event);
		this.pending.push(event);

		if (!this.flush.isScheduled()) {
			this.flush.schedule();
		}
	}

	query(filter: IEventFilter, limit: number): IActionPlatformEvent[] {
		return this.ring.query(filter, limit);
	}

	private fire(): void {
		const events = this.pending;

		this.pending = [];

		if (events.length) {
			this._onDidEmit.fire(events);
		}
	}

	private onLane(taskId: string, appId: string, lane: ITaskApp): void {
		const key = `${taskId}/${appId}`;
		const previous = this.lanes.get(key);
		const input = agentInput(previous, lane);

		this.lanes.set(key, lane);

		if (input) {
			this.emit({ taskId, appId, kind: 'input', text: input, source: 'engine' });
		}

		for (const change of laneTransitions(previous, lane)) {
			this.emit({ taskId, appId, kind: change.kind, text: change.text, source: 'engine' });
		}
	}

	private onTask(task: ITask | undefined): void {
		if (!task) {
			return;
		}

		const previous = this.issues.get(task.id);

		this.issues.set(task.id, task.issue?.number);

		if (task.issue && previous !== task.issue.number) {
			this.emit({ taskId: task.id, kind: 'issue', text: `Issue #${task.issue.number} created`, source: 'engine' });
		}
	}
}

registerSingleton(IActionPlatformEventBus, ActionPlatformEventBus, InstantiationType.Delayed);
