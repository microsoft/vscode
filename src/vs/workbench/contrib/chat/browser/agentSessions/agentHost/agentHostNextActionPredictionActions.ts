/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize2 } from '../../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { NextActionPredictionEnabledSettingId } from '../../../common/sessionObserver/chatSessionObserver.js';

const category = localize2('nextActionPrediction.category', "Next Action Prediction");

registerAction2(class OpenNextActionPredictionSettingsAction extends Action2 {
	constructor() {
		super({
			id: 'chat.nextActionPrediction.openSettings',
			title: localize2('nextActionPrediction.openSettings', "Open Settings"),
			category,
			precondition: ChatContextKeys.enabled,
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): Promise<unknown> {
		// Every Next Action Prediction setting is advanced, which the settings editor shows only under an advanced tag filter.
		return accessor.get(ICommandService).executeCommand('workbench.action.openSettings', `@tag:advanced @id:${NextActionPredictionEnabledSettingId},chat.nextActionPrediction.*`);
	}
});
