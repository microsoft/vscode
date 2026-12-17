/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatPullRequestContent.css';
import * as dom from '../../../../../../base/browser/dom.js';
import { Disposable, IDisposable } from '../../../../../../base/common/lifecycle.js';
import { IChatPullRequestContent } from '../../../common/chatService/chatService.js';
import { IChatRendererContent, isResponseVM } from '../../../common/model/chatViewModel.js';
import { ChatTreeItem } from '../../chat.js';
import { IChatContentPart, IChatContentPartRenderContext } from './chatContentParts.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { addDisposableListener } from '../../../../../../base/browser/dom.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';

export class ChatPullRequestContentPart extends Disposable implements IChatContentPart {
	public readonly domNode: HTMLElement;

	constructor(
		private readonly pullRequestContent: IChatPullRequestContent,
		private readonly context: IChatContentPartRenderContext,
		@ICommandService private readonly commandService: ICommandService,
		@IOpenerService private readonly openerService: IOpenerService) {
		super();

		this.domNode = dom.$('.chat-pull-request-content-part');
		const container = dom.append(this.domNode, dom.$('.container'));
		const contentContainer = dom.append(container, dom.$('.content-container'));

		const titleContainer = dom.append(contentContainer, dom.$('.title-container'));
		const icon = dom.append(titleContainer, dom.$('.icon'));
		icon.classList.add(...ThemeIcon.asClassNameArray(Codicon.gitPullRequest));
		const titleLink: HTMLAnchorElement = dom.append(titleContainer, dom.$('a.title'));
		titleLink.textContent = `${this.pullRequestContent.title} - ${this.pullRequestContent.author}`;
		if (this.pullRequestContent.uri) {
			titleLink.href = this.pullRequestContent.uri?.toString();
		}
		this._register(addDisposableListener(titleLink, 'click', (e) => {
			e.preventDefault();
			e.stopPropagation();
			this.onDidClickTitle();
		}));
	}

	private onDidClickTitle(): void {
		const element = this.context.element;
		const isStale = isResponseVM(element) && element.isStale;
		if (!isStale) {
			this.commandService.executeCommand(this.pullRequestContent.command.id, ...(this.pullRequestContent.command.arguments ?? []));
			return;
		}

		// Restored or imported history must not run arbitrary commands; only open a web link.
		const uri = this.pullRequestContent.uri;
		if (URI.isUri(uri) && (uri.scheme === Schemas.https || uri.scheme === Schemas.http)) {
			this.openerService.open(uri, { allowCommands: false });
		}
	}

	hasSameContent(other: IChatRendererContent, followingContent: IChatRendererContent[], element: ChatTreeItem): boolean {
		return other.kind === 'pullRequest';
	}

	addDisposable(disposable: IDisposable): void {
		this._register(disposable);
	}
}
