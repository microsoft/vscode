/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { equals } from '../../../../../base/common/arrays.js';
import { Disposable, DisposableMap } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { ChatAgentLocation } from '../../common/constants.js';
import { IActiveChatSession } from '../../common/sessionObserver/chatSessionObserver.js';
import { IChatWidget, IChatWidgetService } from '../chat.js';

/** The chat sessions this window shows, and whether its window and their inputs have focus. */
export class ChatSessionObserver extends Disposable {

	private _active: readonly IActiveChatSession[] = [];
	private readonly _onDidChangeActiveSessions = this._register(new Emitter<readonly IActiveChatSession[]>());
	readonly onDidChangeActiveSessions = this._onDidChangeActiveSessions.event;

	private readonly _widgets = this._register(new DisposableMap<IChatWidget>());

	constructor(
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IHostService private readonly hostService: IHostService,
	) {
		super();
		const watch = (w: IChatWidget) => {
			if (w.location === ChatAgentLocation.Chat && !this._widgets.has(w)) {
				this._widgets.set(w, Event.any<unknown>(w.onDidChangeViewModel, w.onDidShow, w.onDidHide, w.inputEditor.onDidFocusEditorText, w.inputEditor.onDidBlurEditorText)(() => this.update()));
			}
		};
		this.chatWidgetService.getAllWidgets().forEach(watch);
		this._register(this.chatWidgetService.onDidAddWidget(w => {
			watch(w);
			this.update();
		}));
		this._register(this.chatWidgetService.onDidRemoveWidget(w => {
			this._widgets.deleteAndDispose(w);
			this.update();
		}));
		this._register(this.chatWidgetService.onDidChangeFocusedWidget(() => this.update()));
		this._register(this.chatWidgetService.onDidChangeFocusedSession(() => this.update()));
		this._register(this.hostService.onDidChangeFocus(() => this.update()));
		this._register(this.hostService.onDidChangeActiveWindow(() => this.update()));
		this.update();
	}

	get activeSessions(): readonly IActiveChatSession[] {
		return this._active;
	}

	private update(): void {
		const last = this.chatWidgetService.lastFocusedWidget;
		const bySession = new ResourceMap<IActiveChatSession>();
		for (const w of this._widgets.keys()) {
			const resource = w.viewModel?.sessionResource;
			// A hidden chat can stay in the DOM.
			if (!resource || !w.domNode.isConnected || !w.visible) {
				continue;
			}
			// Its own window's focus: the app keeps focus when it moves between the main and an auxiliary window.
			const focused = w.domNode.ownerDocument.hasFocus();
			// Two widgets can show one session: it is focused if either is.
			const other = bySession.get(resource);
			bySession.set(resource, {
				resource,
				windowFocused: (focused && w === last) || !!other?.windowFocused,
				inputFocused: (focused && w.inputEditor.hasTextFocus()) || !!other?.inputFocused,
			});
		}
		const active = [...bySession.values()].sort((a, b) => Number(b.windowFocused) - Number(a.windowFocused));
		if (!equals(active, this._active, (a, b) => isEqual(a.resource, b.resource) && a.windowFocused === b.windowFocused && a.inputFocused === b.inputFocused)) {
			this._active = active;
			this._onDidChangeActiveSessions.fire(active);
		}
	}
}
