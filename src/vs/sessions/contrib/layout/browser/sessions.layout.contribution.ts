/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { MobileLayoutController } from './mobileSessionLayoutController.js';
import { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { AgentWorkbenchLayout } from '../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { DesktopLayoutController } from './desktopLayoutController.js';
import { LayoutEdgeTabsWebviewPointerContribution } from './layoutEdgeTabsWebviewPointer.js';
import { LayoutTelemetryContribution } from './layoutTelemetry.js';
import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import product from '../../../../platform/product/common/product.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { SESSIONS_LAYOUT_SCOPE_SETTING } from '../../../common/chatLayout.js';
import { LEGACY_SESSION_TOOLBAR_SETTING, SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING, SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING, SESSION_ACTIVITY_BAR_SETTING, SESSIONS_FLOATING_DETAILS_SETTING, SESSIONS_DETAILS_POSITION_SETTING, DetailsPosition, SESSIONS_SIDE_CHATS_IN_SIDE_PANE_SETTING, SESSIONS_SPLIT_SIZING_SETTING, SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING, SESSIONS_LAYOUT_EDGE_TABS_SETTING, toSessionsListAutoHide } from '../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ConfigurationKeyValuePairs, Extensions as WorkbenchConfigurationExtensions, IConfigurationMigrationRegistry } from '../../../../workbench/common/configuration.js';
import { ISessionEditorWorkingSetService, SessionEditorWorkingSetService } from '../common/sessionEditorWorkingSet.js';

registerSingleton(ISessionEditorWorkingSetService, SessionEditorWorkingSetService, InstantiationType.Delayed);

export class SessionsLayoutContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsLayoutContribution';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IAgentWorkbenchLayoutService layoutService: IAgentWorkbenchLayoutService,
	) {
		super();

		if (layoutService.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop) {
			this._register(instantiationService.createInstance(DesktopLayoutController));
			return;
		}

		this._register(instantiationService.createInstance(MobileLayoutController));
	}
}

registerWorkbenchContribution2(SessionsLayoutContribution.ID, SessionsLayoutContribution, WorkbenchPhase.BlockRestore);

export class SessionsSidePaneLayoutContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.sessionsSidePaneLayout';

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IAgentWorkbenchLayoutService layoutService: IAgentWorkbenchLayoutService,
	) {
		super();
		if (layoutService.agentWorkbenchLayout !== AgentWorkbenchLayout.Desktop) {
			return;
		}

		const update = () => {
			const position = configurationService.getValue<DetailsPosition>(SESSIONS_DETAILS_POSITION_SETTING);
			layoutService.setDetailsPosition(position === 'left' || position === 'top' || position === 'bottom' ? position : 'right');
			layoutService.setAuxiliaryBarFloating(configurationService.getValue(SESSIONS_FLOATING_DETAILS_SETTING) === true);
			layoutService.setAutoHideSessionsList(toSessionsListAutoHide(configurationService.getValue(SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING)));
		};
		update();
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(SESSIONS_DETAILS_POSITION_SETTING) || event.affectsConfiguration(SESSIONS_FLOATING_DETAILS_SETTING) || event.affectsConfiguration(SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING)) {
				update();
			}
		}));
	}
}

