/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { ITextFileService } from '../../../services/textfile/common/textfiles.js';
import { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import { AgentEvent } from '../common/actionPlatformAgents.js';
import { developerEditOfRuns, editedFileOfToolCall, IEditedRun } from '../common/actionPlatformAgentChanges.js';
import { IActionPlatformAgentRuntime } from './actionPlatformAgentRuntime.js';
import { IActionPlatformEventBus } from './actionPlatformEventBus.js';
import { IActionPlatformTaskEngine } from './actionPlatformTaskEngineService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorktrees } from './actionPlatformWorktrees.js';

interface IRunState extends IEditedRun {
	readonly taskId: string;
	readonly appId: string;
	readonly edited: Set<string>;
	readonly held: Set<string>;
}

class ActionPlatformDirtyGuard extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformDirtyGuard';

	private readonly warned = new Set<string>();
	private readonly runs = new Map<string, IRunState>();

	constructor(
		@IActionPlatformAgentRuntime private readonly runtime: IActionPlatformAgentRuntime,
		@IActionPlatformWorktrees private readonly worktrees: IActionPlatformWorktrees,
		@IActionPlatformTasksService private readonly tasks: IActionPlatformTasksService,
		@IActionPlatformEventBus private readonly eventBus: IActionPlatformEventBus,
		@IActionPlatformTaskEngine private readonly engine: IActionPlatformTaskEngine,
		@ITextFileService private readonly textFileService: ITextFileService,
		@INotificationService private readonly notificationService: INotificationService,
		@IWorkingCopyService workingCopyService: IWorkingCopyService,
	) {
		super();

		this._register(runtime.onDidEvent(({ runId, event }) => this.onAgentEvent(runId, event)));
		this._register(workingCopyService.onDidChangeDirty(workingCopy => {
			if (!workingCopy.isDirty()) {
				const key = workingCopy.resource.toString();

				this.warned.delete(key);
				this.releaseFile(key);
			}
		}));
		this._register(textFileService.files.onDidSave(({ model }) => this.onSaved(model.resource)));
	}

	private onAgentEvent(runId: string, event: AgentEvent): void {
		if (event.kind === 'result' || event.kind === 'error') {
			this.runs.delete(runId);

			return;
		}

		if (event.kind !== 'toolCall') {
			return;
		}

		const edited = editedFileOfToolCall(event.call, this.worktrees.worktrees.map(worktree => worktree.path));

		if (!edited) {
			return;
		}

		const state = this.stateOf(runId, edited.worktree);

		if (!state) {
			return;
		}

		state.edited.add(edited.path);

		const resource = URI.file(edited.path);
		const key = resource.toString();

		if (!this.textFileService.isDirty(resource) || this.warned.has(key)) {
			return;
		}

		this.warned.add(key);
		void this.holdAndPrompt(state, resource, edited.path);
	}

	private stateOf(runId: string, worktreePath: string): IRunState | undefined {
		const existing = this.runs.get(runId);

		if (existing) {
			return existing;
		}

		const worktree = this.worktrees.worktrees.find(candidate => candidate.path === worktreePath);
		const lane = worktree?.taskId ? this.tasks.get(worktree.taskId)?.apps.find(candidate => candidate.worktreePath === worktreePath) : undefined;

		if (!worktree?.taskId || !lane) {
			return undefined;
		}

		const state: IRunState = { runId, worktree: worktreePath, taskId: worktree.taskId, appId: lane.appId, edited: new Set(), held: new Set() };

		this.runs.set(runId, state);

		return state;
	}

	private async holdAndPrompt(state: IRunState, resource: URI, path: string): Promise<void> {
		const key = resource.toString();
		const name = basename(resource);

		this.eventBus.emit({
			taskId: state.taskId,
			appId: state.appId,
			kind: 'warning',
			text: localize('actionPlatform.dirtyGuard.event', "Unsaved changes in {0} while the agent edits it", path),
			source: 'engine'
		});

		state.held.add(key);

		await this.engine.pause([state.taskId], state.appId);

		if (!this.engine.isPaused(state.taskId, state.appId)) {
			state.held.delete(key);
		}

		this.notificationService.prompt(
			Severity.Warning,
			localize('actionPlatform.dirtyGuard.message', "You have unsaved changes in {0} that the agent wants to edit.", name),
			[
				{
					label: localize('actionPlatform.dirtyGuard.saveContinue', "Save and Continue"),
					run: async () => {
						await this.textFileService.save(resource);
						await this.release(state, key);
					}
				},
				{ label: localize('actionPlatform.dirtyGuard.wait', "Let the Agent Wait"), run: () => { } },
				{
					label: localize('actionPlatform.dirtyGuard.skip', "Skip the File"),
					run: async () => {
						this.eventBus.emit({
							taskId: state.taskId,
							appId: state.appId,
							kind: 'note',
							text: localize('actionPlatform.dirtyGuard.skipNote', "The developer asked to skip {0}", path),
							source: 'engine'
						});
						await this.release(state, key);
					}
				}
			]
		);
	}

	private releaseFile(key: string): void {
		for (const state of this.runs.values()) {
			if (state.held.has(key)) {
				void this.release(state, key);
			}
		}
	}

	private async release(state: IRunState, key: string): Promise<void> {
		if (!state.held.delete(key) || state.held.size > 0) {
			return;
		}

		await this.engine.resume([state.taskId], state.appId);
	}

	private onSaved(resource: URI): void {
		const match = developerEditOfRuns([...this.runs.values()], resource.fsPath);

		if (!match) {
			return;
		}

		const state = this.runs.get(match.runId);

		if (!state) {
			return;
		}

		const text = localize('actionPlatform.dirtyGuard.developerEdit', "The developer changed {0}; re-read it before editing", match.relative);

		this.eventBus.emit({ taskId: state.taskId, appId: state.appId, kind: 'note', text, source: 'engine' });
		void this.runtime.send(state.runId, text);
	}
}

registerWorkbenchContribution2(ActionPlatformDirtyGuard.ID, ActionPlatformDirtyGuard, WorkbenchPhase.AfterRestored);
