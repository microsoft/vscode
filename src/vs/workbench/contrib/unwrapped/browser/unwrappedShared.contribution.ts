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
import { legacyUnwrappedEnabledSetting, UnwrappedEnabled, unwrappedEnabledSetting } from '../common/unwrappedConfiguration.js';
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