registerWorkbenchContribution2(SessionsSidePaneLayoutContribution.ID, SessionsSidePaneLayoutContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(LayoutEdgeTabsWebviewPointerContribution.ID, LayoutEdgeTabsWebviewPointerContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(LayoutTelemetryContribution.ID, LayoutTelemetryContribution, WorkbenchPhase.AfterRestored);

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	id: 'sessions',
	title: localize('sessionsConfigurationTitle', "Sessions"),
	properties: {
		[SESSIONS_DETAILS_POSITION_SETTING]: {
			type: 'string',
			enum: ['right', 'left', 'top', 'bottom'],
			enumDescriptions: [
				localize('detailsPosition.right', "Show details to the right of the editor content inside the side panel."),
				localize('detailsPosition.left', "Show details to the left of the editor content inside the side panel."),
				localize('detailsPosition.top', "Show details above the editor content inside the side panel."),
				localize('detailsPosition.bottom', "Show details below the editor content inside the side panel."),
			],
			default: 'right',
			scope: ConfigurationScope.WINDOW,
			tags: ['experimental'],
			description: localize('detailsPosition.description', "Controls where Files, Changes, and other details appear relative to editor content inside the desktop Agents side panel. Does not move the side panel relative to chat. Floating details ignore this position. Changes apply immediately."),
		},
		[SESSIONS_FLOATING_DETAILS_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.WINDOW,
			tags: ['experimental'],
			description: localize('floatingDetails.description', "Show file trees and other details as a compact floating widget instead of reserving editor space in the desktop Agents window. Hover or focus the widget to preview details, and activate its control to pin it open. Toggle Details shows or hides the widget."),
		},
		[SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING]: {
			type: 'string',
			enum: ['never', 'adaptive', 'always'],
			enumDescriptions: [
				localize('sidePaneAutoHideSessionsList.never', "Opening the side panel and showing the Sessions list leave each other alone."),
				localize('sidePaneAutoHideSessionsList.adaptive', "Opening the side panel hides the Sessions list only where the chat or the side panel's editor would otherwise be too narrow. Showing the Sessions list narrows the side panel where the chat needs the width, or closes it where that is not enough."),
				localize('sidePaneAutoHideSessionsList.always', "Opening the side panel hides the Sessions list, and showing the Sessions list closes the side panel."),
			],
			default: 'never',
			scope: ConfigurationScope.WINDOW,
			tags: ['experimental'],
			description: localize('sidePaneAutoHideSessionsList.description', "Controls whether opening the side panel of the desktop Agents window, for example to view Changes, hides the Sessions list and gives the side panel most of the width, keeping the chat readable. Resizing the side panel while it is sized this way is remembered for the next time. The Sessions list shows again when the side panel closes. Likewise, showing the Sessions list makes room by narrowing or closing the side panel, and hiding it again widens or reopens the side panel."),
		},
		[SESSIONS_LAYOUT_EDGE_TABS_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.WINDOW,
			tags: ['experimental'],
			markdownDescription: localize('layoutEdgeTabs.description', "Controls whether the desktop Agents window shows tabs on the boundaries of the chat that hide and show the Sessions list and the side panel, and swap the widths of the chat and the side panel. A tab shows while the pointer rests near the sash of its boundary or near the tab, after the delay of {0}. The same actions are available as commands.", '`#workbench.sash.hoverDelay#`'),
		},
		[SESSIONS_SPLIT_SIZING_SETTING]: {
			type: 'string',
			enum: ['split', 'distribute'],
			enumDescriptions: [
				localize('sessionsSplitSizing.split', "A new pane takes half of the pane it opens next to, and closing a pane gives its space to a neighbor."),
				localize('sessionsSplitSizing.distribute', "Opening, moving or closing a pane gives all panes in its row or column equal sizes."),
			],
			default: 'split',
			scope: ConfigurationScope.WINDOW,
			markdownDescription: localize('sessionsSplitSizing.description', "Controls how the session panes shown side by side in the Agents window are sized when a pane opens, moves or closes. Saved layouts keep their sizes. To give the current panes equal sizes once, run **Reset Session Sizes**."),
		},
		[SESSIONS_SIDE_CHATS_IN_SIDE_PANE_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.WINDOW,
			tags: ['experimental'],
			experiment: { mode: 'startup' },
			markdownDescription: localize('sideChatsInSidePane.description', "Controls whether side chats, such as those started with `/btw`, open as tabs of the side panel in the desktop Agents window. When enabled, side chats are not shown as chat tabs beside their source chat or as nested chats in the Sessions list."),
		},
		[SESSIONS_LAYOUT_SCOPE_SETTING]: {
			type: 'string',
			enum: ['session-shared', 'chat-shared', 'chat'],
			enumDescriptions: [
				localize('sessionsLayoutScope.sessionShared', "Keep editors and selected panel views separate for each session, with shared Editor, Details, and bottom-panel visibility across existing workspace sessions."),
				localize('sessionsLayoutScope.chatShared', "Keep editors and selected panel views separate for each chat, with shared Editor, Details, and bottom-panel visibility across existing workspace chats."),
				localize('sessionsLayoutScope.chat', "Keep editors, Editor and Details composition, bottom-panel visibility, and selected panel views separate for each chat."),
			],
			default: 'chat',
			scope: ConfigurationScope.WINDOW,
			tags: ['experimental'],
			experiment: { mode: 'startup' },
			description: localize('sessionsLayoutScope.description', "Choose whether layout state belongs to each session or each chat in non-phone Agents windows. Pane sizes remain shared. Terminal behavior is unchanged in all modes. Changes take effect after manually reloading the window."),
		},
		[SESSION_ACTIVITY_BAR_SETTING]: {
			type: 'boolean',
			default: true,
			experiment: { mode: 'auto' },
			description: localize('sessions.showSessionActivityBar', "Controls whether the Session Activity Bar is shown at the right edge of the active chat in the Agents window. It opens the Changes, Files, Browser, and Canvas tabs."),
		},
		[SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING]: {
			type: 'boolean',
			default: false,
			markdownDescription: localize('sessions.sessionActivityBar.showLayoutActions', "Controls whether the Session Activity Bar shows the Toggle Side Panel and Toggle Panel actions in place of their title bar buttons. Only applies when {0} is enabled.", '`#sessions.showSessionActivityBar#`'),
		},
		[SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING]: {
			type: 'boolean',
			default: product.quality !== 'stable',
			tags: ['experimental'],
			experiment: { mode: 'startup' },
			markdownDescription: localize('sessions.sessionActivityBar.fixedColumn', "Controls whether the Session Activity Bar shows in a column of its own at the right edge of the Agents window, beside the side pane, rather than beside the active chat. Only applies when {0} is enabled.", '`#sessions.showSessionActivityBar#`'),
		},
	},
});

Registry.as<IConfigurationMigrationRegistry>(WorkbenchConfigurationExtensions.ConfigurationMigration).registerConfigurationMigrations([{
	key: LEGACY_SESSION_TOOLBAR_SETTING,
	migrateFn: (value, accessor) => {
		const pairs: ConfigurationKeyValuePairs = [[LEGACY_SESSION_TOOLBAR_SETTING, { value: undefined }]];
		if (accessor(SESSION_ACTIVITY_BAR_SETTING) === undefined) {
			pairs.push([SESSION_ACTIVITY_BAR_SETTING, { value }]);
		}
		return pairs;
	},
}, {
	// The setting was a boolean, where `true` hid the Sessions list whenever the side pane opened.
	key: SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING,
	migrateFn: value => typeof value === 'boolean' ? [[SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING, { value: toSessionsListAutoHide(value) }]] : [],
}]);
