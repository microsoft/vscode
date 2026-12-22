/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { Button, IButtonStyles } from '../../../../../base/browser/ui/button/button.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import './media/chatCard.css';

/**
 * The large inline card shell: rounded border, panel background, clipped content. Chat's other
 * card tier is `.chat-confirmation-widget2`, which is smaller and has no background.
 */
export const CHAT_CARD_LARGE_CLASS = 'chat-card-large';

/** Header strip of a large card: title on the left, actions on the right, separated by a rule. */
export const CHAT_CARD_HEADER_CLASS = 'chat-card-header';

export const CHAT_CARD_TITLE_CLASS = 'chat-card-title';

export const CHAT_CARD_HEADER_ACTIONS_CLASS = 'chat-card-header-actions';

/**
 * Button styles that set no colors at all.
 *
 * `Button` writes its background, foreground and border as *inline* styles, which no selector can
 * outrank -- that is why every hand rolled copy of this button needed `!important`. Passing no
 * colors makes `Button` write empty strings instead, leaving the appearance to the stylesheet.
 */
export const chatCardButtonStyles: IButtonStyles = {
	buttonBackground: undefined,
	buttonHoverBackground: undefined,
	buttonForeground: undefined,
	buttonSeparator: undefined,
	buttonSecondaryBackground: undefined,
	buttonSecondaryHoverBackground: undefined,
	buttonSecondaryForeground: undefined,
	buttonSecondaryBorder: undefined,
	buttonBorder: undefined,
};

export interface IChatCardIconButtonOptions {
	/** Omit for buttons whose glyph changes over time; set `label` on the result instead. */
	readonly icon?: ThemeIcon;
	readonly ariaLabel: string;
	/** Adds a delayed hover. Pass the aria label again when the two should match. */
	readonly hoverContent?: string;
	/** `strong` reads as content rather than chrome, `padded` sizes to a label. */
	readonly variant?: 'strong' | 'padded';
}

/**
 * Creates a chrome free 22px icon button for a card header or footer.
 *
 * Takes the store rather than returning one, so the button and its hover share the caller's
 * single lifetime.
 */
export function createChatCardIconButton(store: DisposableStore, container: HTMLElement, hoverService: IHoverService, options: IChatCardIconButtonOptions): Button {
	const button = store.add(new Button(container, { ...chatCardButtonStyles, secondary: true, supportIcons: true }));
	button.element.classList.add('chat-card-icon-button');
	if (options.variant) {
		button.element.classList.add(`chat-card-icon-button-${options.variant}`);
	}

	if (options.icon) {
		button.label = `$(${options.icon.id})`;
	}

	button.element.setAttribute('aria-label', options.ariaLabel);
	if (options.hoverContent !== undefined) {
		store.add(hoverService.setupDelayedHover(button.element, { content: options.hoverContent }));
	}

	return button;
}

export interface IChatCardPagerOptions {
	readonly ariaLabel: string;
	readonly previousLabel: string;
	readonly nextLabel: string;
}

export interface IChatCardPager {
	readonly domNode: HTMLElement;
	readonly label: HTMLElement;
	readonly previousButton: Button;
	readonly nextButton: Button;
	/** Shows `index + 1` of `count`, and hides the pager when there is nothing to page through. */
	update(index: number, count: number, canGoPrevious: boolean, canGoNext: boolean): void;
}

export function formatChatCardStep(index: number, count: number): string {
	return localize('chatCardPager.position', "{0}/{1}", index + 1, count);
}

/**
 * Creates the previous, `n/N`, next pager that sits at the start of a card's footer, so every card that steps
 * through pending requests pages the same way and in the same place.
 */
export function createChatCardPager(store: DisposableStore, container: HTMLElement, hoverService: IHoverService, options: IChatCardPagerOptions): IChatCardPager {
	const domNode = dom.append(container, dom.$('.chat-card-pager'));
	domNode.setAttribute('role', 'navigation');
	domNode.setAttribute('aria-label', options.ariaLabel);

	const previousButton = createChatCardIconButton(store, domNode, hoverService, {
		icon: Codicon.chevronLeft,
		ariaLabel: options.previousLabel,
		hoverContent: options.previousLabel,
		variant: 'strong',
	});
	const label = dom.append(domNode, dom.$('.chat-card-pager-label'));
	const nextButton = createChatCardIconButton(store, domNode, hoverService, {
		icon: Codicon.chevronRight,
		ariaLabel: options.nextLabel,
		hoverContent: options.nextLabel,
		variant: 'strong',
	});

	return {
		domNode,
		label,
		previousButton,
		nextButton,
		update(index, count, canGoPrevious, canGoNext) {
			dom.setVisibility(count > 1, domNode);
			label.textContent = count > 1 ? formatChatCardStep(index, count) : '';
			previousButton.enabled = canGoPrevious;
			nextButton.enabled = canGoNext;
		},
	};
}

/**
 * Creates the icon that leads the title of a card waiting on the user. Questions and permissions
 * share the glyph; a permission is drawn in the needs-input color because it lets the agent act.
 */
export function createChatCardTitleIcon(request: 'question' | 'permission'): HTMLElement {
	const icon = dom.$('span.chat-card-title-icon', { 'aria-hidden': 'true' });
	icon.classList.add(...ThemeIcon.asClassNameArray(Codicon.reportQuestion));
	icon.classList.toggle('chat-card-title-icon-attention', request === 'permission');
	return icon;
}
