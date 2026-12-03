/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, getWindow, isHTMLElement, isSVGElement } from '../../../../../base/browser/dom.js';
import { appendEscapedMarkdownInlineCode, isPortableLinkTarget, isPortableMarkdownTarget } from '../../../../../base/common/htmlContent.js';
import * as marked from '../../../../../base/common/marked/marked.js';
import { IMarkdownEdit, markdownTokensToPlainText, rewriteMarkdownLinks } from '../../../../../base/common/markdownLinks.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { katexContainerClassName, katexContainerSourceAttributeName } from '../../../markdown/common/markedKatexExtension.js';

/**
 * Reads the target a rendered chat anchor points at. Clicks route through `data-href`, so that
 * attribute carries the semantic target while `href` may be empty or a copy-safe duplicate.
 */
export function getLinkTarget(element: Element): string {
	return (element.getAttribute('data-href') || element.getAttribute('href') || '').trim();
}

const hiddenElementAttribute = 'data-chat-clipboard-hidden';

/** Controls rendered alongside chat content; their markup says nothing about what the reader selected. */
const controlSelector = '[role="toolbar"]';

const mathSelector = `.interactive-response .chat-markdown-part .${katexContainerClassName}[${katexContainerSourceAttributeName}]`;

interface ISelectedEquation {
	readonly element: Element;
	readonly source: string;
}

/** In plain text a selected glyph stands for its complete equation. Rich copy keeps the original range. */
export function getChatMathSelectionText(selection: Selection, root: HTMLElement): string | undefined {
	if (selection.isCollapsed || selection.rangeCount !== 1) {
		return undefined;
	}
	const range = selection.getRangeAt(0);
	const ancestor = range.commonAncestorContainer;
	const scope = isHTMLElement(ancestor) ? ancestor : ancestor.parentElement;
	if (!scope || !root.contains(scope)) {
		return undefined;
	}
	const enclosingEquation = scope.closest(mathSelector);
	// eslint-disable-next-line eslint-js/no-restricted-syntax -- only inspect rendered response math in the selected subtree
	const candidates = enclosingEquation ? [enclosingEquation] : scope.querySelectorAll(mathSelector);
	const equations: ISelectedEquation[] = [];
	for (const equation of candidates) {
		if (!range.intersectsNode(equation) || !equation.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })
			|| (range.startContainer === equation && range.startOffset === equation.childNodes.length) || (range.endContainer === equation && range.endOffset === 0)) {
			continue;
		}
		let source = equation.getAttribute(katexContainerSourceAttributeName)!;
		// A caret immediately before the first or after the last glyph touches the wrapper and
		// can even include its clipped MathML twin, but selects none of the visible equation.
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- KaTeX owns the generated markup
		const visual = equation.querySelector('.katex-html');
		if (visual && (equation.contains(range.startContainer) || equation.contains(range.endContainer)) && !scope.closest('.katex-mathml')) {
			const glyphs = range.cloneRange();
			if (!visual.contains(range.startContainer)) {
				glyphs.setStart(visual, 0);
			}
			if (!visual.contains(range.endContainer)) {
				glyphs.setEnd(visual, visual.childNodes.length);
			}
			// eslint-disable-next-line eslint-js/no-restricted-syntax -- a glyph can be drawn as SVG instead of text
			if (!range.intersectsNode(visual) || (!glyphs.toString().replace(/[\s\u200B]/g, '') && !glyphs.cloneContents().querySelector('svg'))) {
				source = '';
			}
		}
		equations.push({ element: equation, source });
	}
	if (!equations.length) {
		return undefined;
	}
	return enclosingEquation ? equations[0].source : getRenderedClipboardText(selection, equations);
}

