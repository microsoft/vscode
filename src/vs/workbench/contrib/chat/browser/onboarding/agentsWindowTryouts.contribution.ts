/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { registerOnboardingTryout } from '../../../onboarding/common/onboardingTryout.js';
import { ICommandTryoutPayload } from '../../../onboarding/common/onboardingTryoutActions.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { AgentsWindowGetStartedTour, AgentsWindowTryout, SHOW_AGENTS_GET_STARTED_TOUR_COMMAND_ID } from '../../common/onboarding/agentsWindowTryouts.js';

class AgentsWindowTryoutsContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.agentsWindowTryouts';

	constructor() {
		super();
		this._register(registerOnboardingTryout<ICommandTryoutPayload>({
			id: AgentsWindowTryout.Automations,
			title: localize('chat.tryout.automations.title', "Try Automations in the Agents Window"),
			description: localize('chat.tryout.automations.description', "Open the Agents window and see how to create an automation that starts a session on a schedule."),
			isAI: true,
			targetWindow: 'agents',
			when: ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.has('config.chat.automations.enabled')),
			unavailableMessage: localize('chat.tryout.automations.unavailable', "Automations are turned off."),
			presentation: {
				kind: 'command',
				payload: {
					commandId: SHOW_AGENTS_GET_STARTED_TOUR_COMMAND_ID,
					arguments: [AgentsWindowGetStartedTour.Automation],
				},
			},
		}));
	}
}

registerWorkbenchContribution2(AgentsWindowTryoutsContribution.ID, AgentsWindowTryoutsContribution, WorkbenchPhase.BlockRestore);
