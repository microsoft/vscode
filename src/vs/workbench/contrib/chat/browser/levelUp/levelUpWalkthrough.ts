/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { logSettingExperimentTrigger } from '../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { COPILOT_WALKTHROUGH_ID, ILevelUpOpenOptions, LEVEL_UP_ENABLED_SETTING_ID, LevelUpOpenSource, OPEN_LEVEL_UP_COMMAND_ID } from '../../common/levelUp/levelUpEntryPoints.js';

/**
 * Logs the trigger of the experiment that decides whether Level Up replaces the Copilot walkthrough, wherever walkthroughs
 * are listed, because the lists differ between the arms. Log it before listing them, in every arm.
 */
export function logLevelUpWalkthroughTrigger(telemetryService: ITelemetryService): void {
	logSettingExperimentTrigger(telemetryService, LEVEL_UP_ENABLED_SETTING_ID);
}

/**
 * Opens Level Up instead of the Copilot walkthrough when it is enabled, for every request to open that walkthrough, such as
 * the link in the help of chat. An experiment decides whether it is enabled, so this logs the experiment trigger first, in
 * every arm.
 *
 * @returns Whether Level Up opens, in which case the walkthrough must not.
 */
export function openLevelUpInsteadOfWalkthrough(accessor: ServicesAccessor, walkthroughId: string): boolean {
	if (walkthroughId !== COPILOT_WALKTHROUGH_ID) {
		return false;
	}
	logLevelUpWalkthroughTrigger(accessor.get(ITelemetryService));
	if (!accessor.get(IConfigurationService).getValue<boolean>(LEVEL_UP_ENABLED_SETTING_ID) || !accessor.get(IContextKeyService).contextMatchesRules(ChatContextKeys.enabled)) {
		return false;
	}
	accessor.get(ICommandService).executeCommand(OPEN_LEVEL_UP_COMMAND_ID, { source: LevelUpOpenSource.CopilotWalkthrough } satisfies ILevelUpOpenOptions).catch(onUnexpectedError);
	return true;
}
