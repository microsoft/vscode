/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import { IChatWidget, IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { PromptTimelineWidgetContrib } from '../../../../workbench/contrib/chat/browser/promptTimeline/promptTimelineWidgetContrib.js';
import { SESSIONS_LAYOUT_EDGE_TABS_SETTING } from '../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ILayoutEdgeTabsService } from '../../../browser/layoutEdgeTabsService.js';

/**
 * Keeps the layout edge tabs clear of the turn switchers that the prompt timeline shows at the left edge of the chats,
 * while the tabs are enabled.
 */
export class PromptTimelineLayoutEdgeTabsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.promptTimelineLayoutEdgeTabs';

	constructor(
		@IChatWidgetService chatWidgetService: IChatWidgetService,
		@ILayoutEdgeTabsService private readonly layoutEdgeTabsService: ILayoutEdgeTabsService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();

		const enabled = observableConfigValue<boolean>(SESSIONS_LAYOUT_EDGE_TABS_SETTING, false, configurationService);
		this._register(autorun(reader => {
			if (enabled.read(reader) !== true) {
				return;
			}
			const widgets = reader.store.add(new DisposableMap<IChatWidget>());
			for (const widget of chatWidgetService.getAllWidgets()) {
				this.add(widgets, widget);
			}
			reader.store.add(chatWidgetService.onDidAddWidget(widget => this.add(widgets, widget)));
			reader.store.add(chatWidgetService.onDidRemoveWidget(widget => widgets.deleteAndDispose(widget)));
		}));
	}

	private add(widgets: DisposableMap<IChatWidget>, widget: IChatWidget): void {
		const timeline = widget.getContrib<PromptTimelineWidgetContrib>(PromptTimelineWidgetContrib.ID);
		if (!timeline) {
			return;
		}
		widgets.set(widget, autorun(reader => {
			const handle = timeline.gutterHandle.read(reader);
			if (handle) {
				reader.store.add(this.layoutEdgeTabsService.keepClearOf(handle));
			}
		}));
	}
}
