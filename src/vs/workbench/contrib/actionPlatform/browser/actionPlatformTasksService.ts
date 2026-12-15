/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ITaskDefaults } from '../common/actionPlatformDefaults.js';
import { readJsonWithBackup, writeJsonSafely } from '../common/actionPlatformSafeJson.js';
import { ICheckpoint } from '../common/contextEngine/checkpoints.js';
import { IMemoryState } from '../common/contextEngine/memory.js';
import {
	deriveTaskState,
	generateTitle,
	ITask,
	ITaskApp,
	ITaskQuery,
	migrateTask,
	nextTaskId,
	filterTasks,
	TASK_SCHEMA_VERSION,
	ITaskPipeline,
	initiativeSiblingLanes,
	validateLaneOrder,
} from '../common/actionPlatformTasks.js';

export const IActionPlatformTasksService = createDecorator<IActionPlatformTasksService>('actionPlatformTasks');

export interface INewTask {
	readonly description: string;
	readonly title?: string;
	readonly organizationId: string;
	readonly projectId: string;
	readonly apps: readonly ITaskApp[];
	readonly createdBy: string;
	readonly defaults: Partial<ITaskDefaults>;
	readonly createIssue?: boolean;
	readonly issue?: { readonly number: number; readonly url: string };
	readonly pipeline?: ITaskPipeline;
	readonly initiativeId?: string;
}

export interface ITaskEventRecord {
	readonly at: number;
	readonly appId?: string;
	readonly kind: string;
	readonly text: string;
}

/**
 * Local task storage: one JSON file per task under the user data folder, shared by every window.
 */
export interface IActionPlatformTasksService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeTasks: Event<readonly string[]>;
	readonly ready: Promise<void>;
	readonly tasks: readonly ITask[];
	list(query: ITaskQuery): ITask[];
	get(id: string): ITask | undefined;
	isReadOnly(id: string): boolean;
	create(input: INewTask): Promise<ITask>;
	update(id: string, change: (task: ITask) => ITask): Promise<ITask>;
	archive(ids: readonly string[]): Promise<void>;
	appendEvents(id: string, events: readonly ITaskEventRecord[]): Promise<void>;
	readEvents(id: string): Promise<ITaskEventRecord[]>;
	loadCheckpoint(id: string, stage: string): Promise<ICheckpoint | undefined>;
	saveCheckpoint(checkpoint: ICheckpoint): Promise<void>;
	readMemory(id: string): Promise<IMemoryState | undefined>;
	writeMemory(id: string, state: IMemoryState): Promise<void>;
}

const EVENTS_LIMIT = 5000;

