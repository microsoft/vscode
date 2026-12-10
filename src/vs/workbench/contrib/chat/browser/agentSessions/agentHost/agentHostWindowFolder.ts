/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IContextKeyService, RawContextKey } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../common/contributions.js';
import { IAgentsModeService } from '../../../../../services/agentsMode/common/agentsMode.js';

/** Whether the window has one local folder of its own, which worktrees can be offered for. */
export const WindowHasLocalFolderContext = new RawContextKey<boolean>('windowHasLocalFolder', false, { type: 'boolean', description: localize('windowHasLocalFolder', "Whether the window has one local folder of its own, also while it is in Agents mode.") });

/**
 * The one folder of the window's own, if it has one: in Agents mode the local folder the window was opened with, as the folders
 * it shows then follow the session; otherwise the folder of a single-folder window.
 */
export function getWindowLocalFolder(workspaceContextService: IWorkspaceContextService, agentsModeService: IAgentsModeService): URI | undefined {
	if (agentsModeService.isActive) {
		const windowFolders = agentsModeService.windowFolders;
		return windowFolders.length === 1 && windowFolders[0].scheme === Schemas.file ? windowFolders[0] : undefined;
	}
	return workspaceContextService.getWorkbenchState() === WorkbenchState.FOLDER ? workspaceContextService.getWorkspace().folders.at(0)?.uri : undefined;
}

/** Keeps {@link WindowHasLocalFolderContext} as {@link getWindowLocalFolder} is. */
export class WindowHasLocalFolderContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.chat.windowHasLocalFolder';

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IAgentsModeService agentsModeService: IAgentsModeService,
	) {
		super();
		const context = WindowHasLocalFolderContext.bindTo(contextKeyService);
		const update = () => context.set(!!getWindowLocalFolder(workspaceContextService, agentsModeService));
		this._register(Event.any<unknown>(workspaceContextService.onDidChangeWorkbenchState, workspaceContextService.onDidChangeWorkspaceFolders, agentsModeService.onDidChange)(update));
		update();
	}
}

registerWorkbenchContribution2(WindowHasLocalFolderContribution.ID, WindowHasLocalFolderContribution, WorkbenchPhase.BlockRestore);
