/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { derived, IObservable, observableFromEvent } from '../../../../base/common/observable.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IAgentsModeService } from '../../../services/agentsMode/common/agentsMode.js';
import { ChatConfiguration } from './constants.js';

/**
 * Whether a boolean setting of the sessions experience in editor windows is on: by its value, and always while the window is
 * in Agents mode, whatever its value.
 */
export function isOnInAgentsMode(setting: ChatConfiguration.EditorWindowEnableWorktree | ChatConfiguration.ChatViewSessionsListEnabled, configurationService: IConfigurationService, agentsModeService: IAgentsModeService): boolean {
	return configurationService.getValue<boolean>(setting) === true || agentsModeService.isActive;
}

/** {@link isOnInAgentsMode} as the setting and the window's mode change. */
export function observeOnInAgentsMode(setting: ChatConfiguration.EditorWindowEnableWorktree | ChatConfiguration.ChatViewSessionsListEnabled, configurationService: IConfigurationService, agentsModeService: IAgentsModeService): IObservable<boolean> {
	const value = observableConfigValue<boolean>(setting, false, configurationService);
	const agentsMode = observableFromEvent(agentsModeService.onDidChange, () => agentsModeService.isActive);
	return derived(reader => value.read(reader) === true || agentsMode.read(reader));
}
