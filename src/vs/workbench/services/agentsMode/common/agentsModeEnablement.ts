/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { ConfigurationScope, IConfigurationNode } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IWorkbenchEnvironmentService } from '../../environment/common/environmentService.js';

/**
 * Setting that puts every local editor window in Agents mode. Changing it enters
 * or leaves the mode in every open window, without a reload.
 */
export const AGENT_FIRST_ENABLED_SETTING = 'workbench.agentFirst.enabled';

/**
 * Declares {@link AGENT_FIRST_ENABLED_SETTING}. Registered only by desktop editor
 * windows, before they read it at startup.
 */
export const agentsModeEnabledConfiguration: IConfigurationNode = {
	id: 'workbench',
	title: localize('workbenchConfigurationTitle', "Workbench"),
	properties: {
		[AGENT_FIRST_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['preview'],
			experiment: { mode: 'startup' },
			title: localize('agentFirst.title', "Agent First"),
			description: localize('agentFirst.enabled', "Controls whether the workbench is organised around agent sessions: each window shows the workspace of the session open in its chat, and the Chat view lists your sessions. Not available while AI features are disabled."),
		}
	}
};

/**
 * Whether a window can switch into Agents mode: only local editor windows that have a
 * backup folder. They can, whatever {@link AGENT_FIRST_ENABLED_SETTING}, so that they
 * follow the setting as it changes.
 */
export function supportsAgentsMode(
	environmentService: Pick<IWorkbenchEnvironmentService, 'remoteAuthority' | 'isExtensionDevelopment' | 'isSessionsWindow'>,
	hasBackupPath: boolean,
): boolean {
	return !environmentService.remoteAuthority
		&& !environmentService.isExtensionDevelopment
		&& !environmentService.isSessionsWindow
		&& hasBackupPath;
}
