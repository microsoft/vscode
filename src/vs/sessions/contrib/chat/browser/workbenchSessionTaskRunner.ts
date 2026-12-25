/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../base/common/network.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { Task, TaskRunSource, USER_TASKS_GROUP_KEY } from '../../../../workbench/contrib/tasks/common/tasks.js';
import { ITaskService } from '../../../../workbench/contrib/tasks/common/taskService.js';
import { IChat, ISession } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionTaskRunner } from './sessionTaskRunner.js';
import { ITaskEntry, TaskStorageTarget } from './sessionsTasksService.js';

/**
 * Default task runner that delegates to the workbench `ITaskService`. Used
 * for sessions whose workspace is a real local folder loaded into the
 * workbench (so the Tasks extension can run them). Acts as the lowest-priority
 * fallback when no specialized runner (e.g. for an agent host) claims the
 * session.
 */
export class WorkbenchSessionTaskRunner implements ISessionTaskRunner {

	readonly id = 'workbench';
	readonly priority = 0;

	constructor(
		@ITaskService private readonly _taskService: ITaskService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
	) { }

	canRun(session: ISession, chat?: IChat): boolean {
		const cwd = this._getCwd(chat ?? session);
		// The workbench task service only works against folders loaded into
		// the workbench workspace. Restrict to file-scheme URIs that resolve
		// to a known workspace folder so we don't no-op against virtual /
		// agent-host workspaces.
		if (!cwd || cwd.scheme !== Schemas.file) {
			return false;
		}
		return !!this._workspaceContextService.getWorkspaceFolder(cwd);
	}

	async runTask(task: ITaskEntry, session: ISession, chat?: IChat, target?: TaskStorageTarget): Promise<IDisposable | undefined> {
		const cwd = this._getCwd(chat ?? session);
		if (!cwd) {
			return undefined;
		}
		const workspaceFolder = this._workspaceContextService.getWorkspaceFolder(cwd);
		if (!workspaceFolder) {
			return undefined;
		}
		const resolved = await this._taskService.getTask(target === 'user' ? USER_TASKS_GROUP_KEY : workspaceFolder, task.label);
		if (!resolved) {
			return undefined;
		}

		// run() settles on exit, or without selecting an instance if the launch was skipped.
		const instance = await new Promise<Task | undefined>((resolve, reject) => {
			this._taskService.run(resolved, { onDidSelectInstance: resolve }, TaskRunSource.User).then(() => resolve(undefined), reject);
		});
		if (!instance) {
			return undefined;
		}
		return toDisposable(() => {
			this._taskService.terminate(instance);
		});
	}

	private _getCwd(session: ISession | IChat) {
		const repo = session.workspace.get()?.folders[0];
		return repo?.workingDirectory ?? repo?.root;
	}
}
