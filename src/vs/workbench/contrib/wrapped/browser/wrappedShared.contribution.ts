/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AccessibleViewType } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { IWrappedHistoryService, WrappedHistory } from './wrappedHistory.js';
import { WrappedUsageTracker } from './wrappedUsage.js';
import { WrappedFocused, getFocusedWrappedView } from './wrappedView.js';

// Registrations shared by every window that hosts VS Code Wrapped.

registerSingleton(IWrappedHistoryService, WrappedHistory, InstantiationType.Delayed);
registerWorkbenchContribution2(WrappedUsageTracker.ID, WrappedUsageTracker, WorkbenchPhase.Eventually);

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		name: `wrapped-${type}`,
		type,
		priority: 130,
		when: WrappedFocused,
		getProvider: () => getFocusedWrappedView()?.createAccessibleProvider(type),
	});
}
