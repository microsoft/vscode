/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { DecorationInput, DecorationKindInput, DecorationStrokeStyle } from './editorViewTypes.js';
import type { ITextDecorationLines } from './editorViewTextStyles.js';
import { Color, RGBA } from '../../../../base/common/color.js';
import type { ViewModelDecoration } from '../../../common/viewModel/viewModelDecoration.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { MOUSE_CURSOR_TEXT_CSS_CLASS_NAME } from '../../../../base/browser/ui/mouseCursor/mouseCursor.js';
import type { BareFontInfo } from '../../../common/config/fontInfo.js';
import { DecorationDomPaint } from '../decorations/decorations.js';
import { applyFontInfo } from '../../config/domFontInfo.js';

interface IResolvedDecorationPaint {
	readonly styleId: number;
	readonly kinds: readonly DecorationKindInput[];
	/** What the kinds leave to the DOM overlay. */
	readonly domPaint: DecorationDomPaint;
}

/** Elements that carry a `className` decoration's class, and what its style is compared with. */
interface IContentProbe {
	readonly line: HTMLElement;
	readonly baseline: HTMLElement;
	readonly probe: HTMLElement;
}

/** Elements that carry an inline decoration's class, and what its style is compared with. */
interface IInlineProbe {
	readonly line: HTMLElement;
	readonly baseline: HTMLElement;
	readonly probe: HTMLElement;
	readonly tokenProbe: HTMLElement;
}

interface IBorderSide {
	readonly color: Color;
	readonly width: number;
	readonly style: Exclude<DecorationStrokeStyle, 'wavy'>;
}

/**
 * Text paint an inline decoration (`inlineClassName`) applies to the characters
 * it covers, as far as the GPU renderer can draw it without changing layout.
 * Absent fields leave the token's own value.
 */
export interface IInlineTextStyle {
	/** Distinct per resolved class combination; stable until {@link EditorViewDecorationResolver.clear}. */
	readonly id: number;
	/** Packed `0xRRGGBBAA`. */
	readonly foreground?: number;
	/** Multiplies the foreground alpha (`opacity`, `visibility: hidden`). */
	readonly opacity?: number;
	readonly bold?: true;
	readonly italic?: true;
	/**
	 * The decoration's underline and line-through (deprecated symbols, detected
	 * links). They replace the token's own `.mtku`/`.mtks` lines, whose rules
	 * rank below decoration rules on the DOM span.
	 */
	readonly lines?: ITextDecorationLines;
	/** The background and padding the class draws around the text, as the renderer's inline box. */
	readonly box?: IInlineBoxStyle;
	/** CSS `font-family` when the class draws the text in another family (TextMate `fontFamily` rules). */
	readonly fontFamily?: string;
	/** Font size in CSS px when the class draws the text at another size (TextMate `fontSize` rules). */
	readonly fontSize?: number;
	/**
	 * The class collapses the text to no width (`font-size: 0` or
	 * `display: none`), as `ghost-text-hidden` does to the rest of the line a
	 * multi-line suggestion moves. Its other paint doesn't matter.
	 */
	readonly collapsed?: true;
	/** CSS px of space outside {@link box}, before and after it: an inline-block's margins. */
	readonly margins?: readonly [number, number];
	/**
	 * The class's paint as a fixed-size CSS `inline-block`, as VS Code draws
	 * color swatches, for text that draws nothing, such as their non-breaking
	 * space: the text collapses, and the box takes the class's width, height
	 * and margins. Present when the renderer draws {@link EditorViewDecorationResolver.inlineBlocks}.
	 */
	readonly block?: IInlineTextStyle;
}

/** A background, padding and border around inline text, like a padded CSS inline element. */
export interface IInlineBoxStyle {
	/** Packed `0xRRGGBBAA`; absent paints no background. */
	readonly background?: number;
	readonly paddingLeft: number;
	readonly paddingRight: number;
	readonly paddingTop: number;
	readonly paddingBottom: number;
	/** CSS px: top-left, top-right, bottom-right, bottom-left. */
	readonly radii: [number, number, number, number];
	readonly verticalAlign?: 'middle';
	/** CSS px: top, right, bottom, left; absent has no border. */
	readonly borderWidths?: [number, number, number, number];
	/** Packed `0xRRGGBBAA` of a solid border; absent leaves only the border's space. */
	readonly borderColor?: number;
	/** CSS px of an inline-block's border box, around a line {@link lineHeight} tall. */
	readonly height?: number;
	/** CSS px of the line an inline-block's text sits on (its `line-height`). */
	readonly lineHeight?: number;
}

/** Sentinel parent color: a decoration that sets `color` computes to something else. */
const INLINE_SENTINEL_COLOR = 'rgb(1, 2, 3)';

/**
 * The text a `beforeContentClassName`/`afterContentClassName` decoration's
 * pseudo-element draws, with the paint the GPU renderer can draw it in after
 * a line's text.
 */
export interface IContentLabel {
	readonly text: string;
	/** Packed `0xRRGGBBAA`, opacity applied. */
	readonly foreground: number;
	readonly bold?: true;
	readonly italic?: true;
	readonly marginLeft: number;
	readonly marginRight: number;
	/** Whether its white space collapses, as in the view lines' `white-space: nowrap`. */
	readonly collapsesWhiteSpace: boolean;
}

/**
 * The text of a computed CSS `content` value made of strings (`"a" "b"`), or
 * `undefined` for anything else, such as `url()`, `attr()`, counters or quotes.
 */
export function parseContentStrings(content: string): string | undefined {
	let text = '';
	let i = 0;
	while (i < content.length) {
		const quote = content[i];
		if (/\s/.test(quote)) {
			i++;
			continue;
		}
		if (quote === '/') {
			// Alternative text for assistive technology follows.
			break;
		}
		if (quote !== '"' && quote !== '\'') {
			return undefined;
		}
		i++;
		while (content[i] !== quote) {
			if (i >= content.length) {
				return undefined;
			}
			if (content[i] !== '\\') {
				text += content[i++];
				continue;
			}
			const hex = /^[0-9a-fA-F]{1,6}/.exec(content.slice(i + 1))?.[0];
			if (hex) {
				const codePoint = Number.parseInt(hex, 16);
				const valid = codePoint > 0 && codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff);
				text += String.fromCodePoint(valid ? codePoint : 0xfffd);
				i += 1 + hex.length;
				if (/\s/.test(content[i] ?? '')) {
					i++;
				}
			} else {
				text += content[i + 1] ?? '';
				i += 2;
			}
		}
		i++;
	}
	return text;
}

