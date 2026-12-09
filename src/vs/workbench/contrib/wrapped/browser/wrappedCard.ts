/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/wrappedCard.css';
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
import { isWrappedEnabled, wrappedEnabledSetting } from '../common/wrappedConfiguration.js';

export const OPEN_WRAPPED_COMMAND_ID = 'workbench.action.openWrapped';

export function renderWrappedCard(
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
		if (isWrappedEnabled(configurationService)) {
			if (!card) {
				card = createWrappedCard(commandService, cardStore);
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
		if (event.affectsConfiguration(wrappedEnabledSetting)) {
			update();
		}
	}));
	update();
	return store;
}

/**
 * Creates the card that invites the user to open VS Code Wrapped. The button and
 * its listener are added to `store`.
 */
function createWrappedCard(commandService: ICommandService, store: DisposableStore): HTMLElement {
	const copy = $('.welcome-wrapped-card-copy', {},
		$('p.welcome-wrapped-card-kicker', {}, localize('wrapped.card.kicker', "Your Year in Review")),
		$('h2.welcome-wrapped-card-title', {}, localize('wrapped.card.title', "VS Code Wrapped")),
		$('p.welcome-wrapped-card-description', {}, localize('wrapped.card.description', "Rediscover your busiest hours, favorite languages, and go-to tools.")),
	);
	const button = store.add(new Button(copy, defaultButtonStyles));
	button.label = localize('wrapped.card.open', "Open VS Code Wrapped");
	store.add(button.onDidClick(() => {
		commandService.executeCommand(OPEN_WRAPPED_COMMAND_ID).catch(onUnexpectedError);
	}));

	return $('section.welcome-wrapped-card', {},
		$('.welcome-wrapped-card-layout', {}, copy,
			$('.welcome-wrapped-card-art', { 'aria-hidden': 'true' },
				$('span' + ThemeIcon.asCSSSelector(Codicon.gift)),
				$('span' + ThemeIcon.asCSSSelector(Codicon.sparkle)),
			),
		),
	);
}