/** Keep the browser's own text for selections across formatting, controls, requests and response rows. */
function getRenderedClipboardText(selection: Selection, equations: readonly ISelectedEquation[]): string | undefined {
	const range = selection.getRangeAt(0);
	const delimiter = generateUuid();
	const markers: HTMLElement[] = [];
	const marker = (tag: 'span' | 'div' | 'p') => {
		const element = $(tag);
		element.style.cssText = 'font-size:0;line-height:0;margin:0;padding:0';
		element.setAttribute('aria-hidden', 'true');
		element.textContent = delimiter;
		markers.push(element);
		return element;
	};
	// No selection or glyph nodes are replaced. Bracket only the rendered math, synchronously,
	// so even an identical-looking glyph in adjacent prose is never mistaken for an equation.
	const startsInMath = equations[0].element.contains(range.startContainer);
	const endsInMath = equations[equations.length - 1].element.contains(range.endContainer);
	try {
		for (const [i, { element, source }] of equations.entries()) {
			if (i !== 0 || !startsInMath) {
				element.prepend(marker('span'));
			}
			if (i !== equations.length - 1 || !endsInMath) {
				const block = source.includes('\n');
				element.append(marker(block ? (element.nextElementSibling?.localName === 'p' ? 'p' : 'div') : 'span'));
			}
		}
		const parts = selection.toString().split(delimiter);
		if (startsInMath) {
			parts.unshift('');
		}
		if (endsInMath) {
			parts.push('');
		}
		if (parts.length !== 2 * equations.length + 1) {
			return undefined; // The browser didn't select one of the boundaries; keep its native copy.
		}
		for (const [i, { source }] of equations.entries()) {
			parts[2 * i + 1] = source;
		}
		return parts.join('');
	} finally {
		for (const element of markers) {
			element.remove();
		}
	}
}

/**
 * Clones a selected range of rendered chat content along with the elements it sits inside, up to
 * `root`. `cloneContents` returns only what lies between the range boundaries, which drops both
 * the heading or list item giving the text its shape and, for a partly selected link, the rest of
 * its label. Elements the reader cannot see, such as a hidden file changes summary or the
 * stylesheet a list embeds, are left out, just as they are from the selected text, and so are
 * toolbars.
 */
export function cloneVisibleSelection(range: Range, root: Node, styleMath = false): DocumentFragment {
	const hiddenElements = findHiddenElements(range);
	for (const element of hiddenElements) {
		element.setAttribute(hiddenElementAttribute, '');
	}

	try {
		const fragment = cloneWithAncestors(range, root, !styleMath);
		if (styleMath) {
			inlineMathStyles(range, fragment);
		}
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- operating on a detached fragment
		for (const element of Array.from(fragment.querySelectorAll(`[${hiddenElementAttribute}], ${controlSelector}`))) {
			element.remove();
		}
		return fragment;
	} finally {
		for (const element of hiddenElements) {
			element.removeAttribute(hiddenElementAttribute);
		}
	}
}

// Rich destinations need the KaTeX font, superscript, fraction and limit layout even when
// they do not have the originating document's stylesheet. Never export resource URLs.
const inheritedMathStyles = ['font-family', 'font-size', 'font-style', 'font-weight', 'line-height', 'white-space', 'text-align', 'border-collapse'];
const initialMathLayout = Object.entries({
	display: 'inline', position: 'static', clip: 'auto', overflow: 'visible', 'vertical-align': 'baseline',
	margin: '0px', padding: '0px', top: 'auto', left: 'auto', right: 'auto', bottom: 'auto', width: 'auto', height: 'auto',
	'min-width': '0px', 'min-height': '0px', 'max-width': 'none', 'box-sizing': 'content-box', 'table-layout': 'auto', 'flex-direction': 'row', 'align-items': 'normal',
});

