/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableMap, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { FocusMode } from '../../../../../platform/native/common/native.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IChatService } from '../../common/chatService/chatService.js';
import { ChatConfiguration, ChatNotificationMode } from '../../common/constants.js';
import { IChatSessionAttention, IChatSessionAttentionService, IChatSessionNotification } from '../../common/sessionObserver/chatSessionObserver.js';
import { IChatWidgetService } from '../chat.js';

export class ChatSessionAttentionService extends Disposable implements IChatSessionAttentionService {
	declare readonly _serviceBrand: undefined;

	private readonly toasts = this._register(new DisposableMap<string>());
	private sessionOpener: ((session: URI) => Promise<void>) | undefined;
	private readonly attention = new ResourceMap<IChatSessionAttention>();
	private readonly _onDidChangeAttention = this._register(new Emitter<URI>());
	readonly onDidChangeAttention = this._onDidChangeAttention.event;

	constructor(
		@IHostService private readonly hostService: IHostService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IChatService private readonly chatService: IChatService,
	) {
		super();
	}

	setAttention(session: URI, attention: IChatSessionAttention | undefined): void {
		if (attention) {
			this.attention.set(session, attention);
		} else if (!this.attention.delete(session)) {
			return;
		}
		this._onDidChangeAttention.fire(session);
	}

	getAttention(...resources: (URI | undefined)[]): IChatSessionAttention | undefined {
		for (const resource of resources) {
			const attention = resource && this.attention.get(resource);
			if (attention) {
				return attention;
			}
		}
		return undefined;
	}

	async notify(session: URI, notification: IChatSessionNotification): Promise<void> {
		const mode = this.configurationService.getValue<ChatNotificationMode>(ChatConfiguration.NotifyWindowOnConfirmation);
		const widget = this.chatWidgetService.getWidgetBySessionResource(session);
		const targetWindow = widget ? dom.getWindow(widget.domNode) : mainWindow;
		const isFocused = targetWindow.document.hasFocus();
		if (mode === ChatNotificationMode.Off || (mode !== ChatNotificationMode.Always && isFocused)) {
			return;
		}

		const key = session.toString();
		this.toasts.deleteAndDispose(key);
		const cts = new CancellationTokenSource();
		this.toasts.set(key, toDisposable(() => cts.dispose(true)));
		if (!isFocused) {
			await this.hostService.focus(targetWindow, { mode: FocusMode.Notify });
		}
		const title = this.chatService.getSession(session)?.title;
		try {
			const result = await this.hostService.showToast({
				title: sanitize(title ? localize('chatSessionAttention.title', "Session: {0}", title) : localize('chatSessionAttention.untitled', "Untitled Session")),
				body: sanitize(notification.body),
				actions: [localize('chatSessionAttention.open', "Open Session")],
				dedupeKey: `chat-session:${session.toString()}:attention`,
			}, cts.token);
			if (result.clicked || typeof result.actionIndex === 'number') {
				await this.hostService.focus(targetWindow, { mode: FocusMode.Force });
				if (this.sessionOpener) {
					await this.sessionOpener(session);
				} else {
					const opened = await this.chatWidgetService.openSession(session);
					opened?.focusInput();
				}
			}
		} finally {
			if (!cts.token.isCancellationRequested) {
				this.toasts.deleteAndDispose(key);
			}
		}
	}

	registerSessionOpener(opener: (session: URI) => Promise<void>): IDisposable {
		this.sessionOpener = opener;
		return toDisposable(() => {
			if (this.sessionOpener === opener) {
				this.sessionOpener = undefined;
			}
		});
	}

	clear(): void {
		this.toasts.clearAndDisposeAll();
	}
}

/** As the chat notifiers do: backticks read badly in OS toasts. */
function sanitize(text: string): string {
	return text.replace(/`/g, '\'');
}
