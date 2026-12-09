/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IBrowserElementSelectionOptions } from '../../../../platform/browserView/common/browserView.js';
import { IContextKey, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IChatWidget, IChatWidgetService } from '../../chat/browser/chat.js';
import { BrowserElementChat, toggleElementAddSelection, toggleElementCommentSelection, whenChatWidgetHasViewModel } from '../../browserView/electron-browser/features/browserElementChat.js';
import { ICanvasContextService } from '../common/canvas.js';
import { CanvasView } from './canvasView.js';

/** Whether the canvas of the editor has a page that can be used, which element commenting needs. */
export const CanvasPageLiveContext = new RawContextKey<boolean>('canvasPageLive', false, localize('canvas.pageLive', "Whether the canvas has a page that can be used"));

/**
 * Lets the user comment on the elements of the page of a canvas, as in the Integrated Browser. The
 * elements and their comments go to the chat input of the chat that owns the canvas.
 */
export class CanvasElementChat extends Disposable {

	constructor(
		private readonly view: CanvasView,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@ICanvasContextService private readonly canvasContextService: ICanvasContextService,
	) {
		super();
		const elementChat = this._register(instantiationService.createInstance(BrowserElementChat, {
			revealChatWidget: preserveFocus => this.revealOwnerChatWidget(preserveFocus),
		}));
		const pageLive: IContextKey<boolean> = CanvasPageLiveContext.bindTo(contextKeyService);
		this._register(autorun(reader => {
			const page = this.view.livePage.read(reader);
			pageLive.set(!!page);
			if (page) {
				elementChat.attach(page, reader.store);
			}
		}));
		this._register(toDisposable(() => pageLive.reset()));
	}

	/** Reveals the chat that owns the canvas of the view, which a comment on its page is about, not the chat that was focused last. */
	private async revealOwnerChatWidget(preserveFocus: boolean): Promise<IChatWidget | undefined> {
		const reference = this.view.input?.reference;
		const resource = reference && this.canvasContextService.getFrontendChatResource(reference);
		if (!resource) {
			return undefined;
		}
		let widget = this.chatWidgetService.getWidgetBySessionResource(resource);
		if (widget) {
			await this.chatWidgetService.reveal(widget, preserveFocus);
		} else {
			widget = await this.chatWidgetService.openSession(resource, undefined, { preserveFocus });
		}
		return widget && whenChatWidgetHasViewModel(widget);
	}

	/** Starts selecting an element of the page to add to the chat, or stops it when it is already selecting. */
	toggleAddElement(options?: IBrowserElementSelectionOptions): void {
		const page = this.view.livePage.get();
		if (page) {
			this.view.focus();
			toggleElementAddSelection(page, options);
		}
	}

	/** Starts commenting on the elements of the page, or stops it when it is already commenting. */
	toggleComments(options?: IBrowserElementSelectionOptions): void {
		const page = this.view.livePage.get();
		if (page) {
			this.view.focus();
			toggleElementCommentSelection(page, options);
		}
	}

	/** Stops selecting elements. */
	stopSelection(): void {
		void this.view.livePage.get()?.toggleElementSelection(false);
	}
}
