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
import { editedFileOfToolCall } from '../common/actionPlatformAgentChanges.js';
import { IActionPlatformEventBus } from './actionPlatformEventBus.js';
import { IAgentLaneEvent, IActionPlatformTaskEngine } from './actionPlatformTaskEngineService.js';
import { IActionPlatformWorktrees } from './actionPlatformWorktrees.js';

class ActionPlatformDirtyGuard extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformDirtyGuard';

	private readonly warned = new Set<string>();

	constructor(
		@IActionPlatformTaskEngine engine: IActionPlatformTaskEngine,
		@IActionPlatformWorktrees private readonly worktrees: IActionPlatformWorktrees,
		@IActionPlatformEventBus private readonly eventBus: IActionPlatformEventBus,
		@ITextFileService private readonly textFileService: ITextFileService,
		@INotificationService private readonly notificationService: INotificationService,
		@IWorkingCopyService workingCopyService: IWorkingCopyService,
	) {
		super();

		this._register(engine.onDidAgentEvent(lane => this.onAgentEvent(lane)));
		this._register(workingCopyService.onDidChangeDirty(workingCopy => {
			if (!workingCopy.isDirty()) {
				this.warned.delete(workingCopy.resource.toString());
			}
		}));
	}

	private onAgentEvent({ taskId, appId, event }: IAgentLaneEvent): void {
		if (event.kind !== 'toolCall') {
			return;
		}

		const edited = editedFileOfToolCall(event.call, this.worktrees.worktrees.map(worktree => worktree.path));

		if (!edited) {
			return;
		}

		const resource = URI.file(edited.path);
		const key = resource.toString();

		if (!this.textFileService.isDirty(resource) || this.warned.has(key)) {
			return;
		}

		this.warned.add(key);

		const name = basename(resource);

		this.eventBus.emit({
			taskId,
			appId,
			kind: 'warning',
			text: localize('actionPlatform.dirtyGuard.event', "Unsaved changes in {0} while the agent edits it", edited.path),
			source: 'engine'
		});
		this.notificationService.prompt(
			Severity.Warning,
			localize('actionPlatform.dirtyGuard.message', "You have unsaved changes in {0} that the agent wants to edit.", name),
			[
				{ label: localize('actionPlatform.dirtyGuard.save', "Save File"), run: () => this.textFileService.save(resource) },
				{ label: localize('actionPlatform.dirtyGuard.dismiss', "Dismiss"), run: () => { } }
			]
		);
	}
}

registerWorkbenchContribution2(ActionPlatformDirtyGuard.ID, ActionPlatformDirtyGuard, WorkbenchPhase.AfterRestored);
