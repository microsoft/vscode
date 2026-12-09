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
import { workbenchConfigurationNodeBase } from '../../../common/configuration.js';
import { WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { WrappedEnabled, wrappedEnabledSetting } from '../common/wrappedConfiguration.js';
import { IWrappedHistoryService, WrappedHistory } from './wrappedHistory.js';
import { WrappedUsageTracker } from './wrappedUsage.js';
import { WrappedFocused, getFocusedWrappedView } from './wrappedView.js';

// Registrations shared by every window that hosts VS Code Wrapped.

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	...workbenchConfigurationNodeBase,
	properties: {
		[wrappedEnabledSetting]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			description: localize('workbench.wrapped.enabled', "Controls whether VS Code Wrapped is available. Turning this off hides Wrapped and stops it from tracking editor and extension usage. It does not delete existing history."),
		},
	},
});

registerSingleton(IWrappedHistoryService, WrappedHistory, InstantiationType.Delayed);
registerWorkbenchContribution2(WrappedUsageTracker.ID, WrappedUsageTracker, WorkbenchPhase.Eventually);

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		name: `wrapped-${type}`,
		type,
		priority: 130,
		when: ContextKeyExpr.and(WrappedEnabled, WrappedFocused),
		getProvider: () => getFocusedWrappedView()?.createAccessibleProvider(type),
	});
}