function inlineMathStyles(range: Range, fragment: DocumentFragment): void {
	const scope = range.commonAncestorContainer;
	const element = isHTMLElement(scope) ? scope : scope.parentElement;
	if (!element) {
		return;
	}
	const selector = '.katex-display, .katex, .katex *';
	const root = element.closest(`.${katexContainerClassName}`) ?? element;
	// Before hidden elements are pruned the cloned nodes have the same order as the selected ones.
	// eslint-disable-next-line eslint-js/no-restricted-syntax
	const original = [...root.querySelectorAll(selector)].filter(node => range.intersectsNode(node));
	// eslint-disable-next-line eslint-js/no-restricted-syntax -- operating on a detached fragment
	const cloned = fragment.querySelectorAll(selector);
	for (let i = 0; i < cloned.length; i++) {
		const from = original[i];
		const to = cloned[i];
		if (!from || !(isHTMLElement(to) || isSVGElement(to))) {
			continue;
		}
		const style = getWindow(from).getComputedStyle(from);
		const parentStyle = from.parentElement?.closest('.katex') && getWindow(from).getComputedStyle(from.parentElement);
		for (const property of inheritedMathStyles) {
			const value = style.getPropertyValue(property);
			if (value !== parentStyle?.getPropertyValue(property)) {
				to.style.setProperty(property, value);
			}
		}
		for (const [property, initial] of initialMathLayout) {
			// A resolved width/height can be the width of the entire Chat pane. Keep intrinsic
			// or relative sizes rather than freezing the equation to the originating viewport.
			const size = property === 'width' || property === 'height' ? from.computedStyleMap?.().get(property) : undefined;
			const value = size?.toString() ?? style.getPropertyValue(property);
			if (value !== initial) {
				to.style.setProperty(property, value);
			}
		}
		for (const side of ['border-top', 'border-right', 'border-bottom', 'border-left']) {
			if (style.getPropertyValue(`${side}-width`) !== '0px') {
				to.style.setProperty(side, style.getPropertyValue(side));
			}
		}
		if (isSVGElement(to)) {
			for (const property of ['fill', 'stroke']) {
				const value = style.getPropertyValue(property);
				if (value === 'none' || CSS.supports('color', value)) {
					to.style.setProperty(property, value);
				}
			}
		}
	}
}

/**
 * Finds the outermost elements in `range` the reader cannot see: unrendered ones, and ones a
 * collapsed section hides with `visibility: hidden` or `opacity: 0` while keeping them laid out.
 */
function findHiddenElements(range: Range): Element[] {
	const scope = range.commonAncestorContainer;
	const hiddenElements: Element[] = [];
	const walker = scope.ownerDocument!.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT, {
		acceptNode: node => {
			if (!range.intersectsNode(node)) {
				return NodeFilter.FILTER_REJECT;
			}
			const element = node as Element;
			if (element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })) {
				return NodeFilter.FILTER_ACCEPT;
			}
			// A `display: contents` element has no box of its own, so it reads as hidden, but its
			// descendants render. Only read the computed style on this rare branch.
			if (getWindow(element).getComputedStyle(element).display === 'contents') {
				return NodeFilter.FILTER_SKIP;
			}
			hiddenElements.push(element);
			return NodeFilter.FILTER_REJECT;
		}
	});
	while (walker.nextNode()) {
		// The filter collects the hidden elements.
	}
	return hiddenElements;
}

function cloneWithAncestors(range: Range, root: Node, expandLinks: boolean): DocumentFragment {
	let content: Node = range.cloneContents();

	for (
		let ancestor = range.commonAncestorContainer;
		ancestor && ancestor !== root;
		ancestor = ancestor.parentNode as Node
	) {
		if (!isHTMLElement(ancestor)) {
			continue;
		}

		// A link is one unit: selecting part of `foo.ts:42` should still copy the whole
		// reference rather than a fragment of its label.
		if (expandLinks && ancestor.tagName === 'A') {
			content = ancestor.cloneNode(true);
			continue;
		}

		const wrapper = ancestor.cloneNode(false);
		wrapper.appendChild(content);
		content = wrapper;
	}

	if (content.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
		return content as DocumentFragment;
	}

	const fragment = range.commonAncestorContainer.ownerDocument!.createDocumentFragment();
	fragment.appendChild(content);
	return fragment;
}

/** Replaces an element with the text a reader saw, marked up as code. */
function replaceWithLabel(element: Element, label: string): void {
	if (!label.trim()) {
		element.remove();
		return;
	}

	const code = $('code');
	code.textContent = label;
	element.replaceWith(code);
}

