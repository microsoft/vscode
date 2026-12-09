/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { clearNode } from '../../../../base/browser/dom.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { chatWelcomeContentRegistry, IChatWelcomeContentContext, IChatWelcomeContentContribution } from '../../chat/browser/viewsWelcome/chatWelcomeContent.js';
import { ChatAgentLocation } from '../../chat/common/constants.js';
import { createWrappedCard } from './wrappedCard.js';

/**
 * Shows the VS Code Wrapped card in the center of an empty Chat.
 */
export class WrappedChatWelcome extends Disposable implements IWorkbenchContribution, IChatWelcomeContentContribution {

	static readonly ID = 'workbench.contrib.wrappedChatWelcome';
	readonly placement = 'top';

	constructor(
		@ICommandService private readonly commandService: ICommandService,
	) {
		super();
		this._register(chatWelcomeContentRegistry.register(this));
	}

	render(container: HTMLElement, context: IChatWelcomeContentContext): IDisposable {
		const store = new DisposableStore();
		if (context.widget.location !== ChatAgentLocation.Chat) {
			return store;
		}
		const card = createWrappedCard(this.commandService, store);
		card.classList.add('chat-wrapped-card');
		container.appendChild(card);
		store.add(toDisposable(() => clearNode(container)));
		return store;
	}
}