export class ActionPlatformTasksService extends Disposable implements IActionPlatformTasksService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeTasks = this._register(new Emitter<readonly string[]>());
	readonly onDidChangeTasks = this._onDidChangeTasks.event;

	private readonly folder: URI;
	private readonly byId = new Map<string, ITask>();
	private readonly readOnly = new Set<string>();
	private readonly writes = new Map<string, Promise<unknown>>();
	private readonly reload = this._register(new RunOnceScheduler(() => this.load(), 300));
	readonly ready: Promise<void>;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IEnvironmentService environmentService: IEnvironmentService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.folder = joinPath(dirname(environmentService.userRoamingDataHome), 'actionPlatform', 'tasks');
		this.ready = this.init();
	}

	private async init(): Promise<void> {
		await this.fileService.createFolder(this.folder).catch(() => undefined);

		const watcher = this._register(this.fileService.createWatcher(this.folder, { recursive: false, excludes: [] }));

		this._register(watcher.onDidChange(e => {
			if (e.affects(this.folder)) {
				this.reload.schedule();
			}
		}));
		await this.load();
	}

	private async load(): Promise<void> {
		const changed: string[] = [];

		try {
			const stat = await this.fileService.resolve(this.folder);

			for (const child of stat.children ?? []) {
				if (!/^T-\d+\.json$/.test(child.name)) {
					continue;
				}

				try {
					const { task, readOnly } = migrateTask(await readJsonWithBackup(async resource => (await this.fileService.readFile(resource)).value.toString(), child.resource));

					if (!task) {
						continue;
					}

					const current = this.byId.get(task.id);

					if (!current || task.updatedAt > current.updatedAt) {
						this.byId.set(task.id, task);
						changed.push(task.id);
					}

					if (readOnly) {
						this.readOnly.add(task.id);
					}
				} catch (err) {
					this.logService.warn(`[actionPlatform] could not read ${child.name}: ${err}`);
				}
			}
		} catch (err) {
			this.logService.warn(`[actionPlatform] could not read tasks: ${err}`);
		}

		if (changed.length) {
			this._onDidChangeTasks.fire(changed);
		}
	}

	get tasks(): readonly ITask[] {
		return [...this.byId.values()];
	}

	list(query: ITaskQuery): ITask[] {
		return filterTasks(this.tasks, query);
	}

	get(id: string): ITask | undefined {
		return this.byId.get(id);
	}

	isReadOnly(id: string): boolean {
		return this.readOnly.has(id);
	}

	async create(input: INewTask): Promise<ITask> {
		await this.ready;

		const description = input.description.trim();

		if (!description) {
			throw new Error(localize('actionPlatform.tasks.descriptionRequired', "Describe the outcome first."));
		}

		const siblings = initiativeSiblingLanes({ id: '', initiativeId: input.initiativeId }, this.tasks);
		const invalid = validateLaneOrder(input.apps, appKey => siblings.some(lane => (lane.appKey ?? lane.appId) === appKey));

		if (invalid) {
			throw new Error(invalid);
		}

		const now = Date.now();
		const task: ITask = {
			id: nextTaskId([...this.byId.keys()]),
			schemaVersion: TASK_SCHEMA_VERSION,
			title: input.title?.trim() || generateTitle(description),
			description,
			organizationId: input.organizationId,
			projectId: input.projectId,
			initiativeId: input.initiativeId,
			apps: input.apps,
			state: deriveTaskState({ archived: false, apps: input.apps }),
			createdAt: now,
			updatedAt: now,
			createdBy: input.createdBy,
			defaultsSnapshot: input.defaults,
			createIssue: input.createIssue,
			issue: input.issue,
			pipeline: input.pipeline,
			archived: false,
		};

		await this.write(task);

		return task;
	}

	async update(id: string, change: (task: ITask) => ITask): Promise<ITask> {
		const previous = this.writes.get(id) ?? Promise.resolve();
		const next = previous.catch(() => undefined).then(async () => {
			const current = this.byId.get(id);

			if (!current) {
				throw new Error(localize('actionPlatform.tasks.notFound', "Task {0} was not found.", id));
			}

			if (this.readOnly.has(id)) {
				throw new Error(localize('actionPlatform.tasks.readOnly', "Task {0} was saved by a newer Action Studio and opens read-only.", id));
			}

			const changed = change(current);
			const task: ITask = { ...changed, state: deriveTaskState(changed), updatedAt: Math.max(Date.now(), current.updatedAt + 1) };

			await this.write(task);

			return task;
		});

		this.writes.set(id, next);

		return next;
	}

	async archive(ids: readonly string[]): Promise<void> {
		for (const id of ids) {
			await this.update(id, task => ({ ...task, archived: true }));
		}
	}

	async appendEvents(id: string, events: readonly ITaskEventRecord[]): Promise<void> {
		if (!events.length) {
			return;
		}

		const resource = joinPath(this.folder, `${id}.events.jsonl`);
		const existing = await this.readEvents(id);
		const all = [...existing, ...events].slice(-EVENTS_LIMIT);

		await this.fileService.writeFile(resource, VSBuffer.fromString(all.map(event => JSON.stringify(event)).join('\n') + '\n'), { atomic: { postfix: '.tmp' } });
	}

	async readEvents(id: string): Promise<ITaskEventRecord[]> {
		try {
			const content = await this.fileService.readFile(joinPath(this.folder, `${id}.events.jsonl`));

			return content.value.toString().split('\n').filter(Boolean).map(line => JSON.parse(line) as ITaskEventRecord);
		} catch {
			return [];
		}
	}

	async loadCheckpoint(id: string, stage: string): Promise<ICheckpoint | undefined> {
		return (await this.readCheckpoints(id))[stage];
	}

	async saveCheckpoint(checkpoint: ICheckpoint): Promise<void> {
		const all = { ...await this.readCheckpoints(checkpoint.taskId), [checkpoint.stage]: checkpoint };

		await this.fileService.writeFile(joinPath(this.folder, `${checkpoint.taskId}.checkpoints.json`), VSBuffer.fromString(JSON.stringify(all, undefined, '\t')), { atomic: { postfix: '.tmp' } });
	}

	private async readCheckpoints(id: string): Promise<Record<string, ICheckpoint>> {
		try {
			const content = await this.fileService.readFile(joinPath(this.folder, `${id}.checkpoints.json`));
			const parsed = JSON.parse(content.value.toString());

			return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, ICheckpoint> : {};
		} catch {
			return {};
		}
	}

	async readMemory(id: string): Promise<IMemoryState | undefined> {
		try {
			const data = JSON.parse((await this.fileService.readFile(joinPath(this.folder, `${id}.memory.json`))).value.toString());

			return data && Array.isArray(data.facts) ? data as IMemoryState : undefined;
		} catch {
			return undefined;
		}
	}

	async writeMemory(id: string, state: IMemoryState): Promise<void> {
		await this.fileService.writeFile(joinPath(this.folder, `${id}.memory.json`), VSBuffer.fromString(JSON.stringify(state, undefined, '\t')), { atomic: { postfix: '.tmp' } });
	}

	private async write(task: ITask): Promise<void> {
		this.byId.set(task.id, task);
		await writeJsonSafely(this.fileService, joinPath(this.folder, `${task.id}.json`), task);
		await this.fileService.writeFile(joinPath(this.folder, 'index.json'), VSBuffer.fromString(JSON.stringify(this.tasks.map(entry => ({ id: entry.id, title: entry.title, state: entry.state, updatedAt: entry.updatedAt })))), { atomic: { postfix: '.tmp' } });
		this._onDidChangeTasks.fire([task.id]);
	}
}

registerSingleton(IActionPlatformTasksService, ActionPlatformTasksService, InstantiationType.Delayed);
