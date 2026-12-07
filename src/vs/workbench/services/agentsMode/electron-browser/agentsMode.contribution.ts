/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IChatEntitlementService } from '../../chat/common/chatEntitlementService.js';
import { IWorkspaceEditingService } from '../../workspaces/common/workspaceEditing.js';
import { AgentsModeFolderLocationContribution } from '../browser/agentsModeFolderLocation.js';
import { AGENT_FIRST_ENABLED_SETTING } from '../common/agentsModeEnablement.js';
import { IAgentsModeService } from '../common/agentsMode.js';

/**
 * Keeps the window in Agents mode exactly while {@link AGENT_FIRST_ENABLED_SETTING} is on and AI features are not hidden:
 * it enters or leaves the mode live as either changes, and decides whether the window enters it again after it entered another
 * workspace, which leaves the mode. The window's main enters the mode already as the window starts so.
 */
export class AgentsModeSettingContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.agentsModeSetting';

	constructor(
		@IAgentsModeService agentsModeService: IAgentsModeService,
		@IConfigurationService configurationService: IConfigurationService,
		@IChatEntitlementService chatEntitlementService: IChatEntitlementService,
		@IWorkspaceEditingService workspaceEditingService: IWorkspaceEditingService,
	) {
		super();
		if (!agentsModeService.isSupported) {
			return;
		}

		// The setting is experiment controlled with mode `startup`: an experiment value arrives as a change of the default
		// value, which applies only as the window starts. So the value is read once and then follows only the user's changes.
		let settingEnabled = configurationService.getValue(AGENT_FIRST_ENABLED_SETTING) === true;
		// Always asks for the wanted state: the window is in the mode only once entering it finished, so a change while it enters
		// must not be dropped. The switch skips a state the window is in already
		const update = async () => {
			const enabled = settingEnabled && !chatEntitlementService.sentiment.hidden;
			await agentsModeService.setActive(enabled);
		};
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AGENT_FIRST_ENABLED_SETTING) && e.source !== ConfigurationTarget.DEFAULT) {
				settingEnabled = configurationService.getValue(AGENT_FIRST_ENABLED_SETTING) === true;
				update().catch(onUnexpectedError);
			}
		}));
		this._register(chatEntitlementService.onDidChangeSentiment(() => update().catch(onUnexpectedError)));
		// Entering another workspace, such as with Save Workspace As, leaves the mode: decide again with the setting and AI
		// features as they are once the window entered it, which may have changed during the switch
		this._register(workspaceEditingService.onDidEnterWorkspace(e => e.join(update().catch(onUnexpectedError))));
		// The setting or AI features may have changed while the window started
		update().catch(onUnexpectedError);
	}
}

registerWorkbenchContribution2(AgentsModeSettingContribution.ID, AgentsModeSettingContribution, WorkbenchPhase.BlockStartup);
registerWorkbenchContribution2(AgentsModeFolderLocationContribution.ID, AgentsModeFolderLocationContribution, WorkbenchPhase.BlockRestore);
