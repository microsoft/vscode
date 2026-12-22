/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { escape } from '../../../../base/common/strings.js';
import { IMarkdownString } from '../../../../base/common/htmlContent.js';
import { Disposable, DisposableMap, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IMarkdownRendererService, openLinkFromMarkdown } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';

interface IRenderedBody extends IDisposable {
	readonly source: string | IMarkdownString;
	readonly html: string;
	/** The links that the rendered body has, which are the only ones it may open. */
	readonly links: ReadonlySet<string>;
}

/**
 * Renders comment bodies with the workbench's Markdown renderer, as the comment widget does, to HTML for an editor
 * that shows comments in a webview. Bodies are rendered once per text, and again when code blocks finish rendering.
 */
export class CommentBodyRenderer extends Disposable {

	private readonly _onDidRender = this._register(new Emitter<void>());
	/** Fires when a body changed after it was returned, such as when its code blocks were highlighted. */
	readonly onDidRender: Event<void> = this._onDidRender.event;

	private readonly _bodies = this._register(new DisposableMap<string, IRenderedBody>());
	private readonly _host: HTMLElement;

	constructor(
		@IMarkdownRendererService private readonly _markdownRendererService: IMarkdownRendererService,
		@IOpenerService private readonly _openerService: IOpenerService,
	) {
		super();
		// Rendered bodies live in the document while they are rendered, so that the colors of highlighted code are known.
		this._host = dom.append(mainWindow.document.body, dom.$('.comment-body-render-host'));
		this._host.style.cssText = 'position: absolute; left: -10000px; top: 0; width: 600px; visibility: hidden; pointer-events: none;';
		this._host.setAttribute('aria-hidden', 'true');
		this._register(toDisposable(() => this._host.remove()));
	}

	/** The rendered HTML of a comment's body. */
	render(key: string, body: string | IMarkdownString): string {
		const existing = this._bodies.get(key);
		if (existing && (existing.source === body || (typeof body !== 'string' && typeof existing.source !== 'string' && existing.source.value === body.value))) {
			return existing.html;
		}
		const rendered = this._render(key, body);
		this._bodies.set(key, rendered);
		return rendered.html;
	}

	/** Forgets the bodies of comments other than the given ones. */
	retain(keys: ReadonlySet<string>): void {
		for (const key of [...this._bodies.keys()]) {
			if (!keys.has(key)) {
				this._bodies.deleteAndDispose(key);
			}
		}
	}

	/** Opens a link of a rendered body, as clicking it in the comment widget would. */
	async openLink(key: string, href: string): Promise<void> {
		const body = this._bodies.get(key);
		if (!body?.links.has(href)) {
			return;
		}
		await openLinkFromMarkdown(this._openerService, href, typeof body.source === 'string' ? false : body.source.isTrusted);
	}

	private _render(key: string, body: string | IMarkdownString): IRenderedBody {
		if (typeof body === 'string') {
			return { source: body, html: `<span class="comment-body-plainstring">${escape(body)}</span>`, links: new Set(), dispose: () => { } };
		}
		const container = dom.append(this._host, dom.$('div'));
		const result = { source: body, html: '', links: new Set<string>(), dispose: () => { } };
		const rendered = this._markdownRendererService.render(body, {
			asyncRenderCallback: () => {
				serialize();
				if (this._bodies.get(key) === result) {
					this._onDidRender.fire();
				}
			},
		});
		const serialize = () => {
			result.html = serializeRenderedBody(rendered.element);
			result.links = getLinks(rendered.element);
		};
		result.dispose = () => {
			rendered.dispose();
			container.remove();
		};
		container.appendChild(rendered.element);
		serialize();
		return result;
	}
}

/**
 * The HTML of a rendered body. The webview has none of the workbench's styles, so the colors of highlighted code are
 * written into the HTML.
 */
function serializeRenderedBody(element: HTMLElement): string {
	const clone = element.cloneNode(true) as HTMLElement;
	const inlineCodeColors = (original: Element, copy: Element, inCode: boolean): void => {
		const isCode = inCode || original.tagName === 'CODE' || original.classList.contains('monaco-tokenized-source');
		if (inCode && original.tagName === 'SPAN' && dom.isHTMLElement(original) && dom.isHTMLElement(copy)) {
			const style = dom.getWindow(original).getComputedStyle(original);
			copy.style.color = style.color;
			copy.style.fontWeight = style.fontWeight;
			copy.style.fontStyle = style.fontStyle;
			copy.removeAttribute('class');
		}
		for (let index = 0; index < original.children.length; index++) {
			inlineCodeColors(original.children[index], copy.children[index], isCode);
		}
	};
	inlineCodeColors(element, clone, false);
	return clone.innerHTML;
}

/** The targets of the links of a rendered body. */
function getLinks(element: Element, links = new Set<string>()): Set<string> {
	const href = element.tagName === 'A' ? element.getAttribute('data-href') : null;
	if (href) {
		links.add(href);
	}
	for (const child of element.children) {
		getLinks(child, links);
	}
	return links;
}