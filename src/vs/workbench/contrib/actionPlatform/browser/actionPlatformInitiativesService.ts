/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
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
import { readJsonWithBackup, writeJsonSafely } from '../common/actionPlatformSafeJson.js';
import { IInitiative, IInitiativeFile, IInitiativeNote, nextInitiativeId, slugifyBranchPrefix } from '../common/actionPlatformInitiatives.js';

export const IActionPlatformInitiativesService = createDecorator<IActionPlatformInitiativesService>('actionPlatformInitiatives');

export interface INewInitiative {
	readonly name: string;
	readonly description: string;
	readonly organizationId: string;
	readonly projectId: string;
	readonly contextNotes?: readonly IInitiativeNote[];
	readonly contextFiles?: readonly IInitiativeFile[];
	readonly branchPrefix?: string;
}

/**
 * Local initiative storage: one JSON file per initiative under the user data folder, shared by every window.
 */
export interface IActionPlatformInitiativesService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<readonly string[]>;
	readonly ready: Promise<void>;
	readonly initiatives: readonly IInitiative[];
	list(includeArchived?: boolean): IInitiative[];
	get(id: string): IInitiative | undefined;
	create(input: INewInitiative): Promise<IInitiative>;
	update(id: string, change: (initiative: IInitiative) => IInitiative): Promise<IInitiative>;
	archive(ids: readonly string[]): Promise<void>;
}

function isInitiative(value: unknown): value is IInitiative {
	const record = value as Partial<IInitiative> | undefined;

	return !!record && typeof record === 'object' && typeof record.id === 'string' && typeof record.name === 'string' && typeof record.updatedAt === 'number';
}

export class ActionPlatformInitiativesService extends Disposable implements IActionPlatformInitiativesService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<readonly string[]>());
	readonly onDidChange = this._onDidChange.event;

	private readonly folder: URI;
	private readonly byId = new Map<string, IInitiative>();
	private readonly writes = new Map<string, Promise<unknown>>();
	private readonly reload = this._register(new RunOnceScheduler(() => this.load(), 300));
	readonly ready: Promise<void>;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IEnvironmentService environmentService: IEnvironmentService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.folder = joinPath(dirname(environmentService.userRoamingDataHome), 'actionPlatform', 'initiatives');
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
				if (!/^I-\d+\.json$/.test(child.name)) {
					continue;
				}

				try {
					const parsed: unknown = await readJsonWithBackup(async resource => (await this.fileService.readFile(resource)).value.toString(), child.resource);

					if (!isInitiative(parsed)) {
						continue;
					}

					const initiative: IInitiative = { ...parsed, contextNotes: parsed.contextNotes ?? [], contextFiles: parsed.contextFiles ?? [], archived: parsed.archived === true };
					const current = this.byId.get(initiative.id);

					if (!current || initiative.updatedAt > current.updatedAt) {
						this.byId.set(initiative.id, initiative);
						changed.push(initiative.id);
					}
				} catch (err) {
					this.logService.warn(`[actionPlatform] could not read ${child.name}: ${err}`);
				}
			}
		} catch (err) {
			this.logService.warn(`[actionPlatform] could not read initiatives: ${err}`);
		}

		if (changed.length) {
			this._onDidChange.fire(changed);
		}
	}

	get initiatives(): readonly IInitiative[] {
		return [...this.byId.values()];
	}

	list(includeArchived = false): IInitiative[] {
		return this.initiatives.filter(initiative => includeArchived || !initiative.archived).sort((a, b) => b.updatedAt - a.updatedAt);
	}

	get(id: string): IInitiative | undefined {
		return this.byId.get(id);
	}

	async create(input: INewInitiative): Promise<IInitiative> {
		await this.ready;

		const name = input.name.trim();

		if (!name) {
			throw new Error(localize('actionPlatform.initiatives.nameRequired', "Name the initiative first."));
		}

		const now = Date.now();
		const prefix = input.branchPrefix ? slugifyBranchPrefix(input.branchPrefix) : '';
		const initiative: IInitiative = {
			id: nextInitiativeId([...this.byId.keys()]),
			name,
			description: input.description.trim(),
			organizationId: input.organizationId,
			projectId: input.projectId,
			contextNotes: input.contextNotes ?? [],
			contextFiles: input.contextFiles ?? [],
			branchPrefix: prefix || undefined,
			createdAt: now,
			updatedAt: now,
			archived: false,
		};

		await this.write(initiative);

		return initiative;
	}

	async update(id: string, change: (initiative: IInitiative) => IInitiative): Promise<IInitiative> {
		const previous = this.writes.get(id) ?? Promise.resolve();
		const next = previous.catch(() => undefined).then(async () => {
			const current = this.byId.get(id);

			if (!current) {
				throw new Error(localize('actionPlatform.initiatives.notFound', "Initiative {0} was not found.", id));
			}

			const initiative: IInitiative = { ...change(current), id, updatedAt: Math.max(Date.now(), current.updatedAt + 1) };

			await this.write(initiative);

			return initiative;
		});

		this.writes.set(id, next);

		return next;
	}

	async archive(ids: readonly string[]): Promise<void> {
		for (const id of ids) {
			await this.update(id, initiative => ({ ...initiative, archived: true }));
		}
	}

	private async write(initiative: IInitiative): Promise<void> {
		this.byId.set(initiative.id, initiative);
		await writeJsonSafely(this.fileService, joinPath(this.folder, `${initiative.id}.json`), initiative);
		this._onDidChange.fire([initiative.id]);
	}
}

registerSingleton(IActionPlatformInitiativesService, ActionPlatformInitiativesService, InstantiationType.Delayed);