/**
 * Resolves the browser's final CSS cascade for content decorations into the
 * narrow typed paint vocabulary supported by `@vscode/editor-view`.
 */
export class EditorViewDecorationResolver {

	/** Resolved paint by class name, without and with focus (see {@link setFocused}). */
	private readonly _caches = [new Map<string, IResolvedDecorationPaint | null>(), new Map<string, IResolvedDecorationPaint | null>()];
	/** A class keeps its style id when focus changes, so its paint order and merging stay the same. */
	private readonly _styleIds = new Map<string, number>();
	private _focused = false;
	private readonly _container: HTMLElement;
	private _contentProbe: IContentProbe;
	private _nextStyleId = 1;

	private readonly _inlineCache = new Map<string, IInlineTextStyle | null>();
	private readonly _inlineWidthCache = new Map<string, number | null>();
	private readonly _mouseCursorCache = new Map<string, string | null>();
	private readonly _inlineContainer: HTMLElement;
	private _inlineProbe: IInlineProbe;
	private _nextInlineStyleId = 1;
	private _inlineBoxes = false;
	private _inlineBlocks = false;

	private readonly _labelCache = new Map<string, IContentLabel | null>();
	private readonly _labelContainer: HTMLElement;
	private readonly _labelBaseline: HTMLElement;
	private readonly _labelProbe: HTMLElement;
	private _labelFontId: string | undefined;
	private _labelGeneration = 0;

	/** Whether {@link prepare} keeps the probes attached while it reads one class after another. */
	private _preparing = false;
	private _readDetached = false;

	constructor(private readonly _editorRoot: HTMLElement) {
		// Auxiliary documents disallow element creation to preserve the main DOM realm.
		const document = mainWindow.document;
		this._container = document.createElement('div');
		this._container.className = 'view-overlays';
		this._container.style.position = 'absolute';
		this._container.style.visibility = 'hidden';
		this._container.style.pointerEvents = 'none';
		this._container.style.width = '100px';
		this._container.style.height = '20px';

		this._contentProbe = this._createContentProbe();
		this._container.append(this._contentProbe.line);

		// Mirrors a rendered token span, `.view-lines > .view-line > span > span.mtkN`,
		// so view-line-scoped decoration selectors match, and the view lines'
		// cursor class, so the cursor a span inherits is theirs wherever the
		// editor sits. Hidden with opacity, not visibility, because probes read
		// their own `visibility`.
		this._inlineContainer = document.createElement('div');
		this._inlineContainer.className = `view-lines ${MOUSE_CURSOR_TEXT_CSS_CLASS_NAME}`;
		this._inlineContainer.style.position = 'absolute';
		this._inlineContainer.style.opacity = '0';
		this._inlineContainer.style.pointerEvents = 'none';
		this._inlineProbe = this._createInlineProbe();
		this._inlineContainer.append(this._inlineProbe.line);

		// Mirrors the empty span a view line renders for before/after content,
		// `.view-lines > .view-line > span > span.className`, in the editor's
		// font (see `setFontInfo`), so `em` margins resolve as in the DOM.
		this._labelContainer = document.createElement('div');
		this._labelContainer.className = 'view-lines';
		this._labelContainer.style.position = 'absolute';
		this._labelContainer.style.opacity = '0';
		this._labelContainer.style.pointerEvents = 'none';
		const labelLine = document.createElement('div');
		labelLine.className = 'view-line';
		const labelParent = document.createElement('span');
		this._labelBaseline = document.createElement('span');
		this._labelProbe = document.createElement('span');
		labelParent.append(this._labelBaseline, this._labelProbe);
		labelLine.append(labelParent);
		this._labelContainer.append(labelLine);
	}

	private _createContentProbe(): IContentProbe {
		const document = mainWindow.document;
		const line = document.createElement('div');
		line.style.width = '100px';
		line.style.height = '20px';
		const baseline = document.createElement('div');
		baseline.className = 'cdr';
		const probe = document.createElement('div');
		// The size of a rendered `.cdr` box, which a `::before` can fill.
		probe.style.width = '100px';
		probe.style.height = '20px';
		line.append(baseline, probe);
		return { line, baseline, probe };
	}

	private _createInlineProbe(): IInlineProbe {
		const document = mainWindow.document;
		const line = document.createElement('div');
		line.className = 'view-line';
		const parent = document.createElement('span');
		parent.style.color = INLINE_SENTINEL_COLOR;
		const baseline = document.createElement('span');
		const probe = document.createElement('span');
		const tokenProbe = document.createElement('span');
		parent.append(baseline, probe, tokenProbe);
		line.append(parent);
		return { line, baseline, probe, tokenProbe };
	}

	/**
	 * Resolve the classes of `decorations` that nothing resolved yet together.
	 * On its own, each class attaches its probes and reads them, which makes the
	 * browser recalculate styles and lay out for every one: a frame that shows
	 * hundreds of new decoration types would do so hundreds of times. Here the
	 * probes of all of them are attached at once, so the browser does it once.
	 */
	public prepare(decorations: readonly ViewModelDecoration[]): void {
		const contentCache = this._caches[this._focused ? 1 : 0];
		const content = new Set<string>();
		const inline = new Set<string>();
		for (const { options } of decorations) {
			const className = options.className?.trim();
			if (className && !contentCache.has(className)) {
				content.add(className);
			}
			for (const inlineClassName of [options.inlineClassName, options.before?.inlineClassName, options.after?.inlineClassName]) {
				if (inlineClassName && !(this._inlineCache.has(inlineClassName) && this._mouseCursorCache.has(inlineClassName))) {
					inline.add(inlineClassName);
				}
			}
		}
		if (content.size + inline.size < 2) {
			// Resolving it when it is needed costs the same.
			return;
		}

		const contentProbes = Array.from(content, className => {
			const probe = this._createContentProbe();
			probe.probe.className = `cdr ${className}`;
			return { className, probe };
		});
		const inlineProbes = Array.from(inline, className => {
			const probe = this._createInlineProbe();
			probe.baseline.className = 'mtk1';
			probe.probe.className = className;
			probe.tokenProbe.className = `mtk1 ${className}`;
			return { className, probe };
		});
		const contentProbe = this._contentProbe;
		const inlineProbe = this._inlineProbe;
		this._container.replaceChildren(...contentProbes.map(({ probe }) => probe.line));
		this._inlineContainer.replaceChildren(...inlineProbes.map(({ probe }) => probe.line));
		this._editorRoot.append(this._container, this._inlineContainer);
		this._preparing = true;
		try {
			for (const { className, probe } of contentProbes) {
				this._contentProbe = probe;
				this._resolvePaint(className);
			}
			for (const { className, probe } of inlineProbes) {
				this._inlineProbe = probe;
				this.resolveMouseCursor(className);
				this.resolveInlineStyle(className);
			}
		} finally {
			this._preparing = false;
			this._container.remove();
			this._inlineContainer.remove();
			this._contentProbe = contentProbe;
			this._inlineProbe = inlineProbe;
			this._container.replaceChildren(contentProbe.line);
			this._inlineContainer.replaceChildren(inlineProbe.line);
		}
	}

