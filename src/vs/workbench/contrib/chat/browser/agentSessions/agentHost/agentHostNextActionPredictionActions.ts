/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IChatWidgetService } from '../../chat.js';
import { agentHostNextActionPredictionRegistry } from './agentHostNextActionPredictionRegistry.js';

// The 0.6.7 extension's commands that map onto the runtime (CLIENTS.md 6.11): "Check This Session Now" asks the
// runtime to `suggest`; "Set Intention" and "Open Settings" open the settings that write the runtime's options.

const category = localize2('nextActionPrediction.category', "Next Action Prediction");
const shownWhenEnabled = ContextKeyExpr.equals('config.chat.nextActionPrediction.enabled', true);

export type NextActionPredictionCheckNowResult = 'requested' | 'noSession' | 'notServed';

/** Asks the runtime for a suggestion for the session `resource` shows now, as 0.6.7's manual trigger did. */
export function checkNextActionPredictionNow(resource: URI | undefined): NextActionPredictionCheckNowResult {
	if (!resource) {
		return 'noSession';
	}
	const binding = agentHostNextActionPredictionRegistry.forResource(resource);
	if (!binding?.connection.nextActionPrediction || !agentHostNextActionPredictionRegistry.isServed(resource)) {
		return 'notServed';
	}
	void binding.connection.nextActionPrediction.suggest(URI.parse(binding.chat), {}).catch(() => undefined);
	return 'requested';
}

registerAction2(class CheckNextActionPredictionNowAction extends Action2 {
	constructor() {
		super({
			id: 'chat.nextActionPrediction.checkNow',
			title: localize2('nextActionPrediction.checkNow', "Check This Session Now"),
			category,
			f1: true,
			precondition: shownWhenEnabled,
		});
	}

	run(accessor: ServicesAccessor, resource?: URI): void {
		const target = URI.isUri(resource) ? resource : accessor.get(IChatWidgetService).lastFocusedWidget?.viewModel?.sessionResource;
		const result = checkNextActionPredictionNow(target);
		if (result !== 'requested') {
			accessor.get(INotificationService).info(result === 'noSession'
				? localize('nextActionPrediction.checkNow.noSession', "Next Action Prediction: open an agent session first.")
				: localize('nextActionPrediction.checkNow.notServed', "Next Action Prediction doesn't serve this session: it serves Copilot sessions in the agent host."));
		}
	}
});

registerAction2(class SetNextActionPredictionIntentionAction extends Action2 {
	constructor() {
		super({
			id: 'chat.nextActionPrediction.setIntention',
			title: localize2('nextActionPrediction.setIntention', "Set Intention"),
			category,
			f1: true,
			precondition: shownWhenEnabled,
		});
	}

	run(accessor: ServicesAccessor): Promise<unknown> {
		return accessor.get(ICommandService).executeCommand('workbench.action.openSettings', 'chat.nextActionPrediction.intention');
	}
});

registerAction2(class OpenNextActionPredictionSettingsAction extends Action2 {
	constructor() {
		super({
			id: 'chat.nextActionPrediction.openSettings',
			title: localize2('nextActionPrediction.openSettings', "Open Settings"),
			category,
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): Promise<unknown> {
		return accessor.get(ICommandService).executeCommand('workbench.action.openSettings', 'chat.nextActionPrediction');
	}
});
