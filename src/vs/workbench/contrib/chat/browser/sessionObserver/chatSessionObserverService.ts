/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { ChatAgentLocation } from '../../common/constants.js';
import { IActiveChatSession, IChatSessionObserverService } from '../../common/sessionObserver/chatSessionObserver.js';
import { IChatWidgetService } from '../chat.js';

export class ChatSessionObserverService extends Disposable implements IChatSessionObserverService {
	declare readonly _serviceBrand: undefined;

	private _active: readonly IActiveChatSession[] = [];
	private readonly _onDidChangeActiveSessions = this._register(new Emitter<readonly IActiveChatSession[]>());
	readonly onDidChangeActiveSessions = this._onDidChangeActiveSessions.event;
	private readonly widgetListeners = this._register(new DisposableStore());

	constructor(
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IHostService private readonly hostService: IHostService,
	) {
		super();
		this._register(this.chatWidgetService.onDidAddWidget(() => this.updateActive()));
		this._register(this.chatWidgetService.onDidChangeFocusedWidget(() => this.updateActive()));
		this._register(this.chatWidgetService.onDidChangeFocusedSession(() => this.updateActive()));
		this._register(this.hostService.onDidChangeFocus(() => this.updateActive()));
		this.updateActive();
	}

	get activeSessions(): readonly IActiveChatSession[] {
		return this._active;
	}

	private updateActive(): void {
		this.widgetListeners.clear();
		const focused = this.hostService.hasFocus;
		const last = this.chatWidgetService.lastFocusedWidget;
		const bySession = new ResourceMap<IActiveChatSession>();
		const widgets = [...this.chatWidgetService.getAllWidgets()].filter(w => w.location === ChatAgentLocation.Chat);
		for (const w of widgets) {
			this.widgetListeners.add(w.onDidChangeViewModel(() => this.updateActive()));
			this.widgetListeners.add(w.onDidShow(() => this.updateActive()));
			this.widgetListeners.add(w.onDidHide(() => this.updateActive()));
			this.widgetListeners.add(w.inputEditor.onDidFocusEditorText(() => this.updateActive()));
			this.widgetListeners.add(w.inputEditor.onDidBlurEditorText(() => this.updateActive()));
			const resource = w.viewModel?.sessionResource;
			// A hidden chat can stay in the DOM.
			if (!resource || !w.domNode.isConnected || !w.visible) {
				continue;
			}
			// Two widgets can show one session: it is focused if either is.
			const other = bySession.get(resource);
			bySession.set(resource, {
				resource,
				windowFocused: (focused && w === last) || !!other?.windowFocused,
				inputFocused: (focused && w.inputEditor.hasTextFocus()) || !!other?.inputFocused,
			});
		}
		const out = [...bySession.values()];
		out.sort((a, b) => Number(b.windowFocused) - Number(a.windowFocused));
		if (JSON.stringify(out) !== JSON.stringify(this._active)) {
			this._active = out;
			this._onDidChangeActiveSessions.fire(out);
		}
	}
}
