/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AccessibleViewType } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ConfigurationKeyValuePairs, ConfigurationMigration, Extensions as WorkbenchConfigurationExtensions, IConfigurationMigrationRegistry, workbenchConfigurationNodeBase } from '../../../common/configuration.js';
import { WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { AccessibilityVerbositySettingId } from '../../accessibility/browser/accessibilityConfiguration.js';
import { defaultUnwrappedExperience, legacyUnwrappedEnabledSetting, UnwrappedEnabled, unwrappedEnabledSetting, unwrappedExperienceIds, unwrappedExperienceSetting } from '../common/unwrappedConfiguration.js';
import { IUnwrappedHistoryService, UnwrappedHistory } from './unwrappedHistory.js';
import { UnwrappedUsageTracker } from './unwrappedUsage.js';
import { UnwrappedFocused, getFocusedUnwrappedView } from './unwrappedView.js';

// Registrations shared by every window that hosts VS Code Unwrapped.

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	...workbenchConfigurationNodeBase,
	properties: {
		[unwrappedEnabledSetting]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			description: localize('workbench.unwrapped.enabled', "Controls whether VS Code Unwrapped is available. Turning this off hides Unwrapped and stops it from tracking editor and extension usage. It does not delete existing history."),
		},
		[unwrappedExperienceSetting]: {
			type: 'string',
			enum: [...unwrappedExperienceIds],
			enumItemLabels: [
				localize('workbench.unwrapped.experience.fireworks', "Fireworks"),
				localize('workbench.unwrapped.experience.skyline', "Skyline"),
				localize('workbench.unwrapped.experience.mixtape', "Mixtape"),
				localize('workbench.unwrapped.experience.arcade', "Arcade"),
				localize('workbench.unwrapped.experience.crowd', "Cursor Crowd"),
				localize('workbench.unwrapped.experience.story', "Story"),
			],
			enumDescriptions: [
				localize('workbench.unwrapped.experience.fireworksDescription', "Every number launches from a cursor and bursts into sparks of code in your top language. Click anywhere to launch another."),
				localize('workbench.unwrapped.experience.skylineDescription', "Your year as a city, one tower for every day. Fly over it, turn it and point at any day."),
				localize('workbench.unwrapped.experience.mixtapeDescription', "Your year as a song. Press Play to hear it while the editor plays along."),
				localize('workbench.unwrapped.experience.arcadeDescription', "Play your year: steer through every day you showed up and set a high score."),
				localize('workbench.unwrapped.experience.crowdDescription', "One cursor for every day you showed up. They follow you, type your numbers together and cheer."),
				localize('workbench.unwrapped.experience.storyDescription', "A story, one page per chapter, told by VS Code features."),
			],
			default: defaultUnwrappedExperience,
			tags: ['experimental'],
			scope: ConfigurationScope.APPLICATION,
			description: localize('workbench.unwrapped.experience', "Controls how VS Code Unwrapped celebrates your year."),
		},
		[legacyUnwrappedEnabledSetting]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			deprecationMessage: localize('workbench.unwrapped.enabled.legacy', "Use the {0} setting instead.", unwrappedEnabledSetting),
		},
	},
});

Registry.as<IConfigurationMigrationRegistry>(WorkbenchConfigurationExtensions.ConfigurationMigration).registerConfigurationMigrations([
	[legacyUnwrappedEnabledSetting, unwrappedEnabledSetting],
	['accessibility.verbosity.sessionsWrapped', AccessibilityVerbositySettingId.SessionsUnwrapped],
].map(([key, replacement]): ConfigurationMigration => ({
	key,
	includeApplication: key === legacyUnwrappedEnabledSetting,
	migrateFn: (value, valueAccessor) => {
		const updates: ConfigurationKeyValuePairs = [];
		if (typeof value === 'boolean' && valueAccessor(replacement) === undefined) {
			updates.push([replacement, { value }]);
		}
		updates.push([key, { value: undefined }]);
		return updates;
	},
})));

registerSingleton(IUnwrappedHistoryService, UnwrappedHistory, InstantiationType.Delayed);
registerWorkbenchContribution2(UnwrappedUsageTracker.ID, UnwrappedUsageTracker, WorkbenchPhase.Eventually);

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		name: `unwrapped-${type}`,
		type,
		priority: 130,
		when: ContextKeyExpr.and(UnwrappedEnabled, UnwrappedFocused),
		getProvider: () => getFocusedUnwrappedView()?.createAccessibleProvider(type),
	});
}