	private _attach(container: HTMLElement): void {
		if (!this._preparing) {
			this._editorRoot.append(container);
		}
	}

	private _detach(container: HTMLElement): void {
		if (!this._preparing) {
			container.remove();
		}
	}

	/** The window to read styles through. */
	private _styleWindow(): Window | null {
		if (!this._editorRoot.isConnected) {
			this._readDetached = true;
		}
		return this._editorRoot.ownerDocument.defaultView;
	}

	/**
	 * Whether anything was resolved while the editor was not in a document,
	 * where every computed value is empty, since the last {@link clear}.
	 */
	public get readDetached(): boolean {
		return this._readDetached;
	}

	public clear(): void {
		this._readDetached = false;
		for (const cache of this._caches) {
			cache.clear();
		}
		this._styleIds.clear();
		this._nextStyleId = 1;
		this._inlineCache.clear();
		this._inlineWidthCache.clear();
		this._mouseCursorCache.clear();
		this._nextInlineStyleId = 1;
		this._labelCache.clear();
		this._labelGeneration++;
	}

	/**
	 * Resolve decoration paint as the editor draws it with or without focus.
	 * The DOM view overlays carry `focused` while the editor has focus, which
	 * rules such as `.monaco-editor .focused .selectionHighlight` match. Each
	 * state keeps what it resolved, so switching back reads no styles.
	 */
	public setFocused(focused: boolean): void {
		if (this._focused !== focused) {
			this._focused = focused;
			this._container.classList.toggle('focused', focused);
		}
	}

	/** Changes whenever {@link resolveContentLabel} may resolve differently. */
	public get labelGeneration(): number {
		return this._labelGeneration;
	}

	/**
	 * Resolve content labels in the editor's font, as `ViewLines` renders
	 * lines, and inline styles in its family and size, so that their `em`
	 * lengths resolve as in the DOM.
	 */
	public setFontInfo(fontInfo: BareFontInfo): void {
		const id = fontInfo.getId();
		if (id === this._labelFontId) {
			return;
		}
		this._labelFontId = id;
		applyFontInfo(this._labelContainer, fontInfo);
		this._labelCache.clear();
		this._labelGeneration++;
		// Not its weight: the bold check compares with a regular token.
		this._inlineContainer.style.fontFamily = fontInfo.getMassagedFontFamily();
		this._inlineContainer.style.fontSize = `${fontInfo.fontSize}px`;
		this._inlineCache.clear();
		this._inlineWidthCache.clear();
	}

	/**
	 * Resolve the text that the `pseudo` element of a span carrying `className`
	 * draws (`beforeContentClassName`/`afterContentClassName` content). Returns
	 * `undefined` when it draws nothing, or something the renderer can't draw
	 * as a label after a line's text: boxes, other fonts or sizes, text
	 * decorations, images or generated values.
	 */
	public resolveContentLabel(className: string, pseudo: '::before' | '::after'): IContentLabel | undefined {
		const key = `${pseudo} ${className}`;
		const cached = this._labelCache.get(key);
		if (cached !== undefined) {
			return cached ?? undefined;
		}
		const resolved = this._readContentLabel(className, pseudo);
		this._labelCache.set(key, resolved ?? null);
		return resolved;
	}

	private _readContentLabel(className: string, pseudo: '::before' | '::after'): IContentLabel | undefined {
		const window = this._styleWindow();
		if (!window) {
			return undefined;
		}
		this._labelProbe.className = className;
		this._editorRoot.append(this._labelContainer);
		try {
			const baseline = window.getComputedStyle(this._labelBaseline);
			const span = window.getComputedStyle(this._labelProbe);
			const style = window.getComputedStyle(this._labelProbe, pseudo);
			const text = style.display === 'inline' && style.visibility === 'visible' ? parseContentStrings(style.content) : undefined;
			const color = Color.Format.CSS.parse(style.color);
			if (!text || !color || this._spanMovesContent(span) || this._hasUnsupportedLabelPaint(style, baseline)) {
				return undefined;
			}

			const weight = Number.parseInt(style.fontWeight, 10);
			const baselineWeight = Number.parseInt(baseline.fontWeight, 10);
			const bold = weight !== baselineWeight;
			if (bold && (weight !== 700 || baselineWeight >= 600)) {
				return undefined;
			}
			const italic = style.fontStyle !== baseline.fontStyle;
			if (italic && style.fontStyle !== 'italic' && !style.fontStyle.startsWith('oblique')) {
				return undefined;
			}
			const opacity = Math.max(0, Number.parseFloat(style.opacity) * Number.parseFloat(span.opacity));
			const { r, g, b, a } = color.rgba;
			const whiteSpaceCollapse = style.getPropertyValue('white-space-collapse');
			return {
				text,
				foreground: this._packColor(new Color(new RGBA(r, g, b, a * opacity))),
				...(bold ? { bold: true } : {}),
				...(italic ? { italic: true } : {}),
				marginLeft: Number.parseFloat(style.marginLeft) || 0,
				marginRight: Number.parseFloat(style.marginRight) || 0,
				collapsesWhiteSpace: whiteSpaceCollapse
					? whiteSpaceCollapse === 'collapse' || whiteSpaceCollapse === 'preserve-breaks'
					: style.whiteSpace === 'normal' || style.whiteSpace === 'nowrap' || style.whiteSpace === 'pre-line',
			};
		} finally {
			this._labelContainer.remove();
			this._labelProbe.className = '';
		}
	}

