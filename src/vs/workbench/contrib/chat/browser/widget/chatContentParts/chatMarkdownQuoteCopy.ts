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
import * as marked from '../../../../../../base/common/marked/marked.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { toPortableMarkdown } from '../chatClipboard.js';

export interface IQuoteCopyButtonsOptions {
	/** The Markdown of the quotes that the renderer produced outside other quotes, in document order. */
	readonly quotes: readonly string[];
	/** The Markdown that contains the quotes, whose link definitions they may refer to. */
	readonly getMarkdown: () => string;
	/** The quote whose button had focus before the Markdown was rendered again, see {@link getFocusedQuoteCopyButton}. */
	readonly focusedQuote?: number;
	readonly clipboardService: IClipboardService;
	readonly hoverDelegate: IHoverDelegate;
}

/**
 * Adds a Copy button to each quote in `domNode` that is not nested in another quote. It copies the
 * Markdown of the quote without its `>` markers, such as a reply that a response drafted to be
 * posted elsewhere.
 */
export function addQuoteCopyButtons(domNode: HTMLElement, options: IQuoteCopyButtonsOptions): DisposableStore {
	const store = new DisposableStore();
	const elements = getCopyableQuotes(domNode);
	// The quotes are matched with their Markdown by order, which needs the renderer to have produced every one of them
	if (elements.length !== options.quotes.length) {
		return store;
	}

	const copyLabel = localize('chat.copyQuote', "Copy Quote");
	const copiedLabel = localize('chat.copyQuote.copied', "Copied");
	const copyClass = ThemeIcon.asClassName(Codicon.copy);
	const copiedClass = ThemeIcon.asClassName(Codicon.check);
	elements.forEach((element, index) => {
		const action = store.add(new Action('chat.copyQuote', copyLabel, copyClass, true, async () => {
			// Dropping the link definitions leaves the blank lines around them
			const markdown = toPortableMarkdown(withLinkDefinitions(options.quotes[index], options.getMarkdown()));
			await options.clipboardService.writeText(markdown.replace(/^\s*\n/, '').trimEnd());
			feedback.show();
		}));
		const feedback = store.add(new CopyFeedback(copied => {
			action.class = copied ? copiedClass : copyClass;
			action.tooltip = copied ? copiedLabel : copyLabel;
		}));

		element.classList.add('chat-markdown-quote-copyable');
		const toolbar = dom.prepend(element, dom.$('.chat-markdown-quote-toolbar'));
		const actionBar = store.add(new ActionBar(toolbar, { hoverDelegate: options.hoverDelegate }));
		actionBar.push(action, { icon: true, label: false });
		if (index === options.focusedQuote) {
			actionBar.focus();
		}
	});
	return store;
}

/**
 * Finds the quote in `domNode` whose Copy button has focus, so that rendering the Markdown again,
 * as while a response streams, can move focus to the button that replaces it.
 */
export function getFocusedQuoteCopyButton(domNode: HTMLElement): number | undefined {
	const activeElement = dom.getActiveElement();
	if (!activeElement || !dom.isAncestor(activeElement, domNode) || !activeElement.closest('.chat-markdown-quote-toolbar')) {
		return undefined;
	}
	const index = getCopyableQuotes(domNode).findIndex(quote => quote.contains(activeElement));
	return index >= 0 ? index : undefined;
}

function getCopyableQuotes(domNode: HTMLElement): HTMLElement[] {
	// A quote inside one of this Markdown's code blocks belongs to the part that rendered the block
	// eslint-disable-next-line eslint-js/no-restricted-syntax
	return Array.from(domNode.querySelectorAll('blockquote'))
		.filter(element => !domNode.contains(element.parentElement?.closest('blockquote, [data-code]') ?? null));
}

/**
 * Puts the link definitions of `markdown` before `quote`, so that reference links in the quote, such
 * as `[docs][d]`, keep targets that are defined outside of it. Before it, an unclosed code fence at
 * the end of the quote can't turn them into code.
 */
function withLinkDefinitions(quote: string, markdown: string): string {
	const definitions = Object.entries(marked.lexer(markdown).links).map(([label, { href, title }]) => {
		const destination = `<${href.replace(/[\\<>]/g, '\\$&')}>`;
		return `[${label}]: ${destination}${title ? ` "${title.replace(/[\\"]/g, '\\$&')}"` : ''}`;
	});
	return definitions.length ? `${definitions.join('\n')}\n\n${quote}` : quote;
}
