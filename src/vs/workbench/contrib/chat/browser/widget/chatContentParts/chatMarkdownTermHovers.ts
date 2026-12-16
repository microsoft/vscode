/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { katexContainerClassName } from '../../../../markdown/common/markedKatexExtension.js';
import { termAttributeName, termDefinitionAttributeName, termOccurrenceAttributeName, TermTable } from '../../../../markdown/common/markedTermsExtension.js';
import './media/chatMarkdownTerms.css';

const activeTermClassName = 'vscode-term-active';

export function hasTermSyntax(markdown: string): boolean {
	return /:::terms|\]\{#|\\term\{/.test(markdown);
}

/** The term under the mouse: the elements it is rendered as, and its id followed by the ids of the terms it is part of. */
interface ITermTarget {
	readonly key: string;
	readonly elements: readonly HTMLElement[];
	readonly chain: readonly string[];
}

/**
 * Shows the definition of the innermost term under the mouse, followed by the terms it is part of.
 * Definitions are taken from the terms block rendered in {@link root}, math occurrences from {@link terms}.
 */
export function hookUpTermHovers(root: HTMLElement, terms: TermTable, hoverService: IHoverService): IDisposable {
	const definitions = new Map<string, Element>();
	// eslint-disable-next-line eslint-js/no-restricted-syntax
	for (const definition of root.querySelectorAll(`[${termDefinitionAttributeName}]`)) {
		definitions.set(definition.getAttribute(termDefinitionAttributeName)!, definition);
	}

	const store = new DisposableStore();
	let active: ITermTarget | undefined;
	const setActive = (target: ITermTarget | undefined) => {
		active?.elements.forEach(e => e.classList.remove(activeTermClassName));
		active = target;
		active?.elements.forEach(e => e.classList.add(activeTermClassName));
	};
	store.add(toDisposable(() => setActive(undefined)));

	// Keep hovers of this element and enclosing ones, such as "Click to Edit" on requests, from replacing the term hover.
	// Capture, so that this runs before their listeners regardless of registration order.
	store.add(dom.addDisposableListener(root, dom.EventType.MOUSE_OVER, e => {
		if (findTermAt(root, terms, e)) {
			e.stopImmediatePropagation();
		}
	}, true));
	store.add(dom.addDisposableListener(root, dom.EventType.MOUSE_MOVE, e => {
		const target = findTermAt(root, terms, e);
		if (target?.key === active?.key) {
			return;
		}
		setActive(target);
		if (!target) {
			hoverService.hideHover();
			return;
		}
		hoverService.showDelayedHover({
			id: `chat-term:${target.chain.join('>')}`,
			target: { targetElements: target.elements },
			content: renderHoverContent(target.chain, definitions),
			additionalClasses: ['chat-term-hover'],
			appearance: { showPointer: true },
		}, { groupId: 'chat-term' });
	}));
	store.add(dom.addDisposableListener(root, dom.EventType.MOUSE_LEAVE, () => {
		if (active) {
			setActive(undefined);
			hoverService.hideHover();
		}
	}));
	return store;
}

function findTermAt(root: HTMLElement, terms: TermTable, e: MouseEvent): ITermTarget | undefined {
	const target = e.target;
	if (!dom.isHTMLElement(target) && !dom.isSVGElement(target)) {
		return undefined;
	}
	const math = target.closest(`.${katexContainerClassName}`);
	if (dom.isHTMLElement(math) && root.contains(math)) {
		const occurrence = findOccurrenceAt(math, terms, e);
		if (occurrence) {
			return { ...occurrence, chain: [...occurrence.chain, ...getTextTermChain(root, math.parentElement)] };
		}
	}
	const text = target.closest(`[${termAttributeName}]`);
	if (!dom.isHTMLElement(text) || !root.contains(text)) {
		return undefined;
	}
	return { key: `text:${getTextTermChain(root, text).join('>')}`, elements: [text], chain: getTextTermChain(root, text) };
}