	/** Paint or geometry of the span holding before/after content that a label can't reproduce. */
	private _spanMovesContent(span: CSSStyleDeclaration): boolean {
		const sides = ['top', 'right', 'bottom', 'left'];
		return span.display !== 'inline'
			|| span.position !== 'static'
			|| this._visibleColor(span.backgroundColor) !== undefined
			|| span.backgroundImage !== 'none'
			|| this._hasVisibleBorder(span)
			|| this._hasVisibleOutline(span)
			|| span.transform !== 'none'
			|| sides.some(side => Number.parseFloat(span.getPropertyValue(`padding-${side}`)) !== 0
				|| (Number.parseFloat(span.getPropertyValue(`margin-${side}`)) || 0) !== 0);
	}

	/** Pseudo-element paint the renderer can't draw as a label. */
	private _hasUnsupportedLabelPaint(style: CSSStyleDeclaration, baseline: CSSStyleDeclaration): boolean {
		if (style.position !== 'static'
			|| style.float !== 'none'
			|| this._visibleColor(style.backgroundColor) !== undefined
			|| style.backgroundImage !== 'none'
			|| style.boxShadow !== 'none'
			|| style.textShadow !== 'none'
			|| style.textDecorationLine !== 'none'
			|| this._hasVisibleBorder(style)
			|| this._hasVisibleOutline(style)
			|| ['top', 'right', 'bottom', 'left'].some(side => Number.parseFloat(style.getPropertyValue(`padding-${side}`)) !== 0)) {
			return true;
		}
		return [
			'font-size',
			'font-family',
			'font-variant',
			'font-stretch',
			'font-feature-settings',
			'font-variation-settings',
			'letter-spacing',
			'word-spacing',
			'text-transform',
			'vertical-align',
			'transform',
			'filter',
			'mix-blend-mode',
		].some(property => style.getPropertyValue(property) !== baseline.getPropertyValue(property));
	}

	/**
	 * Whether the renderer draws inline boxes (`LineInput.inlineBoxes`), so
	 * inline classes with a background or padding resolve, and width-only
	 * injected text takes its space.
	 */
	public get inlineBoxes(): boolean {
		return this._inlineBoxes;
	}

	public set inlineBoxes(supported: boolean) {
		if (this._inlineBoxes !== supported) {
			this._inlineBoxes = supported;
			this._inlineCache.clear();
			this._inlineWidthCache.clear();
		}
	}

	/**
	 * Whether the renderer draws inline boxes with a height (`InlineBoxInput.height`),
	 * so fixed-size inline-block classes such as color swatches resolve a
	 * {@link IInlineTextStyle.block}. Only with {@link inlineBoxes}.
	 */
	public get inlineBlocks(): boolean {
		return this._inlineBlocks;
	}

	public set inlineBlocks(supported: boolean) {
		if (this._inlineBlocks !== supported) {
			this._inlineBlocks = supported;
			this._inlineCache.clear();
		}
	}

	/**
	 * The horizontal space of an empty element carrying `className`, as the
	 * DOM renders width-only injected text (`{ content: '', widthInEm }`), or
	 * `undefined` when the renderer can't draw inline boxes or the class's
	 * size depends on layout. Its paint, such as a color swatch, is not drawn.
	 */
	public resolveInlineWidth(className: string): number | undefined {
		if (!this._inlineBoxes) {
			return undefined;
		}
		const cached = this._inlineWidthCache.get(className);
		if (cached !== undefined) {
			return cached ?? undefined;
		}
		const resolved = this._readInlineWidth(className);
		this._inlineWidthCache.set(className, resolved ?? null);
		return resolved;
	}

	private _readInlineWidth(className: string): number | undefined {
		const window = this._styleWindow();
		if (!window) {
			return undefined;
		}
		this._inlineProbe.probe.className = className;
		this._attach(this._inlineContainer);
		try {
			const display = window.getComputedStyle(this._inlineProbe.probe).display;
			// Without a box, sizes read as computed values, which need no layout.
			this._inlineProbe.probe.style.display = 'none';
			const style = window.getComputedStyle(this._inlineProbe.probe);
			const length = (property: string) => {
				const value = style.getPropertyValue(property);
				return value === 'auto' ? 0 : value.endsWith('px') ? Number.parseFloat(value) : Number.NaN;
			};
			const sum = (properties: string[]) => properties.reduce((total, property) => total + length(property), 0);
			const margins = sum(['margin-left', 'margin-right']);
			const insets = sum(['padding-left', 'padding-right', 'border-left-width', 'border-right-width']);
			let width: number;
			if (display === 'none') {
				width = 0;
			} else if (display === 'inline') {
				width = margins + insets;
			} else if (display === 'inline-block') {
				const contentWidth = length('width');
				width = margins + (style.boxSizing === 'border-box' ? Math.max(contentWidth, insets) : contentWidth + insets);
			} else {
				return undefined;
			}
			return Number.isFinite(width) ? Math.max(0, width) : undefined;
		} finally {
			this._inlineProbe.probe.style.display = '';
			this._detach(this._inlineContainer);
		}
	}

	/**
	 * Resolve the text paint of a span carrying `className` (one or more inline
	 * decoration classes) on top of its token classes. Paint the renderer can't
	 * draw in place is left out and the rest still applies, because the DOM
	 * view lines hold no text in this mode to draw it instead: outlines,
	 * shadows, spacing, borders that aren't solid in one color (whose space
	 * is kept), other fonts and sizes in a box with `vertical-align: middle`,
	 * lines other than solid and dotted underlines and line-throughs,
	 * pseudo-element content, and backgrounds, padding and borders unless the
	 * renderer draws {@link inlineBoxes}. Text the class collapses takes no
	 * space. Returns `undefined` when nothing drawable remains.
	 */
	public resolveInlineStyle(className: string): IInlineTextStyle | undefined {
		const cached = this._inlineCache.get(className);
		if (cached !== undefined) {
			return cached ?? undefined;
		}
		const resolved = this._readInlineStyle(className);
		this._inlineCache.set(className, resolved ?? null);
		return resolved;
	}

