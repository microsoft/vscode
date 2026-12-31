/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Controls whether Level Up with Copilot replaces the Copilot walkthrough and shows in the Copilot status dashboard.
 * An experiment controls its default, so every place where its value changes what users see logs the experiment trigger
 * first, in both arms.
 */
export const LEVEL_UP_ENABLED_SETTING_ID = 'chat.levelUp.enabled';

/**
 * Controls how Level Up with Copilot groups its topics, such as by level or by goal. An experiment controls its default,
 * so every place where its value changes what users see logs the experiment trigger first, in every arm.
 */
export const LEVEL_UP_GROUPING_SETTING_ID = 'chat.levelUp.grouping';

/** Opens the Level Up with Copilot editor. Takes an {@link ILevelUpOpenOptions} that says where it was opened from. */
export const OPEN_LEVEL_UP_COMMAND_ID = 'workbench.action.chat.openLevelUp';

/** The walkthrough of the Copilot extension that Level Up replaces when {@link LEVEL_UP_ENABLED_SETTING_ID} is on. */
export const COPILOT_WALKTHROUGH_ID = 'GitHub.copilot-chat#copilotWelcome';

/** Where Level Up was opened from. */
export const enum LevelUpOpenSource {
	/** The Get More Out of Copilot walkthrough, on the Welcome page or in Open Walkthrough. */
	Walkthrough = 'walkthrough',
	/** The row in the Copilot status dashboard. */
	StatusDashboard = 'statusDashboard',
	/** A request to open the Copilot walkthrough, such as the link in the help of chat, which opens Level Up instead. */
	CopilotWalkthrough = 'copilotWalkthrough',
	/** A caller that doesn't say, such as a keybinding. */
	Other = 'other',
}

/** The argument of the command that opens Level Up. */
export interface ILevelUpOpenOptions {
	readonly source?: LevelUpOpenSource;
}
