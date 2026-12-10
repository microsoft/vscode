/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { Button, IButtonStyles } from '../../../../../../base/browser/ui/button/button.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { getCompactCodicon } from '../../chatIcons.js';
import './media/chatSystemNotificationContentPart.css';
import { ChatCollapsibleContentPart } from './chatCollapsibleContentPart.js';

/** The styles of a button that looks like the text it is in. */
export const transparentButtonStyles: IButtonStyles = {
	buttonBackground: undefined,
	buttonBorder: undefined,
	buttonForeground: undefined,
	buttonHoverBackground: undefined,
	buttonSecondaryBackground: undefined,
	buttonSecondaryBorder: undefined,
	buttonSecondaryForeground: undefined,
	buttonSecondaryHoverBackground: undefined,
	buttonSeparator: undefined,
};

export interface IChatSystemNotificationDisclosure {
	/** Leads the header. A fold among folds has none. */
	readonly icon?: ThemeIcon;
	/** What the header says, and the same as plain text, which names the header for a screen reader. */
	readonly summary: HTMLElement;
	readonly summaryText: string;
	/** What the header folds away. It starts folded, unless `expanded`. */
	readonly body: HTMLElement;
	readonly expanded?: boolean;
}

export interface IRenderedChatSystemNotificationDisclosure {
	readonly element: HTMLElement;
	/** Unfolds it, and puts the focus on its header, which scrolls it into view. */
	reveal(): void;
}

/** A line that folds away what is under it. The header and what it listens to are disposed with `store`. */
export function renderChatSystemNotificationDisclosure({ icon, summary, summaryText, body, expanded }: IChatSystemNotificationDisclosure, store: DisposableStore): IRenderedChatSystemNotificationDisclosure {
	const owner = dom.$('.chat-system-notification-disclosure.collapsed');
	const header = store.add(new Button(owner, { ...transparentButtonStyles, title: false }));
	header.element.classList.add('chat-system-notification-disclosure-header');
	if (icon) {
		const iconElement = dom.append(header.element, dom.$('span.chat-system-notification-disclosure-icon'));
		iconElement.classList.add(...ThemeIcon.asClassNameArray(getCompactCodicon(icon)));
		iconElement.setAttribute('aria-hidden', 'true');
	}
	summary.classList.add('chat-system-notification-disclosure-summary');
	header.element.appendChild(summary);
	const twistie = dom.append(header.element, dom.$('span.chat-collapsible-hover-chevron'));
	twistie.classList.add(...ThemeIcon.asClassNameArray(Codicon.chevronRightCompact));
	twistie.setAttribute('aria-hidden', 'true');

	body.classList.add('chat-system-notification-disclosure-body');
	owner.appendChild(body);
	const apply = (expanded: boolean) => {
		owner.classList.toggle('collapsed', !expanded);
		twistie.classList.toggle('expanded', expanded);
		header.element.ariaExpanded = String(expanded);
		header.element.ariaLabel = expanded
			? localize('chat.systemNotification.hideDetails', "Hide details for {0}", summaryText)
			: localize('chat.systemNotification.showDetails', "Show details for {0}", summaryText);
	};
	apply(!!expanded);
	const toggle = () => {
		owner.dispatchEvent(new CustomEvent(ChatCollapsibleContentPart.userToggleEvent, { bubbles: true }));
		apply(owner.classList.contains('collapsed'));
	};
	store.add(header.onDidClick(toggle));
	return {
		element: owner,
		reveal: () => {
			if (owner.classList.contains('collapsed')) {
				toggle();
			}
			header.focus();
		},
	};
}
