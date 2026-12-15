/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { contextUpdateNote } from '../common/actionPlatformBriefing.js';
import { IProposedContextUpdate, ITask } from '../common/actionPlatformTasks.js';
import { IActionPlatformBackend } from './actionPlatformBackendService.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformWorkspaces } from './actionPlatformWorkspaces.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';

export const IActionPlatformContextUpdates = createDecorator<IActionPlatformContextUpdates>('actionPlatformContextUpdates');

/**
 * Context updates proposed by agents; written to the platform only when the developer saves one.
 */
export interface IActionPlatformContextUpdates {
	readonly _serviceBrand: undefined;
	canSave(): Promise<boolean>;
	save(taskId: string, appId: string, index: number, edited?: Pick<IProposedContextUpdate, 'title' | 'body' | 'tags'>): Promise<ITask>;
	discard(taskId: string, appId: string, index: number): Promise<ITask>;
}

class ActionPlatformContextUpdates implements IActionPlatformContextUpdates {

	declare readonly _serviceBrand: undefined;

	constructor(
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IActionPlatformTasksService private readonly tasks: IActionPlatformTasksService,
		@IActionPlatformBackend private readonly backend: IActionPlatformBackend,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
	) { }

	async canSave(): Promise<boolean> {
		if (this.backend.mode === 'local') {
			return true;
		}

		const session = await this.platform.session();

		return !!session && session.scopes.includes('write');
	}

	async save(taskId: string, appId: string, index: number, edited?: Pick<IProposedContextUpdate, 'title' | 'body' | 'tags'>): Promise<ITask> {
		if (!await this.canSave()) {
			throw new Error(localize('actionPlatform.context.needsWrite', "Needs write scope"));
		}

		const task = this.tasks.get(taskId);
		const update = task?.apps.find(app => app.appId === appId)?.contextUpdates?.[index];

		if (!task || !update || update.resolution) {
			throw new Error(localize('actionPlatform.context.missingUpdate', "This proposed update is no longer pending."));
		}

		const final = { ...update, ...edited };
		const app = this.workspaces.apps().find(candidate => candidate.app.id === appId && candidate.project.id === task.projectId);

		if (!app) {
			throw new Error(localize('actionPlatform.context.missingApp', "This app is no longer available."));
		}

		const { id, note } = contextUpdateNote(final);

		await this.backend.current.saveContextNote(app, id, note, CancellationToken.None);

		return this.resolve(taskId, appId, index, { ...final, resolution: 'saved' });
	}

	discard(taskId: string, appId: string, index: number): Promise<ITask> {
		const update = this.tasks.get(taskId)?.apps.find(app => app.appId === appId)?.contextUpdates?.[index];

		if (!update) {
			throw new Error(localize('actionPlatform.context.missingUpdate', "This proposed update is no longer pending."));
		}

		return this.resolve(taskId, appId, index, { ...update, resolution: 'discarded' });
	}

	private resolve(taskId: string, appId: string, index: number, update: IProposedContextUpdate): Promise<ITask> {
		return this.tasks.update(taskId, task => ({
			...task,
			apps: task.apps.map(app => app.appId === appId ? { ...app, contextUpdates: (app.contextUpdates ?? []).map((entry, i) => i === index ? update : entry) } : app)
		}));
	}
}

registerSingleton(IActionPlatformContextUpdates, ActionPlatformContextUpdates, InstantiationType.Delayed);