	private _readInlineStyle(className: string): IInlineTextStyle | undefined {
		const window = this._styleWindow();
		if (!window) {
			return undefined;
		}
		this._inlineProbe.baseline.className = 'mtk1';
		this._inlineProbe.probe.className = className;
		this._inlineProbe.tokenProbe.className = `mtk1 ${className}`;
		this._attach(this._inlineContainer);
		try {
			const baseline = window.getComputedStyle(this._inlineProbe.baseline);
			const style = window.getComputedStyle(this._inlineProbe.probe);
			const tokenStyle = window.getComputedStyle(this._inlineProbe.tokenProbe);
			if (style.display === 'none' || Number.parseFloat(style.fontSize) === 0) {
				return { id: this._nextInlineStyleId++, collapsed: true };
			}
			const lines = this._readTextDecorationLines(style, baseline) ?? undefined;

			let foreground: number | undefined;
			const sentinel = Color.Format.CSS.parse(INLINE_SENTINEL_COLOR);
			const color = Color.Format.CSS.parse(style.color);
			// The decoration sets `color`, and its rule wins over token colors
			// (the DOM span carries both, e.g. `mtk1 bracket-highlighting-0`).
			if (color && sentinel && !color.equals(sentinel) && style.color === tokenStyle.color) {
				foreground = this._packColor(color);
			}
			const opacity = style.visibility !== 'visible' ? 0 : Number.parseFloat(style.opacity);
			const italic = style.fontStyle !== 'normal' && baseline.fontStyle === 'normal';
			const bold = Number.parseInt(style.fontWeight, 10) >= 600 && Number.parseInt(baseline.fontWeight, 10) < 600;
			const box = this._inlineBoxes ? this._readInlineBox(style, opacity) : undefined;
			// The renderer sizes a box by the font of its text, but aligns
			// `vertical-align: middle` (inlay hints in their own font) by the
			// editor's x-height, so text in such a box keeps the editor's font.
			const ownFont = box?.verticalAlign !== 'middle';
			const fontFamily = ownFont && !this._hasEditorFamily(style, baseline) ? style.fontFamily : undefined;
			const size = Number.parseFloat(style.fontSize);
			const fontSize = ownFont && style.fontSize !== baseline.fontSize && size > 0 ? size : undefined;
			// Last: it reads the probe's style without a box.
			const block = this._inlineBoxes && this._inlineBlocks && style.display === 'inline-block' ? this._readInlineBlock(window, box) : undefined;
			if (foreground === undefined && !(opacity < 1) && !italic && !bold && !lines && !box && fontFamily === undefined && fontSize === undefined && !block) {
				return undefined;
			}
			return {
				id: this._nextInlineStyleId++,
				...(foreground !== undefined ? { foreground } : {}),
				...(opacity < 1 ? { opacity: Math.max(0, opacity) } : {}),
				...(bold ? { bold: true } : {}),
				...(italic ? { italic: true } : {}),
				...(lines ? { lines } : {}),
				...(box ? { box } : {}),
				...(fontFamily !== undefined ? { fontFamily } : {}),
				...(fontSize !== undefined ? { fontSize } : {}),
				...(block ? { block } : {}),
			};
		} finally {
			this._detach(this._inlineContainer);
		}
	}

	/**
	 * The {@link IInlineTextStyle.block} of the inline probe's class, whose
	 * box `paint` resolved, or `undefined` unless it is an `inline-block` with
	 * a width, height and line height in px on the baseline. Its content width
	 * becomes right padding, as its text takes no space.
	 */
	private _readInlineBlock(window: Window, paint: IInlineBoxStyle | undefined): IInlineTextStyle | undefined {
		// Without a box, sizes read as computed values, which need no layout.
		this._inlineProbe.probe.style.display = 'none';
		try {
			const style = window.getComputedStyle(this._inlineProbe.probe);
			const length = (property: string) => {
				const value = style.getPropertyValue(property);
				return value.endsWith('px') ? Number.parseFloat(value) : Number.NaN;
			};
			const sides = ['top', 'right', 'bottom', 'left'];
			const [paddingTop, paddingRight, paddingBottom, paddingLeft] = sides.map(side => length(`padding-${side}`));
			// The computed width of a side with no border style is 0.
			const borderWidths = sides.map(side => length(`border-${side}-width`)) as [number, number, number, number];
			// An inline-block's `auto` margins are 0.
			const [marginLeft, marginRight] = ['margin-left', 'margin-right'].map(property => style.getPropertyValue(property) === 'auto' ? 0 : length(property));
			const width = length('width');
			const height = length('height');
			const lineHeight = length('line-height');
			if (style.verticalAlign !== 'baseline'
				|| ![paddingTop, paddingRight, paddingBottom, paddingLeft, ...borderWidths, marginLeft, marginRight, width, height, lineHeight].every(Number.isFinite)) {
				return undefined;
			}
			const borderBox = style.boxSizing === 'border-box';
			const contentWidth = borderBox ? width - paddingLeft - paddingRight - borderWidths[1] - borderWidths[3] : width;
			const verticalInsets = paddingTop + paddingBottom + borderWidths[0] + borderWidths[2];
			return {
				id: this._nextInlineStyleId++,
				collapsed: true,
				box: {
					...(paint?.background !== undefined ? { background: paint.background } : {}),
					paddingLeft,
					paddingRight: paddingRight + Math.max(0, contentWidth),
					paddingTop,
					paddingBottom,
					radii: paint?.radii ?? [0, 0, 0, 0],
					...(borderWidths.some(borderWidth => borderWidth > 0) ? { borderWidths } : {}),
					...(paint?.borderColor !== undefined ? { borderColor: paint.borderColor } : {}),
					height: borderBox ? Math.max(height, verticalInsets) : height + verticalInsets,
					lineHeight,
				},
				...(marginLeft > 0 || marginRight > 0 ? { margins: [Math.max(0, marginLeft), Math.max(0, marginRight)] as const } : {}),
			};
		} finally {
			this._inlineProbe.probe.style.display = '';
		}
	}

	/**
	 * The mouse cursor a token span carrying `className` (one or more inline
	 * decoration classes) shows, such as `pointer` over a link the trigger
	 * modifier activates (`goto-definition-link`, `detected-link-active`), or
	 * `undefined` when it shows the view lines' own. The DOM view lines hold no
	 * text in this mode, so no span under the mouse shows it.
	 */
	public resolveMouseCursor(className: string): string | undefined {
		const cached = this._mouseCursorCache.get(className);
		if (cached !== undefined) {
			return cached ?? undefined;
		}
		const resolved = this._readMouseCursor(className);
		this._mouseCursorCache.set(className, resolved ?? null);
		return resolved;
	}

	private _readMouseCursor(className: string): string | undefined {
		const window = this._styleWindow();
		if (!window) {
			return undefined;
		}
		this._inlineProbe.baseline.className = 'mtk1';
		this._inlineProbe.tokenProbe.className = `mtk1 ${className}`;
		this._attach(this._inlineContainer);
		try {
			const cursor = window.getComputedStyle(this._inlineProbe.tokenProbe).cursor;
			return cursor !== window.getComputedStyle(this._inlineProbe.baseline).cursor ? cursor : undefined;
		} finally {
			this._detach(this._inlineContainer);
		}
	}

