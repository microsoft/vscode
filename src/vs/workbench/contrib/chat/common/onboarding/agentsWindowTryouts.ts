/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Tryouts that show a feature of the Agents window with its Get Started tour. */
export const AgentsWindowTryout = {
	Automations: 'agents.automations',
} as const;

/** Starts the Get Started tour of an item of the Agents window's checklist. Its argument is the item. */
export const SHOW_AGENTS_GET_STARTED_TOUR_COMMAND_ID = 'sessions.getStarted.showMe';

/** Items of the Agents window's Get Started checklist that a tryout can show. */
export const AgentsWindowGetStartedTour = {
	Automation: 'automation',
} as const;