/**
 * Rewrites a copied chat selection so it stays useful outside this window, replacing links and
 * images that only resolve here with the text the reader saw. Returns whether anything changed.
 */
export function sanitizeChatClipboardFragment(fragment: DocumentFragment): boolean {
	let changed = false;

	// eslint-disable-next-line eslint-js/no-restricted-syntax -- operating on a detached fragment
	for (const anchor of Array.from(fragment.querySelectorAll('a'))) {
		const target = getLinkTarget(anchor);
		if (isPortableLinkTarget(target)) {
			anchor.setAttribute('href', target);
			anchor.removeAttribute('data-href');
			continue;
		}

		replaceWithLabel(anchor, anchor.textContent ?? '');
		changed = true;
	}

	// eslint-disable-next-line eslint-js/no-restricted-syntax -- operating on a detached fragment
	for (const image of Array.from(fragment.querySelectorAll('img'))) {
		if (!isPortableLinkTarget(image.getAttribute('src') ?? '')) {
			replaceWithLabel(image, image.getAttribute('alt') ?? '');
			changed = true;
		}
	}

	// eslint-disable-next-line eslint-js/no-restricted-syntax -- operating on a detached fragment
	for (const element of Array.from(fragment.querySelectorAll('[data-href]'))) {
		element.removeAttribute('data-href');
	}

	return changed;
}

function overlapsCode(start: number, end: number, codeRanges: readonly { readonly start: number; readonly end: number }[]): boolean {
	return codeRanges.some(range => start < range.end && end > range.start);
}

/**
 * Rewrites markdown so it can be shared outside this window. Chat responses address workspace
 * resources with targets that only mean something here — agent host sessions are even
 * instructed to emit absolute filesystem paths — so links and images that don't resolve
 * elsewhere are reduced to the text the reader saw.
 *
 * Raw HTML is left verbatim. Chat markdown is rendered without `supportHtml`, so a tag the model
 * wrote was never a live link, and rewriting its attributes would corrupt text the reader saw.
 */
export function toPortableMarkdown(markdown: string): string {
	return rewriteMarkdownLinks(markdown, {
		rewriteLink(token) {
			const target = token.href ?? '';
			if (!isPortableMarkdownTarget(target)) {
				const label = markdownTokensToPlainText((token as marked.Tokens.Link).tokens ?? []).trim() || (token.text ?? '').trim();
				return label ? appendEscapedMarkdownInlineCode(label) : '';
			}

			// Every definition is dropped below, so a link that named one has to start carrying
			// its own target. Spelling the target out is what tells the two apart.
			if (!token.raw.includes(target)) {
				const title = token.title ? ` "${token.title}"` : '';
				return `${token.type === 'image' ? '!' : ''}[${token.text}](${target}${title})`;
			}
			return undefined;
		},

		additionalEdits(source, { codeRanges, definitionRanges, unlocatable }) {
			const edits: IMarkdownEdit[] = [];

			// A label spanning lines inside a list or quote cannot be located, so scrub the
			// target itself rather than let an absolute path reach the clipboard. Occurrences
			// inside code are left alone: those are samples, not live links.
			for (const token of unlocatable) {
				const target = token.href ?? '';
				if (isPortableMarkdownTarget(target)) {
					continue;
				}
				const needle = `](${target})`;
				for (let at = source.indexOf(needle); at >= 0; at = source.indexOf(needle, at + 1)) {
					if (!overlapsCode(at, at + needle.length, codeRanges)) {
						edits.push({ start: at, end: at + needle.length, replacement: ']()' });
					}
				}
			}

			// A definition holds its target in source the reader never saw, so leaving one behind
			// would publish the very path this strips. The links that leaned on them now spell
			// their targets out, so the definitions have nothing left to say.
			edits.push(...definitionRanges.map(range => ({ ...range, replacement: '' })));
			return edits;
		},
	});
}
