/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createFastDomNode, type FastDomNode } from '../../../../base/browser/fastDomNode.js';
import { mainWindow } from '../../../../base/browser/window.js';
import type { BareFontInfo } from '../../../common/config/fontInfo.js';
import { applyFontInfo } from '../../config/domFontInfo.js';
import { parseContentStrings } from './editorViewDecorations.js';

/** The `beforeContentClassName` content at one column of a view line. */
export interface IContentLabelRequest {
	/** The classes of its decorations, in the DOM's order. */
	readonly classNames: readonly string[];
	/** Nothing precedes it on the line, so its leading white space collapses. */
	readonly atLineStart: boolean;
	/** Nothing follows it on the line, so its trailing white space collapses. */
	readonly atLineEnd: boolean;
}

export interface IContentLabel extends IContentLabelRequest {
	readonly key: string;
	/** The space the content takes on the line, in CSS px. */
	readonly width: number;
}

/** A label in the layer's coordinates, in CSS px. */
export interface IPlacedContentLabel {
	readonly label: IContentLabel;
	/** From the start of the line's text. */
	readonly left: number;
	readonly top: number;
	readonly height: number;
}

/**
 * Draws `::before` content that text follows, which the renderer can only
 * leave space for, in a DOM layer above the canvas. The browser measures and
 * paints it with the class's own rules, so it can have a box or another font.
 */
export class EditorViewContentLabels {

	public readonly domNode: FastDomNode<HTMLElement>;
	/** Holds the labels, and moves with the horizontal scroll position. */
	private readonly _content: FastDomNode<HTMLElement>;
	private readonly _probe: HTMLElement;
	private _nodes = new Map<string, FastDomNode<HTMLElement>[]>();
	private readonly _measured = new Map<string, IContentLabel | null>();
	private _fontId: string | undefined;
	private _unmeasured = false;
	private _generation = 0;

	constructor(private readonly _editorRoot: HTMLElement) {
		// Auxiliary documents disallow element creation to preserve the main DOM realm.
		this.domNode = createFastDomNode(mainWindow.document.createElement('div'));
		this.domNode.setClassName('editor-view-content-labels');
		this.domNode.setPosition('absolute');
		this.domNode.setTop(0);
		this.domNode.setDisplay('none');
		this.domNode.setAttribute('aria-hidden', 'true');
		this.domNode.domNode.style.overflow = 'hidden';
		this.domNode.domNode.style.pointerEvents = 'none';
		this._content = createFastDomNode(mainWindow.document.createElement('div'));
		this._content.setPosition('absolute');
		this.domNode.appendChild(this._content);

		// With the layer's class, so the same rules match.
		this._probe = mainWindow.document.createElement('div');
		this._probe.className = 'editor-view-content-labels';
		this._probe.style.position = 'absolute';
		this._probe.style.visibility = 'hidden';
		this._probe.style.pointerEvents = 'none';
	}

	/** Changes whenever {@link get} may return something else. */
	public get generation(): number {
		return this._generation;
	}

	/** Whether content could not be measured, as the editor has no layout while it is hidden. */
	public get unmeasured(): boolean {
		return this._unmeasured;
	}

	public clear(): void {
		this._measured.clear();
		this._generation++;
	}

	public setFontInfo(fontInfo: BareFontInfo): void {
		const id = fontInfo.getId();
		if (id !== this._fontId) {
			this._fontId = id;
			applyFontInfo(this.domNode, fontInfo);
			applyFontInfo(this._probe, fontInfo);
			this.clear();
		}
	}

	/**
	 * The content of `request` that can be drawn, or `undefined` for none:
	 * images, whose size isn't known until they load, generated values, and
	 * content out of the line's flow are left out.
	 */
	public get(request: IContentLabelRequest): IContentLabel | undefined {
		const key = this._key(request);
		if (!this._measured.has(key)) {
			this.measure([request]);
		}
		return this._measured.get(key) ?? undefined;
	}

