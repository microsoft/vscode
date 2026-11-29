/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { IHistoryService } from '../../../../services/history/common/history.js';

/**
 * Keeps the window's history of recently opened editors across Agents mode, however the window enters or leaves it: the
 * toggle, or entering another workspace from the mode. Entering saves the history, as switching sessions in the mode
 * clears it, and leaving restores it while the storage of the left workspace is still current.
 *
 * A window that starts outside the mode gets back a history it saved and did not restore, such as after a leave that
 * failed or a restart that could not restore the mode, before it listens: an entry never saves over it. When a switch
 * fails, the history is left as it is: a failed entry has not cleared it, and an entry keeps a history that is still
 * saved.
 */
export class AgentsModeEditorHistoryContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.agentsModeEditorHistory';

	constructor(
		@IAgentsModeService agentsModeService: IAgentsModeService,
		@IHistoryService historyService: IHistoryService,
	) {
		super();
		if (!agentsModeService.isActive) {
			historyService.restoreRecentlyOpened();
		}
		this._register(agentsModeService.onWillChange(active => {
			if (active) {
				historyService.saveRecentlyOpened();
			}
		}));
		this._register(agentsModeService.onDidChange(active => {
			if (!active) {
				historyService.restoreRecentlyOpened();
			}
		}));
	}
}
