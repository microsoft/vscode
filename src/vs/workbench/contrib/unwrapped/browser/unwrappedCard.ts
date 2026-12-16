/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/unwrappedCard.css';
import { $, isAncestorOfActiveElement } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { affectsUnwrappedEnabled, isUnwrappedEnabled } from '../common/unwrappedConfiguration.js';

export const OPEN_UNWRAPPED_COMMAND_ID = 'workbench.action.openReflections';

export function renderUnwrappedCard(
	container: HTMLElement,
	commandService: ICommandService,
	configurationService: IConfigurationService,
	restoreFocus: () => void,
	className?: string,
): IDisposable {
	const store = new DisposableStore();
	const cardStore = store.add(new DisposableStore());
	let card: HTMLElement | undefined;
	const update = () => {
		if (isUnwrappedEnabled(configurationService)) {
			if (!card) {
				card = createUnwrappedCard(commandService, cardStore);
				if (className) {
					card.classList.add(className);
				}
				container.prepend(card);
				const element = card;
				cardStore.add(toDisposable(() => element.remove()));
			}
		} else if (card) {
			if (isAncestorOfActiveElement(card)) {
				restoreFocus();
			}
			cardStore.clear();
			card = undefined;
		}
	};
	store.add(configurationService.onDidChangeConfiguration(event => {
		if (affectsUnwrappedEnabled(event)) {
			update();
		}
	}));
	update();
	return store;
}

/**
 * Creates the card that invites the user to open VS Code Reflections. The button and
 * its listener are added to `store`.
 */
function createUnwrappedCard(commandService: ICommandService, store: DisposableStore): HTMLElement {
	const copy = $('.welcome-unwrapped-card-copy', {},
		$('p.welcome-unwrapped-card-kicker', {}, localize('unwrapped.card.kicker', "Your Year in Review")),
		$('h2.welcome-unwrapped-card-title', {}, localize('unwrapped.card.title', "VS Code Reflections")),
		$('p.welcome-unwrapped-card-description', {}, localize('unwrapped.card.description', "Rediscover your busiest hours, favorite languages, and go-to tools.")),
	);
	const button = store.add(new Button(copy, defaultButtonStyles));
	button.label = localize('unwrapped.card.open', "Open VS Code Reflections");
	store.add(button.onDidClick(() => {
		commandService.executeCommand(OPEN_UNWRAPPED_COMMAND_ID).catch(onUnexpectedError);
	}));

	return $('section.welcome-unwrapped-card', {},
		$('.welcome-unwrapped-card-layout', {}, copy,
			$('.welcome-unwrapped-card-art', { 'aria-hidden': 'true' },
				$('span' + ThemeIcon.asCSSSelector(Codicon.gift)),
				$('span' + ThemeIcon.asCSSSelector(Codicon.sparkle)),
			),
		),
	);
}
