/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { logUnconfiguredSettingExperimentTrigger } from '../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { LEVEL_UP_GROUPING_SETTING_ID } from './levelUpEntryPoints.js';

/** How Level Up groups its topics, which {@link LEVEL_UP_GROUPING_SETTING_ID} controls. */
export const enum LevelUpGrouping {
	/** By how advanced the techniques are, from beginner to advanced. */
	Level = 'level',
	/** By what the techniques help with, such as working in parallel or customizing the agent. */
	Goal = 'goal',
	/** In stages named for what they give you, from quick wins to working at scale. */
	Stage = 'stage',
}

export const LEVEL_UP_GROUPINGS: readonly LevelUpGrouping[] = [LevelUpGrouping.Level, LevelUpGrouping.Goal, LevelUpGrouping.Stage];

export const enum LevelUpLevel {
	Beginner = 'beginner',
	Intermediate = 'intermediate',
	Advanced = 'advanced',
}

export const enum LevelUpGoal {
	StayInControl = 'stayInControl',
	CustomizeAgent = 'customizeAgent',
	WorkInParallel = 'workInParallel',
	Automate = 'automate',
}

export const enum LevelUpStage {
	QuickWins = 'quickWins',
	MakeItYours = 'makeItYours',
	ScaleUp = 'scaleUp',
}

/** The group of a topic in each grouping. */
export interface ILevelUpTopicGroups {
	readonly level: LevelUpLevel;
	readonly goal: LevelUpGoal;
	readonly stage: LevelUpStage;
}

export interface ILevelUpGroup {
	/** The {@link LevelUpLevel}, {@link LevelUpGoal} or {@link LevelUpStage} of the group's topics. */
	readonly id: string;
	readonly label: string;
	/** Shown before the label when the groups are not {@link ILevelUpGroups.steps steps}. */
	readonly icon?: ThemeIcon;
}

/** The groups of a grouping, in order. */
export interface ILevelUpGroups {
	/** What the topics are about and how they are grouped, below the title of Level Up. */
	readonly description: string;
	/** Whether the groups are steps from first to last, like levels, which show how far along they are instead of an icon. */
	readonly steps: boolean;
	readonly groups: readonly ILevelUpGroup[];
}

export function getLevelUpGroups(grouping: LevelUpGrouping): ILevelUpGroups {
	switch (grouping) {
		case LevelUpGrouping.Level: return {
			description: localize('levelUp.level.description', "Techniques for working with agents, from beginner to advanced."),
			steps: true,
			groups: [
				{ id: LevelUpLevel.Beginner, label: localize('levelUp.beginner', "Beginner") },
				{ id: LevelUpLevel.Intermediate, label: localize('levelUp.intermediate', "Intermediate") },
				{ id: LevelUpLevel.Advanced, label: localize('levelUp.advanced', "Advanced") },
			],
		};
		case LevelUpGrouping.Goal: return {
			description: localize('levelUp.goal.description', "Techniques for working with agents, by what they help you do."),
			steps: false,
			groups: [
				{ id: LevelUpGoal.StayInControl, label: localize('levelUp.stayInControl', "Stay in Control"), icon: Codicon.compass },
				{ id: LevelUpGoal.CustomizeAgent, label: localize('levelUp.customizeAgent', "Customize Your Agent"), icon: Codicon.tools },
				{ id: LevelUpGoal.WorkInParallel, label: localize('levelUp.workInParallel', "Work in Parallel"), icon: Codicon.splitHorizontal },
				{ id: LevelUpGoal.Automate, label: localize('levelUp.automate', "Automate Your Work"), icon: Codicon.robot },
			],
		};
		case LevelUpGrouping.Stage: return {
			description: localize('levelUp.stage.description', "Techniques for working with agents, from quick wins to working at scale."),
			steps: true,
			groups: [
				{ id: LevelUpStage.QuickWins, label: localize('levelUp.quickWins', "Quick Wins") },
				{ id: LevelUpStage.MakeItYours, label: localize('levelUp.makeItYours', "Make It Yours") },
				{ id: LevelUpStage.ScaleUp, label: localize('levelUp.scaleUp', "Scale Up") },
			],
		};
	}
}

/** The ID of the group of a topic in a grouping. */
export function getLevelUpTopicGroup(topic: ILevelUpTopicGroups, grouping: LevelUpGrouping): string {
	switch (grouping) {
		case LevelUpGrouping.Level: return topic.level;
		case LevelUpGrouping.Goal: return topic.goal;
		case LevelUpGrouping.Stage: return topic.stage;
	}
}

/** The grouping that {@link LEVEL_UP_GROUPING_SETTING_ID} selects. Topics are grouped by level unless it names another grouping. */
export function getLevelUpGrouping(configurationService: IConfigurationService): LevelUpGrouping {
	const value = configurationService.getValue<unknown>(LEVEL_UP_GROUPING_SETTING_ID);
	return LEVEL_UP_GROUPINGS.find(grouping => grouping === value) ?? LevelUpGrouping.Level;
}

/**
 * The labels of the groups of Level Up, in order, for its card on the Welcome page. They differ between the arms of the
 * experiment that decides how the topics are grouped, so this logs its trigger first, in every arm.
 */
export function getLevelUpWalkthroughLevels(accessor: ServicesAccessor): readonly string[] {
	const configurationService = accessor.get(IConfigurationService);
	logUnconfiguredSettingExperimentTrigger(accessor.get(ITelemetryService), configurationService, LEVEL_UP_GROUPING_SETTING_ID);
	return getLevelUpGroups(getLevelUpGrouping(configurationService)).groups.map(group => group.label);
}