/**
 * KaTeX renders an occurrence as many elements and lays out scripts and fractions with overlapping boxes, so the
 * element under the mouse is often a layout box rather than the term. Use the smallest occurrence whose elements,
 * including those of the occurrences nested in it, contain the mouse.
 */
function findOccurrenceAt(math: HTMLElement, terms: TermTable, e: MouseEvent): ITermTarget | undefined {
	const elementsByOccurrence = new Map<number, HTMLElement[]>();
	// eslint-disable-next-line eslint-js/no-restricted-syntax
	for (const element of math.querySelectorAll(`[${termOccurrenceAttributeName}]`)) {
		const index = Number(element.getAttribute(termOccurrenceAttributeName));
		if (dom.isHTMLElement(element) && terms.getOccurrence(index)) {
			elementsByOccurrence.set(index, [...elementsByOccurrence.get(index) ?? [], element]);
		}
	}

	let best: { index: number; elements: HTMLElement[]; area: number } | undefined;
	for (const index of elementsByOccurrence.keys()) {
		const elements = [...elementsByOccurrence].filter(([other]) => isWithin(terms, other, index)).flatMap(([, e]) => e);
		const outermost = elements.filter(element => !elements.some(other => other !== element && other.contains(element)));
		const rects = outermost.map(element => element.getBoundingClientRect()).filter(r => r.width && r.height);
		if (!rects.length) {
			continue;
		}
		const left = Math.min(...rects.map(r => r.left)), right = Math.max(...rects.map(r => r.right));
		const top = Math.min(...rects.map(r => r.top)), bottom = Math.max(...rects.map(r => r.bottom));
		const area = (right - left) * (bottom - top);
		if (e.clientX >= left && e.clientX <= right && e.clientY >= top && e.clientY <= bottom && (!best || area < best.area)) {
			best = { index, elements: outermost, area };
		}
	}
	if (!best) {
		return undefined;
	}

	const chain: string[] = [];
	for (let index: number | undefined = best.index; index !== undefined; index = terms.getOccurrence(index)?.parent) {
		const id = terms.getOccurrence(index)!.id;
		if (chain[chain.length - 1] !== id) {
			chain.push(id);
		}
	}
	return { key: `occ:${best.index}`, elements: best.elements, chain };
}

function isWithin(terms: TermTable, index: number, ancestor: number): boolean {
	for (let current: number | undefined = index; current !== undefined; current = terms.getOccurrence(current)?.parent) {
		if (current === ancestor) {
			return true;
		}
	}
	return false;
}

function getTextTermChain(root: HTMLElement, start: Element | null): string[] {
	const chain: string[] = [];
	for (let element = start?.closest(`[${termAttributeName}]`) ?? null; element && root.contains(element); element = element.parentElement?.closest(`[${termAttributeName}]`) ?? null) {
		const id = element.getAttribute(termAttributeName)!;
		if (chain[chain.length - 1] !== id) {
			chain.push(id);
		}
	}
	return chain;
}

function renderHoverContent(chain: readonly string[], definitions: ReadonlyMap<string, Element>): HTMLElement {
	const content = dom.$('div.chat-term-hover-content');
	chain.forEach((id, index) => {
		const row = dom.append(content, dom.$('div.chat-term-hover-row'));
		if (index > 0) {
			row.classList.add('chat-term-hover-parent');
			dom.append(row, dom.$('span.chat-term-hover-label', undefined, localize('chatTermPartOf', "part of")));
		}
		const definition = definitions.get(id);
		if (definition) {
			const description = dom.append(row, dom.$('span.chat-term-hover-description'));
			for (const child of definition.childNodes) {
				description.appendChild(child.cloneNode(true));
			}
		} else {
			dom.append(row, dom.$('span.chat-term-hover-missing', undefined, localize('chatTermMissing', "No definition for term '{0}'", id)));
		}
	});
	return content;
}
