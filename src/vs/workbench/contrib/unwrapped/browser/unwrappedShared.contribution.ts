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
import { legacyUnwrappedEnabledSettings, UnwrappedEnabled, unwrappedEnabledSetting, unwrappedImmersiveSetting, unwrappedLayouts, unwrappedLayoutSetting } from '../common/unwrappedConfiguration.js';
import { IUnwrappedHistoryService, UnwrappedHistory } from './unwrappedHistory.js';
import { UnwrappedUsageTracker } from './unwrappedUsage.js';
import { UnwrappedFocused, getFocusedUnwrappedView } from './unwrappedView.js';

// Registrations shared by every window that hosts VS Code Reflections.

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	...workbenchConfigurationNodeBase,
	properties: {
		[unwrappedEnabledSetting]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			description: localize('workbench.reflections.enabled', "Controls whether VS Code Reflections is available. Turning this off hides Reflections and stops it from tracking editor and extension usage. It does not delete existing history."),
		},
		[unwrappedImmersiveSetting]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			description: localize('workbench.reflections.immersive', "Shows VS Code Reflections as an immersive experience that fills the editor, opened from Chat with a mirage. This is an early prototype."),
		},
		[unwrappedLayoutSetting]: {
			type: 'string',
			enum: [...unwrappedLayouts],
			enumDescriptions: [
				localize('workbench.reflections.layout.today', "The words sit at the top of each page, with a note from the team at the bottom."),
				localize('workbench.reflections.layout.waterline', "The words stand on the water and the lake reflects them. Notes from the team get their own page."),
				localize('workbench.reflections.layout.postcard', "The picture fills the page and the words are its caption, on the water. Notes from the team get their own page."),
				localize('workbench.reflections.layout.composed', "Each page puts its words inside its picture. Notes from the team get their own page."),
			],
			default: 'composed',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			description: localize('workbench.reflections.layout', "Controls where the words sit on each page of the immersive VS Code Reflections. This is an early prototype."),
		},
		...Object.fromEntries(legacyUnwrappedEnabledSettings.map(setting => [setting, {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			deprecationMessage: localize('workbench.reflections.enabled.legacy', "Use the {0} setting instead.", unwrappedEnabledSetting),
		}])),
	},
});

Registry.as<IConfigurationMigrationRegistry>(WorkbenchConfigurationExtensions.ConfigurationMigration).registerConfigurationMigrations([
	...legacyUnwrappedEnabledSettings.map(setting => [setting, unwrappedEnabledSetting]),
	...['accessibility.verbosity.sessionsUnwrapped', 'accessibility.verbosity.sessionsWrapped'].map(setting => [setting, AccessibilityVerbositySettingId.SessionsUnwrapped]),
].map(([key, replacement]): ConfigurationMigration => ({
	key,
	includeApplication: (legacyUnwrappedEnabledSettings as readonly string[]).includes(key),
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
