/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { localize } from '../../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { AICustomizationManagementSection } from '../../common/aiCustomizationWorkspaceService.js';
import { isCopilotCliSessionType } from '../agentSessions/agentHost/agentHostToolSetEnablementService.js';
import { ActionsNeededWidget } from './actionsNeededWidget.js';
import { aiCustomizationManagementSectionRegistry } from './aiCustomizationManagementSectionRegistry.js';
import { getPluginUpdatesSectionBadge, IPluginUpdatesService, PluginUpdatesService } from './pluginUpdatesService.js';

registerSingleton(IPluginUpdatesService, PluginUpdatesService, InstantiationType.Delayed);

aiCustomizationManagementSectionRegistry.register({
	id: AICustomizationManagementSection.ActionsNeeded,
	label: localize('actionsNeeded.sectionLabel', "Actions Needed"),
	icon: Codicon.bellDot,
	description: localize('actionsNeeded.sectionDescription', "Review items that need your attention, such as plugin updates."),
	separatorBefore: true,
	initializeOnEditorOpen: true,
	supportsHarness: isCopilotCliSessionType,
	create: (instantiationService, container) => instantiationService.createInstance(ActionsNeededWidget, container),
});

aiCustomizationManagementSectionRegistry.registerBadge(AICustomizationManagementSection.ActionsNeeded, getPluginUpdatesSectionBadge, isCopilotCliSessionType);
