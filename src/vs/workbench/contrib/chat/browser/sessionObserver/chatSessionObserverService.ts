/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { ChatAgentLocation } from '../../common/constants.js';
import { ActiveChatSessionHost, IActiveChatSession, IChatSessionObserverService } from '../../common/sessionObserver/chatSessionObserver.js';
import { IChatWidget, IChatWidgetService, isIChatResourceViewContext, isIChatViewViewContext } from '../chat.js';

export class ChatSessionObserverService extends Disposable implements IChatSessionObserverService {
	declare readonly _serviceBrand: undefined;

	private _active: readonly IActiveChatSession[] = [];
	private readonly _onDidChangeActiveSessions = this._register(new Emitter<readonly IActiveChatSession[]>());
	readonly onDidChangeActiveSessions = this._onDidChangeActiveSessions.event;
	private readonly widgetListeners = this._register(new DisposableStore());

	constructor(
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IHostService private readonly hostService: IHostService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
	) {
		super();
		this._register(this.chatWidgetService.onDidAddWidget(() => this.updateActive()));
		this._register(this.chatWidgetService.onDidChangeFocusedWidget(() => this.updateActive()));
		this._register(this.chatWidgetService.onDidChangeFocusedSession(() => this.updateActive()));
		this._register(this.hostService.onDidChangeFocus(() => this.updateActive()));
		this.updateActive();
	}

	// ---- which session each surface shows ----

	get activeSessions(): readonly IActiveChatSession[] {
		return this._active;
	}

	private hostOf(widget: IChatWidget): ActiveChatSessionHost {
		if (this.environmentService.isSessionsWindow) {
			return 'agentsWindow';
		}
		const ctx = widget.viewContext;
		if (isIChatViewViewContext(ctx)) {
			return 'chatView';
		}
		if (isIChatResourceViewContext(ctx) && ctx.isQuickChat) {
			return 'quickChat';
		}
		return 'chatEditor';
	}

	private updateActive(): void {
		this.widgetListeners.clear();
		const focused = this.hostService.hasFocus;
		const last = this.chatWidgetService.lastFocusedWidget;
		const out: IActiveChatSession[] = [];
		const seen = new ResourceMap<boolean>();
		const widgets = [...this.chatWidgetService.getAllWidgets()].filter(w => w.location === ChatAgentLocation.Chat);
		for (const w of widgets) {
			this.widgetListeners.add(w.onDidChangeViewModel(() => this.updateActive()));
			this.widgetListeners.add(w.inputEditor.onDidFocusEditorText(() => this.updateActive()));
			this.widgetListeners.add(w.inputEditor.onDidBlurEditorText(() => this.updateActive()));
			const resource = w.viewModel?.sessionResource;
			if (!resource || seen.has(resource) || !w.domNode.isConnected) {
				continue;
			}
			seen.set(resource, true);
			out.push({ resource, host: this.hostOf(w), windowKind: this.environmentService.isSessionsWindow ? 'agents' : 'editor', windowFocused: focused && w === last, inputFocused: focused && w.inputEditor.hasTextFocus() });
		}
		// The last-focused surface first.
		out.sort((a, b) => Number(b.windowFocused) - Number(a.windowFocused));
		if (JSON.stringify(out) !== JSON.stringify(this._active)) {
			this._active = out;
			this._onDidChangeActiveSessions.fire(out);
		}
	}
}
