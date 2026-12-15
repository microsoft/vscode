/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { EditorExtensions, IEditorFactoryRegistry, IEditorSerializer } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { ACTION_PLATFORM_NEW_TASK_COMMAND, TaskState } from '../common/actionPlatformTasks.js';

export const enum ActionPlatformTaskCommands {
	OpenTasks = 'actionPlatform.openTasks',
	NewTask = ACTION_PLATFORM_NEW_TASK_COMMAND,
	Send = 'actionPlatform.tasks.send',
	Stop = 'actionPlatform.tasks.stop',
	Retry = 'actionPlatform.tasks.retry',
	Open = 'actionPlatform.tasks.open',
	OpenInitiative = 'actionPlatform.initiatives.open',
}

/**
 * Options of the New Task page: a preselected app, a prefilled description or a draft to edit.
 */
export interface INewTaskOptions {
	readonly appKey?: string;
	readonly description?: string;
	readonly editTaskId?: string;
	readonly issue?: { readonly number: number; readonly url: string; readonly title: string };
	readonly repoUrl?: string;
	readonly initiativeId?: string;
}

export function stateLabel(state: TaskState | 'all'): string {
	switch (state) {
		case 'all': return localize('actionPlatform.tasks.all', "All tasks");
		case TaskState.Draft: return localize('actionPlatform.tasks.draft', "Draft");
		case TaskState.Running: return localize('actionPlatform.tasks.running', "Running");
		case TaskState.Waiting: return localize('actionPlatform.tasks.waiting', "Waiting for you");
		case TaskState.ReadyForReview: return localize('actionPlatform.tasks.ready', "Ready for review");
		case TaskState.Blocked: return localize('actionPlatform.tasks.blocked', "Blocked");
		case TaskState.Failed: return localize('actionPlatform.tasks.failed', "Failed");
		case TaskState.Done: return localize('actionPlatform.tasks.done', "Done");
		case TaskState.Archived: return localize('actionPlatform.tasks.archived', "Archived");
	}
}

const LEGACY_TASKS_INPUT_ID = 'workbench.input.actionPlatformTasks';

class LegacyTasksInputSerializer implements IEditorSerializer {

	canSerialize(): boolean {
		return false;
	}

	serialize(): undefined {
		return undefined;
	}

	deserialize(): EditorInput | undefined {
		return undefined;
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(LEGACY_TASKS_INPUT_ID, LegacyTasksInputSerializer);
