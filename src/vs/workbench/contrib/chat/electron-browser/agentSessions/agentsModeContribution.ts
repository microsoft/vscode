/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { MenuId } from '../../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { AGENTS_MODE_ENABLED_SETTING } from '../../../../services/configuration/browser/agents/agentsModeWorkspaceService.js';
import { AgentsModeActive, CanEnterAgentsMode, ToggleAgentsModeAction } from '../../browser/agentSessions/agentsModeActions.js';
import { AgentsModeButtonActionViewItem } from '../../browser/agentSessions/agentsModeButton.js';

/**
 * Offers the Agents mode toggle in windows that support the mode. Entering or leaving the mode leaves the window's layout as it is.
 */
export class AgentsModeContribution extends Disposable {
	static readonly ID = 'workbench.contrib.agentsMode';

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@IAgentsModeService agentsModeService: IAgentsModeService,
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		if (!agentsModeService.isSupported) {
			return;
		}

		this._register(actionViewItemService.register(MenuId.TitleBarAdjacentCenter, ToggleAgentsModeAction.ID, (action, options) => {
			return instantiationService.createInstance(AgentsModeButtonActionViewItem, action, options);
		}));

		const canEnterContext = CanEnterAgentsMode.bindTo(contextKeyService);
		const modeActiveContext = AgentsModeActive.bindTo(contextKeyService);
		// Read only where the mode is supported, so builds without the mode never read the setting
		const update = () => contextKeyService.bufferChangeEvents(() => {
			const isActive = agentsModeService.isActive;
			modeActiveContext.set(isActive);
			canEnterContext.set(!isActive && configurationService.getValue(AGENTS_MODE_ENABLED_SETTING) === true);
		});
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AGENTS_MODE_ENABLED_SETTING)) {
				update();
			}
		}));
		this._register(agentsModeService.onDidChange(() => update()));
		update();
	}
}
