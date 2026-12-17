/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import { IChatWidget, IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { PromptTimelineWidgetContrib } from '../../../../workbench/contrib/chat/browser/promptTimeline/promptTimelineWidgetContrib.js';
import { ILayoutEdgeTabsService } from '../../../browser/layoutEdgeTabsService.js';

/** Keeps the layout edge tabs clear of the turn switchers that the prompt timeline shows at the left edge of the chats. */
export class PromptTimelineLayoutEdgeTabsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.promptTimelineLayoutEdgeTabs';

	private readonly widgets = this._register(new DisposableMap<IChatWidget>());

	constructor(
		@IChatWidgetService chatWidgetService: IChatWidgetService,
		@ILayoutEdgeTabsService private readonly layoutEdgeTabsService: ILayoutEdgeTabsService,
	) {
		super();

		for (const widget of chatWidgetService.getAllWidgets()) {
			this.add(widget);
		}
		this._register(chatWidgetService.onDidAddWidget(widget => this.add(widget)));
		this._register(chatWidgetService.onDidRemoveWidget(widget => this.widgets.deleteAndDispose(widget)));
	}

	private add(widget: IChatWidget): void {
		const timeline = widget.getContrib<PromptTimelineWidgetContrib>(PromptTimelineWidgetContrib.ID);
		if (!timeline) {
			return;
		}
		this.widgets.set(widget, autorun(reader => {
			const handle = timeline.gutterHandle.read(reader);
			if (handle) {
				reader.store.add(this.layoutEdgeTabsService.keepClearOf(handle));
			}
		}));
	}
}
