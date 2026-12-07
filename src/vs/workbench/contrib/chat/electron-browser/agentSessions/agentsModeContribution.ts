/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { AgentsModeActive } from '../../browser/agentSessions/agentsModeActions.js';

/**
 * Reflects whether the window is in Agents mode in the {@link AgentsModeActive} context key.
 */
export class AgentsModeContribution extends Disposable {
	static readonly ID = 'workbench.contrib.agentsMode';

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@IAgentsModeService agentsModeService: IAgentsModeService,
	) {
		super();
		if (!agentsModeService.isSupported) {
			return;
		}

		const modeActiveContext = AgentsModeActive.bindTo(contextKeyService);
		modeActiveContext.set(agentsModeService.isActive);
		this._register(agentsModeService.onDidChange(active => modeActiveContext.set(active)));
	}
}
