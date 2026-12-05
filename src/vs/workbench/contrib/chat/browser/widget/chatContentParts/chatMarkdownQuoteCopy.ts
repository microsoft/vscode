/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../../base/browser/ui/actionbar/actionbar.js';
import { CopyFeedback } from '../../../../../../base/browser/ui/button/copyFeedback.js';
import { IHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegate.js';
import { Action } from '../../../../../../base/common/actions.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { toPortableMarkdown } from '../chatClipboard.js';

/**
 * Adds a Copy button to each quote in `domNode` that is not nested in another quote. It copies the
 * Markdown of the quote without its `>` markers, such as a reply that a response drafted to be
 * posted elsewhere.
 *
 * @param quotes The Markdown of the quotes that the renderer produced outside other quotes, in document order.
 */
export function addQuoteCopyButtons(domNode: HTMLElement, quotes: readonly string[], clipboardService: IClipboardService, hoverDelegate: IHoverDelegate): DisposableStore {
	const store = new DisposableStore();
	// A quote inside one of this Markdown's code blocks belongs to the part that rendered the block
	// eslint-disable-next-line eslint-js/no-restricted-syntax
	const elements = Array.from(domNode.querySelectorAll('blockquote'))
		.filter(element => !domNode.contains(element.parentElement?.closest('blockquote, [data-code]') ?? null));
	// Quotes written as raw HTML have no Markdown, and then the quotes cannot be matched with theirs
	if (elements.length !== quotes.length) {
		return store;
	}

	const copyLabel = localize('chat.copyQuote', "Copy Quote");
	const copiedLabel = localize('chat.copyQuote.copied', "Copied");
	const copyClass = ThemeIcon.asClassName(Codicon.copy);
	const copiedClass = ThemeIcon.asClassName(Codicon.check);
	elements.forEach((element, index) => {
		const action = store.add(new Action('chat.copyQuote', copyLabel, copyClass, true, async () => {
			await clipboardService.writeText(toPortableMarkdown(quotes[index]));
			feedback.show();
		}));
		const feedback = store.add(new CopyFeedback(copied => {
			action.class = copied ? copiedClass : copyClass;
			action.tooltip = copied ? copiedLabel : copyLabel;
		}));

		element.classList.add('chat-markdown-quote-copyable');
		const toolbar = dom.prepend(element, dom.$('.chat-markdown-quote-toolbar'));
		const actionBar = store.add(new ActionBar(toolbar, { hoverDelegate }));
		actionBar.push(action, { icon: true, label: false });
	});
	return store;
}
