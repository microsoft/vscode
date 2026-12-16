/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { chatWelcomeContentRegistry, IChatWelcomeContentContext, IChatWelcomeContentContribution } from '../../chat/browser/viewsWelcome/chatWelcomeContent.js';
import { ChatAgentLocation } from '../../chat/common/constants.js';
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
		return renderUnwrappedCard(container, this.commandService, this.configurationService, this.instantiationService, () => context.widget.focusInput(), 'chat-unwrapped-card');
	}
}