	/** Measure what isn't yet, in one layout, for {@link get}. */
	public measure(requests: readonly IContentLabelRequest[]): void {
		const missing = new Map<string, IContentLabelRequest>();
		for (const request of requests) {
			const key = this._key(request);
			if (!this._measured.has(key)) {
				missing.set(key, request);
			}
		}
		const window = this._editorRoot.ownerDocument.defaultView;
		if (missing.size === 0 || !window) {
			return;
		}
		const probes = Array.from(missing, ([key, request]) => ({ key, request, ...this._createLabel(request) }));
		this._probe.append(...probes.map(probe => probe.node));
		this._editorRoot.append(this._probe);
		try {
			// Read every style before changing the DOM, and change it before reading a width.
			const drawable = probes.map(probe => probe.spans.map(span => this._isDrawable(window, span)));
			probes.forEach((probe, i) => probe.spans.filter((_, j) => !drawable[i][j]).forEach(span => span.remove()));
			let failed = false;
			probes.forEach(({ key, request, node }, i) => {
				const classNames = request.classNames.filter((_, j) => drawable[i][j]);
				// The used width, or `auto` without layout.
				const width = Number.parseFloat(window.getComputedStyle(node).width);
				if (!Number.isFinite(width)) {
					failed = true;
				} else {
					this._measured.set(key, classNames.length > 0 && width > 0 ? { ...request, classNames, key, width } : null);
				}
			});
			if (this._unmeasured && !failed) {
				// Lines built without the content are out of date.
				this._generation++;
			}
			this._unmeasured = failed;
		} finally {
			this._probe.remove();
			this._probe.replaceChildren();
		}
	}

	/** Show `labels`, and only them, in a layer over the editor's content area. */
	public show(labels: readonly IPlacedContentLabel[], layout: { left: number; width: number; height: number; scrollLeft: number }): void {
		this.domNode.setLeft(layout.left);
		this.domNode.setWidth(layout.width);
		this.domNode.setHeight(layout.height);
		this._content.setLeft(-layout.scrollLeft);
		const previous = this._nodes;
		this._nodes = new Map();
		for (const { label, left, top, height } of labels) {
			let node = previous.get(label.key)?.pop();
			if (!node) {
				node = createFastDomNode(this._createLabel(label).node);
				this._content.appendChild(node);
			}
			node.setLeft(left);
			node.setTop(top);
			node.setHeight(height);
			// Its text sits on the baseline of a line as tall as this.
			node.setLineHeight(height);
			const nodes = this._nodes.get(label.key);
			if (nodes) {
				nodes.push(node);
			} else {
				this._nodes.set(label.key, [node]);
			}
		}
		for (const nodes of previous.values()) {
			for (const node of nodes) {
				node.domNode.remove();
			}
		}
	}

	private _key({ classNames, atLineStart, atLineEnd }: IContentLabelRequest): string {
		return `${atLineStart ? 1 : 0}${atLineEnd ? 1 : 0}${classNames.join()}`;
	}

	/** The empty spans that a view line renders for the content, whose classes add it. */
	private _createLabel({ classNames, atLineStart, atLineEnd }: IContentLabelRequest): { node: HTMLElement; spans: HTMLElement[] } {
		const node = mainWindow.document.createElement('div');
		node.style.position = 'absolute';
		node.style.whiteSpace = 'nowrap';
		const spans = classNames.map(className => {
			const span = mainWindow.document.createElement('span');
			span.className = className;
			return span;
		});
		// Stands in for the line's text, next to which white space is kept.
		const text = () => {
			const span = mainWindow.document.createElement('span');
			span.style.display = 'inline-block';
			return span;
		};
		node.append(...(atLineStart ? [] : [text()]), ...spans, ...(atLineEnd ? [] : [text()]));
		return { node, spans };
	}

	private _isDrawable(window: Window, span: HTMLElement): boolean {
		const inFlow = (style: CSSStyleDeclaration) => style.float === 'none' && (style.position === 'static' || style.position === 'relative');
		const spanStyle = window.getComputedStyle(span);
		const style = window.getComputedStyle(span, '::before');
		return spanStyle.display === 'inline' && inFlow(spanStyle)
			&& (style.display === 'inline' || style.display === 'inline-block') && inFlow(style)
			&& parseContentStrings(style.content) !== undefined;
	}
}