	/**
	 * The `text-decoration` lines a decoration draws, if the renderer draws
	 * them as it draws token lines: solid or dotted (short ghost text),
	 * `auto` thick, and underlines at `text-underline-position: under` (as
	 * `.mtku`, `.detected-link` and ghost text set). `undefined` when the
	 * decoration draws no lines, `null` when it draws others, which are left
	 * out, such as dashed, wavy or overlines, or underlines at the default
	 * position, near the baseline (`goto-definition-link`, the extension
	 * API's `textDecoration`).
	 */
	private _readTextDecorationLines(style: CSSStyleDeclaration, baseline: CSSStyleDeclaration): ITextDecorationLines | undefined | null {
		const line = style.textDecorationLine;
		if (line === baseline.textDecorationLine) {
			return undefined;
		}
		const kinds = line.split(/\s+/);
		const underline = kinds.includes('underline');
		const strikethrough = kinds.includes('line-through');
		const dotted = style.textDecorationStyle === 'dotted';
		if (kinds.some(kind => kind !== 'underline' && kind !== 'line-through')
			|| (style.textDecorationStyle !== 'solid' && !dotted)
			|| style.getPropertyValue('text-decoration-thickness') !== 'auto'
			|| (underline && (style.getPropertyValue('text-underline-position') !== 'under'
				|| style.getPropertyValue('text-underline-offset') !== 'auto'))) {
			return null;
		}
		const lineStyle = dotted ? { style: 'dotted' as const } : {};
		// The computed `currentcolor` is the text color.
		if (style.textDecorationColor === style.color) {
			return { underline, strikethrough, ...lineStyle };
		}
		const color = this._visibleColor(style.textDecorationColor);
		return color
			? { underline, strikethrough, color: this._packColor(color), ...lineStyle }
			: { underline: false, strikethrough: false };
	}

	/**
	 * The background, padding, border and alignment `style` gives inline
	 * text, if any. Opacity applies to the whole box, as to the element. A
	 * border is drawn when its sides are solid in one color; otherwise only
	 * its space is kept. The background reaches under it, as CSS backgrounds
	 * do by default.
	 */
	private _readInlineBox(style: CSSStyleDeclaration, opacity: number): IInlineBoxStyle | undefined {
		const length = (property: string) => {
			const value = style.getPropertyValue(property);
			return value.endsWith('px') ? Math.max(0, Number.parseFloat(value) || 0) : 0;
		};
		const fade = (color: Color | undefined) => opacity > 0 && color
			? this._packColor(new Color(new RGBA(color.rgba.r, color.rgba.g, color.rgba.b, color.rgba.a * opacity)))
			: undefined;
		const background = fade(this._visibleColor(style.backgroundColor));
		const sides = ['top', 'right', 'bottom', 'left'];
		// The computed width of a side with no border style is 0.
		const borderWidths = sides.map(side => length(`border-${side}-width`)) as [number, number, number, number];
		const bordered = sides.filter((_, index) => borderWidths[index] > 0);
		const borderColors = bordered.map(side => style.getPropertyValue(`border-${side}-color`));
		const borderColor = bordered.length > 0
			&& bordered.every(side => style.getPropertyValue(`border-${side}-style`) === 'solid')
			&& borderColors.every(color => color === borderColors[0])
			? fade(this._visibleColor(borderColors[0]))
			: undefined;
		const paddingLeft = length('padding-left');
		const paddingRight = length('padding-right');
		const middle = style.verticalAlign === 'middle';
		if (background === undefined && borderColor === undefined && !paddingLeft && !paddingRight && !borderWidths[1] && !borderWidths[3] && !middle) {
			return undefined;
		}
		return {
			...(background !== undefined ? { background } : {}),
			paddingLeft,
			paddingRight,
			paddingTop: length('padding-top'),
			paddingBottom: length('padding-bottom'),
			radii: [
				length('border-top-left-radius'),
				length('border-top-right-radius'),
				length('border-bottom-right-radius'),
				length('border-bottom-left-radius'),
			],
			...(middle ? { verticalAlign: 'middle' } : {}),
			...(bordered.length > 0 ? { borderWidths } : {}),
			...(borderColor !== undefined ? { borderColor } : {}),
		};
	}

	/**
	 * Whether `style` draws its text in the editor's font families: the
	 * editor's first. Families after the editor's only serve characters none
	 * of the editor's fonts has.
	 */
	private _hasEditorFamily(style: CSSStyleDeclaration, baseline: CSSStyleDeclaration): boolean {
		return style.fontFamily === baseline.fontFamily || style.fontFamily.startsWith(`${baseline.fontFamily},`);
	}

	/**
	 * What the DOM overlay must paint of `decoration`'s `className`, in the
	 * current focus state. The overlay sits above the text, so a background
	 * there covers it.
	 */
	public getContentDecorationDomPaint(decoration: ViewModelDecoration): DecorationDomPaint {
		const className = decoration.options.className?.trim();
		return (className ? this._resolvePaint(className)?.domPaint : undefined) ?? DecorationDomPaint.All;
	}

	/** The paint the renderer draws of `decoration`'s `className`; see {@link getContentDecorationDomPaint} for the rest. */
	public resolve(decoration: ViewModelDecoration, firstId: number, strokeStyles?: readonly DecorationStrokeStyle[]): readonly DecorationInput[] | undefined {
		const className = decoration.options.className?.trim();
		if (!className) {
			return undefined;
		}

		const paint = this._resolvePaint(className);
		if (!paint) {
			return undefined;
		}

		const range = {
			styleId: paint.styleId,
			zIndex: decoration.options.zIndex,
			startLine: decoration.range.startLineNumber - 1,
			startColumn: decoration.range.startColumn - 1,
			endLine: decoration.range.endLineNumber - 1,
			endColumn: decoration.range.endColumn - 1,
			wholeLine: decoration.options.isWholeLine,
			fillLineBreak: decoration.options.shouldFillLineOnLineBreak ?? false,
			// This is the classic DOM renderer's existing geometry exception:
			// `linesVisibleRangesForRange(range, className === 'findMatch')`.
			includeNewLines: className === 'findMatch',
			showIfCollapsed: decoration.options.showIfCollapsed,
		};
		return paint.kinds.map((kind, index) => ({
			id: firstId + index,
			...range,
			kind: this._drawableKind(kind, strokeStyles),
		}));
	}

