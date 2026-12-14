/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveWindow } from '../../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2 } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { AgentsWindowOpenSource } from '../../../../../platform/window/common/window.js';
import { resolveOnboardingTarget } from '../../../onboarding/browser/spotlight/onboardingTarget.js';
import { ISpotlightPayload, SPOTLIGHT_PRESENTATION_KIND } from '../../../onboarding/browser/spotlight/spotlightTypes.js';
import { onboardingScenarioRegistry } from '../../../onboarding/common/onboardingRegistry.js';
import { IOnboardingScenario, OnboardingOutcome } from '../../../onboarding/common/onboardingScenario.js';
import { IOnboardingScenarioService } from '../../../onboarding/common/onboardingScenarioService.js';
import { CHAT_CATEGORY } from '../../browser/actions/chatActions.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { OPEN_AGENTS_WINDOW_PRECONDITION, OPEN_WORKSPACE_IN_AGENTS_WINDOW_COMMAND_ID, SHOW_AGENTS_WINDOW_ENTRY_POINT_COMMAND_ID } from '../../common/constants.js';

/** The button in the title bar of an editor window that opens the Agents window. */
export const AGENTS_WINDOW_TITLE_BAR_ONBOARDING_TARGET_ID = 'chat.agentsWindow.titleBarEntry';

/**
 * Points out the title bar button that opens the Agents window, so the user finds it again later,
 * and opens the Agents window once the user understood. Without the button, such as when the user
 * hid it, opens the Agents window right away.
 */
export class ShowAgentsWindowEntryPointAction extends Action2 {

	constructor() {
		super({
			id: SHOW_AGENTS_WINDOW_ENTRY_POINT_COMMAND_ID,
			title: localize2('chat.showAgentsWindowEntryPoint', "Show Where to Open the Agents Window"),
			category: CHAT_CATEGORY,
			precondition: OPEN_AGENTS_WINDOW_PRECONDITION,
			f1: false,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const commandService = accessor.get(ICommandService);
		const onboardingService = accessor.get(IOnboardingScenarioService);

		if (resolveOnboardingTarget(getActiveWindow(), AGENTS_WINDOW_TITLE_BAR_ONBOARDING_TARGET_ID)) {
			const scenario: IOnboardingScenario<ISpotlightPayload> = {
				id: SHOW_AGENTS_WINDOW_ENTRY_POINT_COMMAND_ID,
				repeatable: true,
				when: ChatContextKeys.enabled,
				trigger: { kind: 'command', commandId: SHOW_AGENTS_WINDOW_ENTRY_POINT_COMMAND_ID },
				presentation: {
					kind: SPOTLIGHT_PRESENTATION_KIND,
					payload: {
						steps: [{
							id: 'titleBarEntry',
							targetId: AGENTS_WINDOW_TITLE_BAR_ONBOARDING_TARGET_ID,
							title: localize('chat.agentsWindowEntryPoint.title', "Open the Agents Window Here"),
							description: localize('chat.agentsWindowEntryPoint.description', "It opens with this folder, ready for you to start a new task."),
							placement: 'below',
							// Understood is the only choice: it completes the tour, and Escape dismisses it
							nextButtonLabel: localize('chat.agentsWindowEntryPoint.understood', "Understood"),
							missingTarget: { kind: 'skip' },
						}],
					},
				},
			};
			const registration = onboardingScenarioRegistry.register(scenario);
			let outcome: OnboardingOutcome;
			try {
				outcome = await onboardingService.runScenario(scenario.id, CancellationToken.None);
			} finally {
				registration.dispose();
			}
			if (outcome !== OnboardingOutcome.Completed) {
				return;
			}
		}

		await commandService.executeCommand(OPEN_WORKSPACE_IN_AGENTS_WINDOW_COMMAND_ID, { source: AgentsWindowOpenSource.Walkthrough });
	}
}
