/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatExtensionsContent.css';
import * as dom from '../../../../../../base/browser/dom.js';
import { WeakCachedFunction } from '../../../../../../base/common/cache.js';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ExtensionsList, getExtensions } from '../../../../extensions/browser/extensionsViewer.js';
import { IExtensionsWorkbenchService } from '../../../../extensions/common/extensions.js';
import { IChatExtensionsContent } from '../../../common/chatService/chatService.js';
import { IChatRendererContent } from '../../../common/model/chatViewModel.js';
import { ChatTreeItem, ChatViewId, IChatCodeBlockInfo } from '../../chat.js';
import { IChatContentPart } from './chatContentParts.js';
import { PagedModel } from '../../../../../../base/common/paging.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';

export class ChatExtensionsContentPart extends Disposable implements IChatContentPart {
	private static readonly mountedPartsPerRow = new WeakCachedFunction((_: Element) => ({ count: 0 }));

	public readonly domNode: HTMLElement;

	public get codeblocks(): IChatCodeBlockInfo[] {
		return [];
	}

	public get codeblocksPartId(): string | undefined {
		return undefined;
	}

	constructor(
		private readonly extensionsContent: IChatExtensionsContent,
		@IExtensionsWorkbenchService extensionsWorkbenchService: IExtensionsWorkbenchService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();

		this.domNode = dom.$('.chat-extensions-content-part');
		const loadingElement = dom.append(this.domNode, dom.$('.loading-extensions-element'));
		dom.append(loadingElement, dom.$(ThemeIcon.asCSSSelector(ThemeIcon.modify(Codicon.loadingCompact, 'spin'))), dom.$('span.loading-message', undefined, localize('chat.extensions.loading', 'Loading extensions...')));

		const extensionsList = dom.append(this.domNode, dom.$('.extensions-list'));
		const list = this._register(instantiationService.createInstance(ExtensionsList, extensionsList, ChatViewId, { alwaysConsumeMouseWheel: false }, { onFocus: Event.None, onBlur: Event.None, filters: {} }));

		// Cards can be staged off-DOM or detached without disposal, so count only mounted cards.
		const observer = dom.append(this.domNode, dom.$<dom.ConnectionObserverElement>('connection-observer'));
		observer.hidden = true;
		observer.onDidConnect = () => {
			const row = observer.closest('.interactive-item-container');
			if (!row) {
				return;
			}
			const parts = ChatExtensionsContentPart.mountedPartsPerRow.get(row);
			if (++parts.count === 1) {
				row.classList.add('has-chat-extensions');
			}
			observer.onDidDisconnect = () => {
				if (--parts.count === 0) {
					row.classList.remove('has-chat-extensions');
				}
				observer.onDidDisconnect = undefined;
			};
		};
		this._register(toDisposable(() => {
			observer.remove();
			observer.onDidConnect = undefined;
		}));

		getExtensions(extensionsContent.extensions, extensionsWorkbenchService).then(extensions => {
			loadingElement.remove();
			if (this._store.isDisposed) {
				return;
			}
			list.setModel(new PagedModel(extensions));
			list.layout();
		});
	}

	hasSameContent(other: IChatRendererContent, followingContent: IChatRendererContent[], element: ChatTreeItem): boolean {
		return other.kind === 'extensions' && other.extensions.length === this.extensionsContent.extensions.length && other.extensions.every(ext => this.extensionsContent.extensions.includes(ext));
	}

	addDisposable(disposable: IDisposable): void {
		this._register(disposable);
	}
}