	/**
	 * A renderer without `double` strokes (npm 0.0.3 and older) rejects them,
	 * so it gets one of the two stripes.
	 */
	private _drawableKind(kind: DecorationKindInput, strokeStyles: readonly DecorationStrokeStyle[] | undefined): DecorationKindInput {
		if (kind.kind !== 'underline' || kind.style !== 'double' || strokeStyles?.includes('double')) {
			return kind;
		}
		const width = kind.width ?? 1;
		return { ...kind, style: 'solid', width: width < 3 ? width : Math.floor((width + 1) / 3) };
	}

	private _resolvePaint(className: string): IResolvedDecorationPaint | undefined {
		const cache = this._caches[this._focused ? 1 : 0];
		const cached = cache.get(className);
		if (cached !== undefined) {
			return cached ?? undefined;
		}

		const paint = this._readComputedPaint(className);
		let resolved: IResolvedDecorationPaint | undefined;
		if (paint) {
			let styleId = this._styleIds.get(className);
			if (styleId === undefined) {
				styleId = this._nextStyleId++;
				this._styleIds.set(className, styleId);
			}
			resolved = { styleId, ...paint };
		}
		cache.set(className, resolved ?? null);
		return resolved;
	}

	private _readComputedPaint(className: string): Omit<IResolvedDecorationPaint, 'styleId'> | undefined {
		const window = this._styleWindow();
		if (!window) {
			return undefined;
		}

		const { baseline: baselineProbe, probe } = this._contentProbe;
		probe.className = `cdr ${className}`;
		this._attach(this._container);
		try {
			const baseline = window.getComputedStyle(baselineProbe);
			const style = window.getComputedStyle(probe);
			if (this._changesBackground(style, baseline)) {
				return undefined;
			}
			const background = this._visibleColor(style.backgroundColor);
			// Its background can be drawn below the text apart from the rest.
			const plainBackground = background !== undefined && !this._changesBox(style, baseline);
			const kinds = this._readFullPaint(window, style, baseline, background, plainBackground);
			if (kinds) {
				return { kinds, domPaint: DecorationDomPaint.None };
			}
			return plainBackground
				? { kinds: [{ kind: 'background', color: this._packColor(background) }], domPaint: DecorationDomPaint.ExceptBackground }
				: undefined;
		} finally {
			this._detach(this._container);
		}
	}

	/**
	 * All the paint of the content probe, or `undefined` if the renderer can't
	 * draw some of it. It draws square corners only; `squareCorners` accepts
	 * them for rounded ones, which the overlay would draw over the text.
	 */
	private _readFullPaint(window: Window, style: CSSStyleDeclaration, baseline: CSSStyleDeclaration, background: Color | undefined, squareCorners: boolean): readonly DecorationKindInput[] | undefined {
		const before = window.getComputedStyle(this._contentProbe.probe, '::before');
		const after = window.getComputedStyle(this._contentProbe.probe, '::after');
		if (this._hasUnsupportedPaint(style, baseline)
			|| (!squareCorners && this._differs(style, baseline, ['border-radius']))
			|| this._pseudoElementPaints(after)) {
			return undefined;
		}
		const boxFill = this._readBoxFill(style, before, window.getComputedStyle(this._contentProbe.baseline, '::before'));
		if (boxFill === null) {
			return undefined;
		}

		const kinds: DecorationKindInput[] = [];
		const hasImage = style.backgroundImage !== 'none';
		if (background && hasImage) {
			return undefined;
		}
		if (background) {
			kinds.push({ kind: 'background', color: this._packColor(background) });
		}
		if (hasImage) {
			const waveColor = this._readWaveColor(style);
			if (!waveColor) {
				return undefined;
			}
			kinds.push({
				kind: 'underline',
				color: this._packColor(waveColor),
				style: 'wavy',
				width: 3,
				inside: true,
			});
		}
		const stroke = this._readBorderPaint(style);
		if (stroke === null) {
			return undefined;
		}
		if (stroke) {
			kinds.push(stroke);
		}
		// A child paints after its parent's background and border.
		if (boxFill) {
			kinds.push({ kind: 'background', color: this._packColor(boxFill) });
		}
		return kinds.length > 0 ? kinds : undefined;
	}

	/** Whether the class draws its background color otherwise than as a plain fill of its range. */
	private _changesBackground(style: CSSStyleDeclaration, baseline: CSSStyleDeclaration): boolean {
		const paddingChanged = this._differs(style, baseline, ['top', 'right', 'bottom', 'left'].map(side => `padding-${side}`));
		return (paddingChanged && style.boxSizing !== 'border-box')
			|| this._differs(style, baseline, [
				'opacity',
				'filter',
				'backdrop-filter',
				'transform',
				'mix-blend-mode',
				'clip-path',
				'mask-image',
			]);
	}

