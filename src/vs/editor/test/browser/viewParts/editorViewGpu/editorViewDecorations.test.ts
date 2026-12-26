/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Range } from '../../../../common/core/range.js';
import { ModelDecorationOptions } from '../../../../common/model/textModel.js';
import { ViewModelDecoration } from '../../../../common/viewModel/viewModelDecoration.js';
import { DecorationDomPaint } from '../../../../browser/viewParts/decorations/decorations.js';
import { EditorViewDecorationResolver, parseContentStrings } from '../../../../browser/viewParts/editorViewGpu/editorViewDecorations.js';
import { createBareFontInfoFromRawSettings } from '../../../../common/config/fontInfoFromSettings.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import type { IDecorationRenderOptions } from '../../../../common/editorCommon.js';
import { TestCodeEditorService } from '../../editorTestServices.js';

suite('EditorViewDecorationResolver', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let editorRoot: HTMLElement;
	let styleElement: HTMLStyleElement;

	setup(() => {
		editorRoot = document.createElement('div');
		editorRoot.className = 'monaco-editor test-theme';
		document.body.append(editorRoot);
		styleElement = document.createElement('style');
		document.head.append(styleElement);
	});

	teardown(() => {
		styleElement.remove();
		editorRoot.remove();
	});

	function resolver(css: string): EditorViewDecorationResolver {
		styleElement.textContent = css;
		return new EditorViewDecorationResolver(editorRoot);
	}

	function decoration(className: string, extra: Partial<{
		inlineClassName: string;
		isWholeLine: boolean;
		showIfCollapsed: boolean;
		zIndex: number;
	}> = {}): ViewModelDecoration {
		return new ViewModelDecoration(
			new Range(2, 3, 4, 5),
			ModelDecorationOptions.register({
				description: 'test',
				className,
				...extra,
			}),
		);
	}

	for (const adoptBeforeConstruction of [false, true]) {
		test(`keeps probes in the main realm and reads owner-document styles (adopt first=${adoptBeforeConstruction})`, () => {
			const iframe = document.createElement('iframe');
			document.body.append(iframe);
			const observer = new MutationObserver(() => { });
			try {
				const ownerDocument = iframe.contentDocument!;
				const ownerStyle = document.createElement('style');
				ownerStyle.textContent = '.monaco-editor .owner-decoration { background-color: #123456; }';
				ownerDocument.head.append(ownerStyle);
				styleElement.textContent = '.monaco-editor .owner-decoration { background-color: #abcdef; }';
				if (adoptBeforeConstruction) {
					ownerDocument.body.append(editorRoot);
				}
				const cssResolver = new EditorViewDecorationResolver(editorRoot);
				if (!adoptBeforeConstruction) {
					ownerDocument.body.append(editorRoot);
				}
				observer.observe(editorRoot, { childList: true });

				const paint = cssResolver.resolve(decoration('owner-decoration'), 1)?.[0].kind;
				const collect = (node: Node): Node[] => [node, ...Array.from(node.childNodes).flatMap(collect)];
				const probes = observer.takeRecords().flatMap(record => Array.from(record.addedNodes).flatMap(collect));
				assert.deepStrictEqual({
					paint,
					probes: probes.map(node => ({
						mainRealm: node instanceof HTMLElement,
						adopted: node.ownerDocument === ownerDocument,
					})),
					remainingChildren: editorRoot.childElementCount,
				}, {
					paint: { kind: 'background', color: 0x123456ff },
					probes: Array.from({ length: 4 }, () => ({ mainRealm: true, adopted: true })),
					remainingChildren: 0,
				});

				ownerStyle.textContent = '.monaco-editor .owner-decoration { background-color: #654321; }';
				cssResolver.clear();
				assert.deepStrictEqual(cssResolver.resolve(decoration('owner-decoration'), 2)?.[0].kind, {
					kind: 'background', color: 0x654321ff,
				});
			} finally {
				observer.disconnect();
				iframe.remove();
			}
		});
	}

	test('resolves the computed cascade without class-name semantics and caches it', () => {
		const cssResolver = resolver(`
			.monaco-editor .extension-background { background-color: rgb(1, 2, 3); }
			.monaco-editor.test-theme .extension-background.emphasized { background-color: rgba(10, 20, 30, 0.5); }
		`);
		const extensionDecoration = decoration('extension-background emphasized', { showIfCollapsed: true, zIndex: 30 });

		assert.deepStrictEqual(cssResolver.resolve(extensionDecoration, 7), [{
			id: 7,
			styleId: 1,
			zIndex: 30,
			startLine: 1,
			startColumn: 2,
			endLine: 3,
			endColumn: 4,
			wholeLine: false,
			fillLineBreak: false,
			includeNewLines: false,
			showIfCollapsed: true,
			kind: { kind: 'background', color: 0x0a141e80 },
		}]);
		styleElement.textContent = '.monaco-editor .extension-background.emphasized { background-color: red; }';
		assert.deepStrictEqual(cssResolver.resolve(extensionDecoration, 8)?.[0].kind, {
			kind: 'background',
			color: 0x0a141e80,
		});
		cssResolver.clear();
		assert.deepStrictEqual(cssResolver.resolve(extensionDecoration, 9)?.[0].kind, {
			kind: 'background',
			color: 0xff0000ff,
		});
	});

	test('prepares new classes together, with the paint each resolves to on its own', () => {
		const css = `
			.monaco-editor .cdr.fill { background-color: rgb(1, 2, 3); }
			.monaco-editor .cdr.outlined { box-sizing: border-box; border: 1px solid red; }
			.monaco-editor .cdr.marker::before { content: ''; display: block; width: 100%; height: 100%; background: rgb(4, 5, 6); }
			.monaco-editor .cdr.unsupported { box-shadow: 0 0 2px red; background-color: red; }
			.monaco-editor .colored { color: rgb(7, 8, 9); }
			.monaco-editor .boxed { background-color: blue; padding: 0 3px; }
			.monaco-editor .swatch { display: inline-block; width: 8px; height: 8px; line-height: 8px; border: 1px solid red; }
			.monaco-editor .faded { opacity: 0.5; }
			.monaco-editor .link { cursor: pointer; }
		`;
		const content = ['fill', 'outlined', 'marker', 'unsupported', 'fill marker'];
		const inline = ['colored', 'boxed', 'swatch', 'faded', 'link', 'boxed faded'];
		const decorations = [
			...content.map(className => decoration(className)),
			...inline.map(inlineClassName => decoration('', { inlineClassName })),
		];
		const read = (cssResolver: EditorViewDecorationResolver) => ({
			content: content.map(className => cssResolver.resolve(decoration(className), 1)?.map(input => [input.styleId, input.kind])),
			inline: inline.map(className => cssResolver.resolveInlineStyle(className)),
			cursors: inline.map(className => cssResolver.resolveMouseCursor(className)),
		});
		const createResolver = () => {
			const cssResolver = resolver(css);
			cssResolver.inlineBoxes = true;
			cssResolver.inlineBlocks = true;
			return cssResolver;
		};
		const observer = new MutationObserver(() => { });
		observer.observe(editorRoot, { childList: true });
		const attachedProbes = () => observer.takeRecords().reduce((total, record) => total + record.addedNodes.length, 0);

		const alone = read(createResolver());
		const attachedAlone = attachedProbes();
		const prepared = createResolver();
		prepared.prepare(decorations);
		const attachedPrepared = attachedProbes();
		const together = read(prepared);
		prepared.prepare(decorations);
		const attachedAfter = attachedProbes();
		// Classes that come later resolve on their own as before.
		const later = prepared.resolve(decoration('outlined fill'), 1)?.length;
		observer.disconnect();

		assert.deepStrictEqual({ together, attachedAlone, attachedPrepared, attachedAfter, later, remaining: editorRoot.childElementCount }, {
			together: alone,
			attachedAlone: content.length + 2 * inline.length,
			attachedPrepared: 2,
			attachedAfter: 0,
			later: 2,
			remaining: 0,
		});
	});

	test('keeps only the classic DOM newline geometry exception for findMatch', () => {
		const cssResolver = resolver('.monaco-editor .findMatch { background-color: rgba(234, 92, 0, 0.333); }');
		const result = cssResolver.resolve(decoration('findMatch'), 1);
		assert.deepStrictEqual(result?.[0].kind, { kind: 'background', color: 0xea5c0055 });
		assert.strictEqual(result?.[0].includeNewLines, true);
	});

	test('recognizes the supported SVG wave by computed paint shape', () => {
		const svg = encodeURIComponent(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 6 3" height="3" width="6">'
			+ '<g fill="#f14c4c"><polygon points="5.5,0 2.5,3 1.1,3 4.1,0"/>'
			+ '<polygon points="4,0 6,2 6,0.6 5.4,0"/><polygon points="0,2 1,3 2.4,3 0,0.6"/></g></svg>'
		);
		const cssResolver = resolver(`
			.monaco-editor .extension-wave {
				background: url("data:image/svg+xml,${svg}") repeat-x bottom left;
			}
		`);

		assert.deepStrictEqual(cssResolver.resolve(decoration('extension-wave'), 1)?.[0].kind, {
			kind: 'underline',
			color: 0xf14c4cff,
			style: 'wavy',
			width: 3,
			inside: true,
		});
	});

	test('resolves background and supported border paints independently', () => {
		const cssResolver = resolver(`
			.monaco-editor .solid-box {
				background-color: #123456;
				border: 2px solid rgb(255, 0, 0);
				padding: 1px;
				box-sizing: border-box;
			}
			.monaco-editor.test-theme .dotted-box {
				border: 1px dotted rgb(0, 255, 0);
				box-sizing: border-box;
			}
		`);

		assert.deepStrictEqual(cssResolver.resolve(decoration('solid-box', { inlineClassName: 'independent-inline-paint' }), 4)?.map(item => item.kind), [
			{ kind: 'background', color: 0x123456ff },
			{ kind: 'border', color: 0xff0000ff, style: 'solid', width: 2 },
		]);
		assert.deepStrictEqual(cssResolver.resolve(decoration('dotted-box'), 6)?.map(item => item.kind), [
			{ kind: 'border', color: 0x00ff00ff, style: 'dotted', width: 1 },
		]);
	});

	test('resolves solid, dotted and dashed bottom strokes with CSS box placement', () => {
		const cssResolver = resolver(`
			.monaco-editor .solid-underline { border-bottom: 2px solid rgb(255, 0, 0); }
			.monaco-editor .dotted-underline { border-bottom: 1px dotted rgb(0, 255, 0); box-sizing: border-box; }
			.monaco-editor .dashed-underline { border-bottom: 1px dashed rgb(0, 0, 255); box-sizing: border-box; }
		`);

		assert.deepStrictEqual([
			cssResolver.resolve(decoration('solid-underline'), 1)?.[0].kind,
			cssResolver.resolve(decoration('dotted-underline'), 2)?.[0].kind,
			cssResolver.resolve(decoration('dashed-underline'), 3)?.[0].kind,
		], [
			{ kind: 'underline', color: 0xff0000ff, style: 'solid', width: 2, inside: false },
			{ kind: 'underline', color: 0x00ff00ff, style: 'dotted', width: 1, inside: true },
			{ kind: 'underline', color: 0x0000ffff, style: 'dashed', width: 1, inside: true },
		]);
	});

	test('resolves a marker\'s box fill and double border in DOM paint order', () => {
		const svg = encodeURIComponent(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 6 3" height="3" width="6">'
			+ '<g fill="#00ff00"><polygon points="5.5,0 2.5,3 1.1,3 4.1,0"/>'
			+ '<polygon points="4,0 6,2 6,0.6 5.4,0"/><polygon points="0,2 1,3 2.4,3 0,0.6"/></g></svg>'
		);
		// `.squiggly-error` with `editorError.border` and `editorError.background`.
		const cssResolver = resolver(`
			.monaco-editor .marker {
				border-bottom: 4px double rgb(255, 0, 0);
				background: url("data:image/svg+xml,${svg}") repeat-x bottom left;
			}
			.monaco-editor .marker::before {
				display: block;
				content: '';
				width: 100%;
				height: 100%;
				background: rgba(255, 0, 0, 0.2);
			}
		`);

		const wave = { kind: 'underline', color: 0x00ff00ff, style: 'wavy', width: 3, inside: true };
		const fill = { kind: 'background', color: 0xff000033 };
		assert.deepStrictEqual(cssResolver.resolve(decoration('marker'), 1, ['solid', 'double'])?.map(item => item.kind), [
			wave,
			{ kind: 'underline', color: 0xff0000ff, style: 'double', width: 4, inside: false },
			fill,
		]);
		assert.deepStrictEqual(cssResolver.resolve(decoration('marker'), 4)?.map(item => item.kind), [
			wave,
			{ kind: 'underline', color: 0xff0000ff, style: 'solid', width: 1, inside: false },
			fill,
		], 'one stripe for renderers without double strokes');
	});

	test('keeps unsupported computed paint on the DOM fallback', () => {
		const cssResolver = resolver(`
			.monaco-editor .mixed-border { border-top: 1px solid red; border-bottom: 2px dashed blue; }
			.monaco-editor .double-border { border: 4px double red; box-sizing: border-box; }
			.monaco-editor .dashed-border { border: 1px dashed red; box-sizing: border-box; }
			.monaco-editor .content-box-border { border: 1px solid red; }
			.monaco-editor .pseudo::before { content: ""; display: block; background-color: red; }
			.monaco-editor .pseudo-border::before { content: ""; display: block; border: 2px double red; }
		`);

		assert.strictEqual(cssResolver.resolve(decoration('mixed-border'), 1), undefined, 'mixed border sides');
		assert.strictEqual(cssResolver.resolve(decoration('double-border'), 2), undefined, 'full double border');
		assert.strictEqual(cssResolver.resolve(decoration('dashed-border'), 3), undefined, 'full dashed border');
		assert.strictEqual(cssResolver.resolve(decoration('content-box-border'), 3), undefined, 'content-box full border');
		assert.strictEqual(cssResolver.resolve(decoration('pseudo'), 2), undefined, 'painted pseudo-element smaller than the box');
		assert.strictEqual(cssResolver.resolve(decoration('pseudo-border'), 3), undefined, 'bordered pseudo-element');
		assert.strictEqual(cssResolver.resolve(decoration('missing-rule'), 3), undefined, 'unknown CSS');
	});

	/** The renderer's and the DOM overlay's part of a decoration type, from the CSS that the editor generates for its options. */
	function resolveDecorationType(options: IDecorationRenderOptions, theme: 'vs' | 'vs-dark') {
		const service = store.add(new TestCodeEditorService(new TestThemeService()));
		store.add(service.registerDecorationType('test', 'extension-type', options));
		editorRoot.className = `monaco-editor ${theme}`;
		const cssResolver = resolver(service.globalStyleSheet.read());
		const { className, inlineClassName } = service.resolveDecorationOptions('extension-type', false);
		const viewDecoration = decoration(className!);
		return {
			kinds: cssResolver.resolve(viewDecoration, 1)?.map(item => item.kind),
			domPaint: cssResolver.getContentDecorationDomPaint(viewDecoration),
			foreground: inlineClassName ? cssResolver.resolveInlineStyle(inlineClassName)?.foreground : undefined,
		};
	}

	test('keeps the background of Todo Tree\'s decoration types below the text', () => {
		const options: IDecorationRenderOptions = {
			borderRadius: '0.2em',
			isWholeLine: false,
			fontWeight: 'normal',
			fontStyle: 'normal',
			textDecoration: '',
			overviewRulerColor: '#ffd700',
			light: { backgroundColor: '#ffd700', color: '#000000' },
			dark: { backgroundColor: '#006400', color: '#ffffff' },
		};
		assert.deepStrictEqual([resolveDecorationType(options, 'vs'), resolveDecorationType(options, 'vs-dark')], [
			{ kinds: [{ kind: 'background', color: 0xffd700ff }], domPaint: DecorationDomPaint.None, foreground: 0x000000ff },
			{ kinds: [{ kind: 'background', color: 0x006400ff }], domPaint: DecorationDomPaint.None, foreground: 0xffffffff },
		]);
	});

	test('keeps the background and border of Color Highlight\'s decoration types below the text', () => {
		assert.deepStrictEqual(resolveDecorationType({
			overviewRulerColor: '#ff0000',
			backgroundColor: '#ff0000',
			color: '#ffffff',
			border: '3px solid #ff0000',
			borderRadius: '3px',
		}, 'vs-dark'), {
			kinds: [
				{ kind: 'background', color: 0xff0000ff },
				{ kind: 'border', color: 0xff0000ff, style: 'solid', width: 3 },
			],
			domPaint: DecorationDomPaint.None,
			foreground: 0xffffffff,
		});
	});

	test('leaves only what the renderer cannot draw of a decoration type to the DOM overlay', () => {
		const background = { kind: 'background', color: 0x123456ff };
		const split = { kinds: [background], domPaint: DecorationDomPaint.ExceptBackground, foreground: undefined };
		assert.deepStrictEqual({
			outline: resolveDecorationType({ backgroundColor: '#123456', outline: '1px solid red' }, 'vs'),
			dashed: resolveDecorationType({ backgroundColor: '#123456', border: '1px dashed red', borderRadius: '2px' }, 'vs'),
			// Without a background, the overlay hides no text and keeps the corners.
			rounded: resolveDecorationType({ border: '1px solid red', borderRadius: '2px' }, 'vs'),
		}, {
			outline: split,
			dashed: split,
			rounded: { kinds: undefined, domPaint: DecorationDomPaint.All, foreground: undefined },
		});
	});

	test('draws a background apart from its class only when it fills the decoration\'s range', () => {
		const cssResolver = resolver(`
			.monaco-editor .content-box { background-color: #123456; border: 1px solid red; }
			.monaco-editor .pseudo { background-color: #123456; }
			.monaco-editor .pseudo::after { content: "x"; }
			.monaco-editor .faded { background-color: #123456; border-radius: 2px; opacity: 0.5; }
			.monaco-editor .dot { background-color: #123456; border-radius: 50%; width: 8px !important; height: 8px !important; }
			.monaco-editor .moved { background-color: #123456; border: 1px solid red; margin: -2px 0 0 -2px; }
			.monaco-editor .gone { background-color: #123456; border: 1px solid red; display: none; }
		`);
		const domPaint = (className: string) => cssResolver.getContentDecorationDomPaint(decoration(className));
		assert.deepStrictEqual(['content-box', 'pseudo', 'faded', 'dot', 'moved', 'gone'].map(domPaint), [
			DecorationDomPaint.ExceptBackground,
			DecorationDomPaint.ExceptBackground,
			DecorationDomPaint.All,
			DecorationDomPaint.All,
			DecorationDomPaint.All,
			DecorationDomPaint.All,
		]);
	});

	test('resolves rules scoped to a focused editor in the focus state it is given', () => {
		// As `.monaco-editor .focused .selectionHighlight` and its unfocused theme rule do.
		const cssResolver = resolver(`
			.monaco-editor .focus-scoped { background-color: rgba(0, 255, 0, 0.5); }
			.monaco-editor .focused .focus-scoped { background-color: rgb(0, 255, 0); box-sizing: border-box; border: 1px solid rgb(0, 0, 255); }
			.monaco-editor .focused .focus-only { box-sizing: border-box; border: 1px dotted rgb(0, 0, 255); }
			.monaco-editor .unscoped { background-color: rgb(1, 2, 3); }
		`);
		const resolve = (className: string) => cssResolver.resolve(decoration(className), 1)?.map(item => [item.styleId, item.kind]);
		const unfocused = { scoped: resolve('focus-scoped'), only: resolve('focus-only') };
		cssResolver.setFocused(true);
		const focused = { unscoped: resolve('unscoped'), scoped: resolve('focus-scoped'), only: resolve('focus-only') };
		assert.deepStrictEqual({ unfocused, focused }, {
			unfocused: { scoped: [[1, { kind: 'background', color: 0x00ff0080 }]], only: undefined },
			focused: {
				unscoped: [[2, { kind: 'background', color: 0x010203ff }]],
				// A class keeps its style id, and so its paint order.
				scoped: [[1, { kind: 'background', color: 0x00ff00ff }], [1, { kind: 'border', color: 0x0000ffff, style: 'solid', width: 1 }]],
				only: [[3, { kind: 'border', color: 0x0000ffff, style: 'dotted', width: 1 }]],
			},
		});

		// Each state keeps what it resolved.
		styleElement.textContent = '';
		cssResolver.setFocused(false);
		assert.deepStrictEqual([resolve('focus-scoped'), cssResolver.getContentDecorationDomPaint(decoration('focus-only'))], [unfocused.scoped, DecorationDomPaint.All]);
		cssResolver.setFocused(true);
		assert.deepStrictEqual([resolve('focus-scoped'), cssResolver.getContentDecorationDomPaint(decoration('focus-only'))], [focused.scoped, DecorationDomPaint.None]);
	});

	test('resolves the text paint inline decorations apply to token spans', () => {
		const inlineResolver = resolver(`
			.monaco-editor .mtk1 { color: rgb(200, 200, 200); }
			.monaco-editor .bracket { color: rgb(255, 215, 0); }
			.monaco-editor .view-line .ghost { color: rgba(255, 255, 255, 0.5); font-style: italic; }
			.monaco-editor .strong { font-weight: bold; }
			.monaco-editor .faded { opacity: 0.25; }
			.monaco-editor .hidden { visibility: hidden; }
		`);
		const style = (className: string) => {
			const resolved = inlineResolver.resolveInlineStyle(className);
			return resolved && { ...resolved, id: undefined };
		};

		assert.deepStrictEqual({
			bracket: style('bracket'),
			ghost: style('ghost'),
			strong: style('strong'),
			faded: style('faded'),
			hidden: style('hidden'),
			combined: style('bracket strong'),
			unknown: style('missing-rule'),
		}, {
			bracket: { id: undefined, foreground: 0xffd700ff },
			ghost: { id: undefined, foreground: 0xffffff80, italic: true },
			strong: { id: undefined, bold: true },
			faded: { id: undefined, opacity: 0.25 },
			hidden: { id: undefined, opacity: 0 },
			combined: { id: undefined, foreground: 0xffd700ff, bold: true },
			unknown: undefined,
		});
		assert.strictEqual(inlineResolver.resolveInlineStyle('bracket'), inlineResolver.resolveInlineStyle('bracket'), 'cached');
		assert.notStrictEqual(inlineResolver.resolveInlineStyle('bracket')!.id, inlineResolver.resolveInlineStyle('strong')!.id);
	});

	test('keeps the token color when a token rule wins the cascade, as in the DOM', () => {
		const inlineResolver = resolver(`
			.monaco-editor .view-lines .view-line .mtk1 { color: rgb(1, 1, 1); }
			.monaco-editor .loses-to-token { color: rgb(0, 0, 255); }
			.monaco-editor .view-lines .view-line .wins { color: rgb(0, 255, 0); }
		`);
		assert.strictEqual(inlineResolver.resolveInlineStyle('loses-to-token'), undefined);
		assert.strictEqual(inlineResolver.resolveInlineStyle('wins')?.foreground, 0x00ff00ff);
	});

	test('keeps the paint of inline decorations the renderer can draw and leaves out the rest', () => {
		const inlineResolver = resolver(`
			.monaco-editor .chip { color: red; background-color: rgb(40, 40, 40); }
			.monaco-editor .boxed { color: red; border: 1px solid red; }
			.monaco-editor .padded { color: red; padding: 0 4px; }
			.monaco-editor .small { color: red; font-size: 9px; }
			.monaco-editor .spaced { color: red; letter-spacing: 2px; }
			.monaco-editor .underlined { color: red; text-decoration: underline; }
			.monaco-editor .wavy { text-decoration: underline wavy red; text-underline-position: under; }
			.monaco-editor .overlined { text-decoration: overline; }
			.monaco-editor .semibold { font-weight: 600; }
			.monaco-editor .block { color: red; display: inline-block; }
			.monaco-editor .before::before { content: 'x'; }
			.monaco-editor .short-ghost { color: rgba(255, 255, 255, 0.5); font-style: italic; text-decoration: underline dotted rgba(255, 255, 255, 0.5); text-underline-position: under; }
			.monaco-editor .ghost-hidden { opacity: 0; font-size: 0; }
			.monaco-editor .zero-size { font-size: 0; }
			.monaco-editor .no-display { display: none; }
		`);
		const style = (className: string) => {
			const resolved = inlineResolver.resolveInlineStyle(className);
			return resolved && { ...resolved, id: undefined };
		};
		const red = { id: undefined, foreground: 0xff0000ff };
		const collapsed = { id: undefined, collapsed: true };
		assert.deepStrictEqual(
			['chip', 'boxed', 'padded', 'small', 'spaced', 'underlined', 'wavy', 'overlined', 'semibold', 'block', 'before', 'short-ghost', 'ghost-hidden', 'zero-size', 'no-display'].map(style),
			[
				red, red, red, { ...red, fontSize: 9 }, red, red, undefined, undefined, { id: undefined, bold: true }, red, undefined,
				{ id: undefined, foreground: 0xffffff80, italic: true, lines: { underline: true, strikethrough: false, style: 'dotted' } },
				collapsed, collapsed, collapsed,
			],
		);
	});

	test('resolves the underlines and line-throughs of deprecated symbols and links', () => {
		const inlineResolver = resolver(`
			.monaco-editor .mtk1 { color: rgb(200, 200, 200); }
			.monaco-editor.showDeprecated .deprecated { text-decoration: line-through; text-decoration-color: rgb(212, 212, 212); }
			.monaco-editor .link { text-decoration: underline; text-underline-position: under; }
			.monaco-editor .active-link { text-decoration: underline; text-underline-position: under; color: rgb(0, 0, 255) !important; }
			.monaco-editor .invisible-lines { text-decoration: underline line-through; text-underline-position: under; text-decoration-color: transparent; }
		`);
		const style = (className: string) => {
			const resolved = inlineResolver.resolveInlineStyle(className);
			return resolved && { ...resolved, id: undefined };
		};

		assert.strictEqual(style('deprecated'), undefined, 'without showDeprecated');
		editorRoot.classList.add('showDeprecated');
		inlineResolver.clear();
		assert.deepStrictEqual({
			deprecated: style('deprecated'),
			link: style('link'),
			activeLink: style('active-link'),
			invisibleLines: style('invisible-lines'),
		}, {
			deprecated: { id: undefined, lines: { underline: false, strikethrough: true, color: 0xd4d4d4ff } },
			// `currentcolor` lines follow the text color.
			link: { id: undefined, lines: { underline: true, strikethrough: false } },
			activeLink: { id: undefined, foreground: 0x0000ffff, lines: { underline: true, strikethrough: false } },
			invisibleLines: { id: undefined, lines: { underline: false, strikethrough: false } },
		});
	});

	test('resolves the mouse cursor inline decorations set on token spans', () => {
		// As in a notebook cell, whose row sets `cursor: default` around the editor.
		editorRoot.style.cursor = 'default';
		const cursorResolver = resolver(`
			.monaco-mouse-cursor-text { cursor: text; }
			.monaco-editor .mtk1 { color: rgb(200, 200, 200); }
			.monaco-editor .goto-definition-link { text-decoration: underline; cursor: pointer; }
			.monaco-editor .detected-link-active { cursor: pointer; }
			.monaco-editor .hint-with-edits { cursor: default; }
			.monaco-editor .bracket { color: rgb(255, 0, 0); }
			.monaco-editor .detected-link-active.plain-link { cursor: inherit; }
		`);
		assert.deepStrictEqual({
			definition: cursorResolver.resolveMouseCursor('goto-definition-link'),
			link: cursorResolver.resolveMouseCursor('detected-link detected-link-active'),
			hintWithEdits: cursorResolver.resolveMouseCursor('hint-with-edits'),
			bracket: cursorResolver.resolveMouseCursor('bracket'),
			// Overlapping decorations combine their classes on one span, as in the DOM.
			combined: cursorResolver.resolveMouseCursor('bracket goto-definition-link'),
			cascade: cursorResolver.resolveMouseCursor('detected-link-active plain-link'),
		}, {
			definition: 'pointer',
			link: 'pointer',
			hintWithEdits: 'default',
			bracket: undefined,
			combined: 'pointer',
			cascade: undefined,
		});
	});

	test('resolves before and after content to labels in the editor font', () => {
		const labelResolver = resolver(`
			.monaco-editor .view-lines { white-space: nowrap; }
			.monaco-editor .folded:after { color: rgb(1, 2, 3); margin: 0.1em 0.2em 0 0.2em; content: "\\22EF"; line-height: 1em; }
			.monaco-editor .described::after { content: ' (Current Change)'; color: rgba(255, 255, 255, 0.5); font-style: italic; font-weight: bold; opacity: 0.5; }
			.monaco-editor .quoted::before { content: "a\\"b" 'c\\\\d'; color: rgb(0, 0, 255); }
			.monaco-editor .boxed::after { content: 'x'; background-color: red; }
			.monaco-editor .small::after { content: 'x'; font-size: 9px; }
			.monaco-editor .underlined::after { content: 'x'; text-decoration: underline; }
			.monaco-editor .absolute::after { content: 'x'; position: absolute; }
			.monaco-editor .block::after { content: 'x'; display: inline-block; }
			.monaco-editor .icon::after { content: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>"); }
			.monaco-editor .empty::after { content: ''; }
			.monaco-editor .padded-span { padding-left: 4px; }
			.monaco-editor .padded-span::after { content: 'x'; }
		`);
		labelResolver.setFontInfo(createBareFontInfoFromRawSettings({ fontFamily: 'monospace', fontSize: 10, lineHeight: 20 }, 1, true));
		const generation = labelResolver.labelGeneration;

		assert.deepStrictEqual({
			folded: labelResolver.resolveContentLabel('folded', '::after'),
			described: labelResolver.resolveContentLabel('described', '::after'),
			quoted: labelResolver.resolveContentLabel('quoted', '::before'),
		}, {
			folded: { text: '\u22ef', foreground: 0x010203ff, marginLeft: 2, marginRight: 2, collapsesWhiteSpace: true },
			described: { text: ' (Current Change)', foreground: 0xffffff40, bold: true, italic: true, marginLeft: 0, marginRight: 0, collapsesWhiteSpace: true },
			quoted: { text: 'a"bc\\d', foreground: 0x0000ffff, marginLeft: 0, marginRight: 0, collapsesWhiteSpace: true },
		});
		assert.strictEqual(labelResolver.resolveContentLabel('folded', '::before'), undefined, 'no ::before content');
		for (const className of ['boxed', 'small', 'underlined', 'absolute', 'block', 'icon', 'empty', 'padded-span', 'missing-rule']) {
			assert.strictEqual(labelResolver.resolveContentLabel(className, '::after'), undefined, className);
		}

		labelResolver.setFontInfo(createBareFontInfoFromRawSettings({ fontFamily: 'monospace', fontSize: 20, lineHeight: 20 }, 1, true));
		assert.notStrictEqual(labelResolver.labelGeneration, generation);
		assert.strictEqual(labelResolver.resolveContentLabel('folded', '::after')?.marginLeft, 4, 'em margins follow the font');
	});

	test('parses computed content strings and nothing else', () => {
		assert.deepStrictEqual([
			parseContentStrings('"\\22EF x"'),
			parseContentStrings('"a" "b" / "alt"'),
			parseContentStrings('"\\0"'),
			parseContentStrings('"a" attr(title)'),
			parseContentStrings('open-quote'),
			parseContentStrings('"unterminated'),
		], ['\u22efx', 'ab', '\ufffd', undefined, undefined, undefined]);
	});

	test('resolves inlay hint boxes and width-only space when the renderer draws inline boxes', () => {
		const font = createBareFontInfoFromRawSettings({ fontFamily: 'Menlo', fontSize: 14, lineHeight: 19 }, 1, true);
		// Inlay hints' CSS in the editor's font, with `editor.inlayHints.padding`:
		// their font family list starts with the editor's.
		const inlineResolver = resolver(`
			.monaco-editor .hint { color: rgb(0, 0, 255); background-color: rgb(40, 40, 40); font-size: 14px; font-family: ${font.getMassagedFontFamily()}, monospace; padding: 1px 3px; border-radius: 3px; vertical-align: middle; }
			.monaco-editor .other-font { background-color: rgb(40, 40, 40); font-family: Courier; }
			.monaco-editor .smaller { background-color: rgb(40, 40, 40); font-size: 12px; }
			.monaco-editor .bordered { background-color: rgb(40, 40, 40); border: 1px solid red; padding: 0 2px; }
			.monaco-editor .mixed-border { border-left: 2px solid red; border-right: 3px dashed red; border-bottom: 4px double red; }
			.monaco-editor .faded-box { background-color: rgb(40, 40, 40); opacity: 0.5; }
			.monaco-editor .hidden-box { background-color: rgb(40, 40, 40); padding-left: 2px; visibility: hidden; }
			.monaco-editor .gap { width: 4px; display: inline-block; }
			.monaco-editor .swatch { box-sizing: border-box; width: 0.8em; margin: 0.1em 0.2em 0 0.2em; display: inline-block; border: 1px solid red; }
		`);
		inlineResolver.setFontInfo(font);
		assert.strictEqual(inlineResolver.resolveInlineStyle('bordered'), undefined, 'renderer without inline boxes');
		assert.strictEqual(inlineResolver.resolveInlineWidth('gap'), undefined, 'renderer without inline boxes');

		inlineResolver.inlineBoxes = true;
		const style = (className: string) => {
			const resolved = inlineResolver.resolveInlineStyle(className);
			return resolved && { ...resolved, id: undefined };
		};
		const box = { paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0, radii: [0, 0, 0, 0] };
		assert.deepStrictEqual({
			hint: style('hint'),
			otherFont: style('other-font'),
			smaller: style('smaller'),
			bordered: style('bordered'),
			mixedBorder: style('mixed-border'),
			fadedBox: style('faded-box'),
			hiddenBox: style('hidden-box'),
		}, {
			hint: {
				id: undefined,
				foreground: 0x0000ffff,
				box: { background: 0x282828ff, paddingLeft: 3, paddingRight: 3, paddingTop: 1, paddingBottom: 1, radii: [3, 3, 3, 3], verticalAlign: 'middle' },
			},
			// Boxes on the baseline keep their text's font.
			otherFont: { id: undefined, box: { ...box, background: 0x282828ff }, fontFamily: 'Courier' },
			smaller: { id: undefined, box: { ...box, background: 0x282828ff }, fontSize: 12 },
			// A solid border in one color is drawn, outside the padding.
			bordered: { id: undefined, box: { ...box, background: 0x282828ff, paddingLeft: 2, paddingRight: 2, borderWidths: [1, 1, 1, 1], borderColor: 0xff0000ff } },
			// Other borders only take their space.
			mixedBorder: { id: undefined, box: { ...box, borderWidths: [0, 3, 4, 2] } },
			fadedBox: { id: undefined, opacity: 0.5, box: { ...box, background: 0x28282880 } },
			hiddenBox: { id: undefined, opacity: 0, box: { ...box, paddingLeft: 2 } },
		});
		assert.deepStrictEqual(
			[inlineResolver.resolveInlineWidth('gap'), inlineResolver.resolveInlineWidth('swatch')?.toFixed(1)],
			[4, (14 * 1.2).toFixed(1)],
		);
	});

	test('resolves fixed-size inline-blocks such as color swatches when the renderer draws inline blocks', () => {
		// The color picker's swatch CSS (with a whole-pixel border) and a
		// decoration's background color.
		const inlineResolver = resolver(`
			.monaco-editor .color { background-color: rgb(188, 190, 196); }
			.monaco-editor .swatch { border: solid 1px #eee; box-sizing: border-box; margin: 0.1em 0.2em 0; width: 0.8em; height: 0.8em; line-height: 0.8em; display: inline-block; }
			.monaco-editor .content-box { display: inline-block; width: 10px; height: 8px; line-height: 8px; padding: 1px 2px; border: 1px solid red; }
			.monaco-editor .auto-size { display: inline-block; background-color: red; }
			.monaco-editor .normal-line { display: inline-block; width: 10px; height: 10px; line-height: normal; background-color: red; }
			.monaco-editor .middle { display: inline-block; width: 10px; height: 10px; line-height: 10px; vertical-align: middle; background-color: red; }
		`);
		inlineResolver.setFontInfo(createBareFontInfoFromRawSettings({ fontFamily: 'Menlo', fontSize: 14, lineHeight: 19 }, 1, true));
		inlineResolver.inlineBoxes = true;
		const block = (className: string) => {
			const block = inlineResolver.resolveInlineStyle(className)?.block;
			return block && { ...block, id: undefined };
		};
		assert.strictEqual(block('color swatch'), undefined, 'renderer without inline blocks');

		inlineResolver.inlineBlocks = true;
		const swatch = inlineResolver.resolveInlineStyle('color swatch');
		assert.deepStrictEqual({
			// Inline, it stays the box it was around the text.
			swatch: swatch && { ...swatch, id: undefined, block: undefined },
			swatchBlock: block('color swatch'),
			contentBox: block('content-box'),
			autoSize: block('auto-size'),
			normalLine: block('normal-line'),
			middle: block('middle'),
		}, {
			swatch: {
				id: undefined,
				box: { background: 0xbcbec4ff, paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0, radii: [0, 0, 0, 0], borderWidths: [1, 1, 1, 1], borderColor: 0xeeeeeeff },
				block: undefined,
			},
			// Its text collapses, and its 0.8em border box less the border is
			// its content width, as right padding.
			swatchBlock: {
				id: undefined,
				collapsed: true,
				box: { background: 0xbcbec4ff, paddingLeft: 0, paddingRight: 11.2 - 2, paddingTop: 0, paddingBottom: 0, radii: [0, 0, 0, 0], borderWidths: [1, 1, 1, 1], borderColor: 0xeeeeeeff, height: 11.2, lineHeight: 11.2 },
				margins: [2.8, 2.8],
			},
			contentBox: {
				id: undefined,
				collapsed: true,
				box: { paddingLeft: 2, paddingRight: 2 + 10, paddingTop: 1, paddingBottom: 1, radii: [0, 0, 0, 0], borderWidths: [1, 1, 1, 1], borderColor: 0xff0000ff, height: 12, lineHeight: 8 },
			},
			// Sizes that depend on layout or on the font, and other alignments.
			autoSize: undefined,
			normalLine: undefined,
			middle: undefined,
		});
	});

	test('resolves font family and size changes to token fonts', () => {
		// TextMate `fontSize` rules scale `--editor-font-size`, which the editor sets.
		editorRoot.style.setProperty('--editor-font-size', '10px');
		const inlineResolver = resolver(`
			.monaco-editor .heading { font-size: calc(var(--editor-font-size) * 2); color: rgb(255, 204, 0); }
			.monaco-editor .serif { font-family: Georgia, serif; }
			.monaco-editor .boxed { font-size: 20px; background-color: rgb(40, 40, 40); }
			.monaco-editor .middle { font-size: 20px; background-color: rgb(40, 40, 40); vertical-align: middle; }
		`);
		inlineResolver.setFontInfo(createBareFontInfoFromRawSettings({ fontFamily: 'monospace', fontSize: 10, lineHeight: 20 }, 1, true));
		inlineResolver.inlineBoxes = true;
		const style = (className: string) => {
			const resolved = inlineResolver.resolveInlineStyle(className);
			return resolved && { ...resolved, id: undefined };
		};
		const box = { background: 0x282828ff, paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0, radii: [0, 0, 0, 0] };
		assert.deepStrictEqual({
			heading: style('heading'),
			serif: style('serif'),
			boxed: style('boxed'),
			middle: style('middle'),
		}, {
			heading: { id: undefined, foreground: 0xffcc00ff, fontSize: 20 },
			serif: { id: undefined, fontFamily: 'Georgia, serif' },
			boxed: { id: undefined, box, fontSize: 20 },
			// Middle alignment follows the editor's font, so the text keeps it.
			middle: { id: undefined, box: { ...box, verticalAlign: 'middle' } },
		});
	});
});
