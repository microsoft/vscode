/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { chatWelcomeContentRegistry, IChatWelcomeContentContext, IChatWelcomeContentContribution } from '../../chat/browser/viewsWelcome/chatWelcomeContent.js';
import { chatInputSurfaceStackSlotClass } from '../../chat/browser/widget/input/chatInputStack.js';
import { ChatAgentLocation } from '../../chat/common/constants.js';
import { isUnwrappedImmersive } from '../common/unwrappedConfiguration.js';
import { renderUnwrappedCard } from './unwrappedCard.js';

/**
 * Shows the VS Code Reflections card at the top of an empty Chat.
 */
export class UnwrappedChatWelcome extends Disposable implements IWorkbenchContribution, IChatWelcomeContentContribution {

	static readonly ID = 'workbench.contrib.unwrappedChatWelcome';
	readonly placement = 'top';

	constructor(
		@ICommandService private readonly commandService: ICommandService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this._register(chatWelcomeContentRegistry.register(this));
	}

	render(container: HTMLElement, context: IChatWelcomeContentContext): IDisposable {
		if (context.widget.location !== ChatAgentLocation.Chat) {
			return Disposable.None;
		}
		return renderUnwrappedCard(container, this.commandService, this.configurationService, this.instantiationService, () => context.widget.focusInput(), (card, store) => {
			card.classList.add('chat-unwrapped-card');
			const pane = isUnwrappedImmersive(this.configurationService) && context.widget.domNode.closest('.chat-viewpane');
			if (!pane) {
				return;
			}
			// Stacked sessions reserve only the input stack's measured height, leaving no room for the top slot.
			store.add(autorun(reader => {
				const visible = context.visible.read(reader);
				const place = () => {
					const stack = visible && pane.matches('.has-sessions-control.sessions-control-orientation-stacked') ? context.widget.inputPart : undefined;
					if (card.parentElement === (stack?.element ?? container)) {
						return;
					}
					const focused = DOM.isAncestorOfActiveElement(card);
					card.classList.toggle(chatInputSurfaceStackSlotClass, !!stack);
					if (stack) {
						stack.persistentContentContainerElement.after(card);
					} else {
						container.prepend(card);
					}
					if (focused && visible) {
						card.focus({ preventScroll: true });
					}
				};
				if (visible) {
					reader.store.add(DOM.sharedMutationObserver.observe(pane, reader.store, { attributes: true, attributeFilter: ['class'] })(place));
					reader.store.add(context.widget.onDidChangeActiveInputEditor(place));
				}
				place();
			}));
		});
	}
}