	/** Whether the class hides, moves or resizes the box the overlay gives it, as a rounded dot does. */
	private _changesBox(style: CSSStyleDeclaration, baseline: CSSStyleDeclaration): boolean {
		// Fractional display scales round used sizes, so they aren't exact.
		const resized = (['width', 'height'] as const).some(property =>
			Math.abs(Number.parseFloat(style[property]) - Number.parseFloat(this._contentProbe.probe.style[property])) > 0.5);
		return resized
			|| this._differs(style, baseline, ['display', 'top', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left']);
	}

	private _hasUnsupportedPaint(style: CSSStyleDeclaration, baseline: CSSStyleDeclaration): boolean {
		return this._hasVisibleOutline(style)
			|| this._differs(style, baseline, ['box-shadow', 'text-shadow', 'text-decoration-line']);
	}

	private _differs(style: CSSStyleDeclaration, baseline: CSSStyleDeclaration, properties: readonly string[]): boolean {
		return properties.some(property => style.getPropertyValue(property) !== baseline.getPropertyValue(property));
	}

	private _pseudoElementPaints(style: CSSStyleDeclaration): boolean {
		const content = style.content;
		const hasText = content !== 'none' && content !== 'normal' && content !== '""' && content !== '\'\'';
		return hasText
			|| this._visibleColor(style.backgroundColor) !== undefined
			|| style.backgroundImage !== 'none'
			|| style.boxShadow !== 'none'
			|| this._hasVisibleBorder(style)
			|| this._hasVisibleOutline(style);
	}

	/**
	 * The color of a `::before` that only fills its decoration's box, as the
	 * marker classes' `editorError.background` does (`.squiggly-error::before`).
	 * `undefined` when it paints nothing, `null` when it paints anything else.
	 */
	private _readBoxFill(style: CSSStyleDeclaration, before: CSSStyleDeclaration, baselineBefore: CSSStyleDeclaration): Color | undefined | null {
		if (!this._pseudoElementPaints(before)) {
			return undefined;
		}
		const fill = this._visibleColor(before.backgroundColor);
		const sides = ['top', 'right', 'bottom', 'left'];
		const unchanged = [
			'opacity',
			'visibility',
			'filter',
			'transform',
			'mix-blend-mode',
			'clip-path',
			'mask-image',
			'border-radius',
			'background-clip',
			...sides.map(side => `padding-${side}`),
			...sides.map(side => `margin-${side}`),
		];
		// Its resolved size is the decoration's, so it covers the line box: a
		// border or padding inside a `border-box` decoration shrinks it.
		if (!fill
			|| (before.content !== '""' && before.content !== '\'\'')
			|| before.display !== 'block'
			|| before.position !== 'static'
			|| before.float !== 'none'
			|| before.width !== style.width
			|| before.height !== style.height
			|| before.backgroundImage !== 'none'
			|| before.boxShadow !== 'none'
			|| this._hasVisibleBorder(before)
			|| this._hasVisibleOutline(before)
			|| unchanged.some(property => before.getPropertyValue(property) !== baselineBefore.getPropertyValue(property))) {
			return null;
		}
		return fill;
	}

	private _hasVisibleBorder(style: CSSStyleDeclaration): boolean {
		return ['top', 'right', 'bottom', 'left'].some(side => {
			const borderStyle = style.getPropertyValue(`border-${side}-style`);
			const width = Number.parseFloat(style.getPropertyValue(`border-${side}-width`));
			const color = this._visibleColor(style.getPropertyValue(`border-${side}-color`));
			return borderStyle !== 'none' && borderStyle !== 'hidden' && width > 0 && color !== undefined;
		});
	}

	private _readBorderPaint(style: CSSStyleDeclaration): DecorationKindInput | undefined | null {
		const hasVisibleBorder = this._hasVisibleBorder(style);
		const sides = ['top', 'right', 'bottom', 'left'].map(side => this._readBorderSide(style, side));
		const visibleCount = sides.filter(side => side !== undefined).length;
		if (visibleCount === 0) {
			return hasVisibleBorder ? null : undefined;
		}

		const bottom = sides[2];
		if (visibleCount === 1 && bottom) {
			return {
				kind: 'underline',
				color: this._packColor(bottom.color),
				style: bottom.style,
				width: bottom.width,
				inside: style.boxSizing === 'border-box',
			};
		}

		const first = sides[0];
		if (visibleCount !== 4 || !first || style.boxSizing !== 'border-box' || first.style === 'dashed' || first.style === 'double'
			|| sides.some(side => !side
				|| side.width !== first.width
				|| side.style !== first.style
				|| !side.color.equals(first.color))) {
			return null;
		}
		return {
			kind: 'border',
			color: this._packColor(first.color),
			style: first.style,
			width: first.width,
		};
	}

	private _readBorderSide(style: CSSStyleDeclaration, side: string): IBorderSide | undefined {
		const borderStyle = style.getPropertyValue(`border-${side}-style`);
		if (borderStyle !== 'solid' && borderStyle !== 'dotted' && borderStyle !== 'dashed' && borderStyle !== 'double') {
			return undefined;
		}
		const width = Number.parseFloat(style.getPropertyValue(`border-${side}-width`));
		const color = this._visibleColor(style.getPropertyValue(`border-${side}-color`));
		return Number.isFinite(width) && width > 0 && color
			? { color, width, style: borderStyle }
			: undefined;
	}

	private _hasVisibleOutline(style: CSSStyleDeclaration): boolean {
		const width = Number.parseFloat(style.outlineWidth);
		return style.outlineStyle !== 'none'
			&& width > 0
			&& this._visibleColor(style.outlineColor) !== undefined;
	}

	private _readWaveColor(style: CSSStyleDeclaration): Color | undefined {
		if (style.backgroundRepeat !== 'repeat-x'
			|| style.backgroundPositionX !== '0%'
			|| style.backgroundPositionY !== '100%'
			|| style.backgroundSize !== 'auto') {
			return undefined;
		}

		const image = style.backgroundImage;
		const prefix = 'data:image/svg+xml,';
		const prefixIndex = image.indexOf(prefix);
		if (!image.startsWith('url(') || prefixIndex === -1) {
			return undefined;
		}

		let payload = image.slice(prefixIndex + prefix.length);
		payload = payload.replace(/["']?\)$/, '');
		let svgText: string;
		try {
			svgText = decodeURIComponent(payload);
		} catch {
			return undefined;
		}

		const svgTag = svgText.match(/<svg\b(?<attributes>[^>]*)>/)?.groups?.attributes;
		const groupTag = svgText.match(/<g\b(?<attributes>[^>]*)>/)?.groups?.attributes;
		if (!svgTag
			|| this._readAttribute(svgTag, 'viewBox') !== '0 0 6 3'
			|| this._readAttribute(svgTag, 'width') !== '6'
			|| this._readAttribute(svgTag, 'height') !== '3') {
			return undefined;
		}

		const points = Array.from(svgText.matchAll(/<polygon\b[^>]*\bpoints=(?<quote>["'])(?<points>.*?)\k<quote>[^>]*\/?>/g))
			.map(match => match.groups?.points)
			.sort();
		const expected = [
			'0,2 1,3 2.4,3 0,0.6',
			'4,0 6,2 6,0.6 5.4,0',
			'5.5,0 2.5,3 1.1,3 4.1,0',
		].sort();
		if (points.length !== expected.length || points.some((point, index) => point !== expected[index])) {
			return undefined;
		}

		const fill = groupTag ? this._readAttribute(groupTag, 'fill') : undefined;
		return fill ? this._visibleColor(fill) : undefined;
	}

	private _readAttribute(attributes: string, name: string): string | undefined {
		const expression = new RegExp(`\\b${name}=(?<quote>[\"'])(?<value>.*?)\\k<quote>`);
		return attributes.match(expression)?.groups?.value;
	}

	private _visibleColor(value: string): Color | undefined {
		const color = Color.Format.CSS.parse(value);
		return color && !color.isTransparent() ? color : undefined;
	}

	private _packColor(color: Color): number {
		const { r, g, b, a } = color.rgba;
		return (((r & 0xff) << 24) | ((g & 0xff) << 16) | ((b & 0xff) << 8) | (Math.round(a * 255) & 0xff)) >>> 0;
	}
}
