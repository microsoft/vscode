/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { getWindow } from '../../../../../base/browser/dom.js';
import { basicMarkupHtmlTags, defaultAllowedAttrs, safeSetInnerHtml } from '../../../../../base/browser/domSanitize.js';
import { renderMarkdown } from '../../../../../base/browser/markdownRenderer.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import type * as marked from '../../../../../base/common/marked/marked.js';
import { assertSnapshot } from '../../../../../base/test/common/snapshot.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { MarkedKatexSupport } from '../../browser/markedKatexSupport.js';
import { MarkedKatexExtension } from '../../common/markedKatexExtension.js';


suite('Markdown Katex Support Test', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => {
		// `loadExtension` adds the KaTeX stylesheet to the document, so remove it again. Its rules cannot be read in
		// the unit tests (it has another origin), which breaks the later tests that read the rules of every stylesheet.
		for (const element of [...getWindow(document).document.head.children]) {
			if (element.classList.contains('katex')) {
				element.remove();
			}
		}
	});

	async function renderMarkdownWithKatex(str: string | MarkdownString, options: MarkedKatexExtension.MarkedKatexOptions = { backslashDelimiters: true }) {
		const katex = await MarkedKatexSupport.loadExtension(getWindow(document), options);
		const markdown = typeof str === 'string' ? new MarkdownString(str) : str;
		const rendered = store.add(renderMarkdown(markdown, {
			sanitizerConfig: MarkedKatexSupport.getSanitizerOptions({
				allowedTags: basicMarkupHtmlTags,
				allowedAttributes: defaultAllowedAttrs,
			}),
			markedExtensions: [katex],
		}));
		return rendered;
	}

	async function inspectLatex(str: string | MarkdownString, options: MarkedKatexExtension.MarkedKatexOptions = { backslashDelimiters: true }) {
		const rendered = await renderMarkdownWithKatex(str, options);
		const clone = rendered.element.cloneNode(true) as HTMLElement;
		for (const el of clone.querySelectorAll('.vscode-katex-container')) {
			el.replaceWith(el.querySelector('.katex-display') ? `<block:${el.getAttribute('data-latex')}>` : `<inline:${el.getAttribute('data-latex')}>`);
		}
		return {
			latex: [...rendered.element.querySelectorAll('.vscode-katex-container')].map(el => ({
				formula: el.getAttribute('data-latex'),
				display: !!el.querySelector('.katex-display'),
			})),
			paragraphs: rendered.element.querySelectorAll('p').length,
			rendered: clone.textContent?.trim(),
		};
	}

	test('Basic inline equation', async () => {
		const rendered = await renderMarkdownWithKatex('Hello $\\frac{1}{2}$ World!');
		assert.ok(rendered.element.innerHTML.includes('katex'));
		await assertSnapshot(rendered.element.innerHTML);
	});

	test('Should support inline equation wrapped in parans', async () => {
		const rendered = await renderMarkdownWithKatex('Hello ($\\frac{1}{2}$) World!');
		assert.ok(rendered.element.innerHTML.includes('katex'));
		await assertSnapshot(rendered.element.innerHTML);
	});

	test('Should support blocks immediately after paragraph', async () => {
		const rendered = await renderMarkdownWithKatex([
			'Block example:',
			'$$',
			'\\int_{-\\infty}^{\\infty} e^{-x^2} dx = \\sqrt{\\pi}',
			'$$',
		].join('\n'));
		assert.ok(rendered.element.innerHTML.includes('katex'));
		await assertSnapshot(rendered.element.innerHTML);
	});

	test('Should not render math when dollar sign is preceded by word character', async () => {
		const rendered = await renderMarkdownWithKatex('for ($i = 1; $i -le 20; $i++) { echo "hello world"; Start-Sleep 1 }');
		assert.ok(!rendered.element.innerHTML.includes('katex'));
		await assertSnapshot(rendered.element.innerHTML);
	});

	test('Should not render math when dollar sign is followed by word character', async () => {
		const rendered = await renderMarkdownWithKatex('The cost is $10dollars for this item');
		assert.ok(!rendered.element.innerHTML.includes('katex'));
		await assertSnapshot(rendered.element.innerHTML);
	});

	test('Should still render math with special characters around dollars', async () => {
		const rendered = await renderMarkdownWithKatex('Hello ($\\frac{1}{2}$) and [$x^2$] work fine');
		assert.ok(rendered.element.innerHTML.includes('katex'));
		await assertSnapshot(rendered.element.innerHTML);
	});

	test('Should still render math at start and end of line', async () => {
		const rendered = await renderMarkdownWithKatex('$\\frac{1}{2}$ at start, and at end $x^2$');
		assert.ok(rendered.element.innerHTML.includes('katex'));
		await assertSnapshot(rendered.element.innerHTML);
	});

	test('Should not render math when dollar signs appear in jQuery expressions', async () => {
		const rendered = await renderMarkdownWithKatex('$.getJSON, $.ajax, $.get and $("#dialogDetalleZona").dialog(...) / $("#dialogDetallePDC").dialog(...)');
		assert.ok(!rendered.element.innerHTML.includes('katex'));
		await assertSnapshot(rendered.element.innerHTML);
	});

	test('Should only allow relative positioning in math styles', () => {
		const config = MarkedKatexSupport.getSanitizerOptions({ allowedTags: basicMarkupHtmlTags, allowedAttributes: defaultAllowedAttrs });
		const element = document.createElement('div');
		safeSetInnerHtml(element, '<span style="position: fixed; top: 1px">a</span><span style="position: absolute">b</span><span style="position: relative; top: 1px">c</span>', {
			allowedTags: config.allowedTags,
			allowedAttributes: config.allowedAttributes,
		});
		assert.deepStrictEqual([...element.querySelectorAll('span')].map(e => e.getAttribute('style')), ['top: 1px', '', 'position: relative; top: 1px']);
	});

	test('Should show math that fails to render as text, not as HTML', async () => {
		const rendered = await renderMarkdownWithKatex('$\\undefinedcommand <span class="monaco-button" style="position: relative; top: -40px">x</span>$');
		assert.deepStrictEqual({
			elements: rendered.element.querySelectorAll('p *').length,
			text: rendered.element.textContent,
		}, {
			elements: 0,
			text: '$\\undefinedcommand <span class="monaco-button" style="position: relative; top: -40px">x</span>$',
		});
	});

	test('Should support LaTeX inline syntax \\( ... \\)', async () => {
		const rendered = await renderMarkdownWithKatex('Hello \\( \\frac{1}{2} \\) World!');
		assert.ok(rendered.element.innerHTML.includes('katex'));
		const container = rendered.element.querySelector('.vscode-katex-container');
		assert.strictEqual(container?.getAttribute('data-latex'), '\\frac{1}{2}');
		assert.ok(!rendered.element.querySelector('.katex-display'));
		await assertSnapshot(rendered.element.innerHTML);
	});

	test('Should support LaTeX inline syntax wrapped in parans', async () => {
		const rendered = await renderMarkdownWithKatex('Hello (\\( \\frac{1}{2} \\)) World!');
		assert.ok(rendered.element.innerHTML.includes('katex'));
		const container = rendered.element.querySelector('.vscode-katex-container');
		assert.strictEqual(container?.getAttribute('data-latex'), '\\frac{1}{2}');
		assert.ok(!rendered.element.querySelector('.katex-display'));
		await assertSnapshot(rendered.element.innerHTML);
	});

	test('Should support LaTeX display syntax \\[ ... \\] block', async () => {
		const rendered = await renderMarkdownWithKatex([
			'Block example:',
			'\\[',
			'\\int_{-\\infty}^{\\infty} e^{-x^2} dx = \\sqrt{\\pi}',
			'\\]',
		].join('\n'));
		assert.ok(rendered.element.innerHTML.includes('katex'));
		const container = rendered.element.querySelector('.vscode-katex-container');
		assert.strictEqual(container?.getAttribute('data-latex'), '\\int_{-\\infty}^{\\infty} e^{-x^2} dx = \\sqrt{\\pi}');
		assert.ok(rendered.element.querySelector('.katex-display'));
		await assertSnapshot(rendered.element.innerHTML);
	});

	test('Should support LaTeX display syntax inline in paragraph', async () => {
		const rendered = await renderMarkdownWithKatex('The formula is \\[ E = mc^2 \\] and so on.');
		assert.ok(rendered.element.innerHTML.includes('katex'));
		const container = rendered.element.querySelector('.vscode-katex-container');
		assert.strictEqual(container?.getAttribute('data-latex'), 'E = mc^2');
		assert.ok(rendered.element.querySelector('.katex-display'));
		await assertSnapshot(rendered.element.innerHTML);
	});

	test('Should not render math when LaTeX delimiters are escaped', async () => {
		const rendered = await renderMarkdownWithKatex('This is not \\\\( math \\\\) and this is not \\\\[ math \\\\]');
		assert.ok(!rendered.element.innerHTML.includes('katex'));
		await assertSnapshot(rendered.element.innerHTML);
	});

	test('Should render multiple dollar expressions preceded by word characters', async () => {
		const rendered = await renderMarkdownWithKatex('A$x$ and B$y$');
		const latex = [...rendered.element.querySelectorAll('.vscode-katex-container')].map(el => el.getAttribute('data-latex'));
		assert.deepStrictEqual(latex, ['x', 'y']);
	});

	test('Should support LaTeX delimiters only when opted in and handle escapes, parity, trailing prose, and character references', async () => {
		const cases: {
			markdown: string;
			options?: MarkedKatexExtension.MarkedKatexOptions;
			expected: { latex: { formula: string; display: boolean }[]; paragraphs: number; rendered: string };
		}[] = [
				// Default mode keeps backslash delimiters literal while preserving $ / $$
				{
					markdown: 'Cost $x + y$ and \\(x\\) and \\[y\\]',
					options: {},
					expected: { latex: [{ formula: 'x + y', display: false }], paragraphs: 1, rendered: 'Cost <inline:x + y> and (x) and [y]' },
				},
				{
					markdown: 'Explicitly off \\(x\\) and \\[42\\]',
					options: { backslashDelimiters: false },
					expected: { latex: [], paragraphs: 1, rendered: 'Explicitly off (x) and [42]' },
				},
				// Numeric and short authored formulas work without label-classifier guesswork
				{
					markdown: 'Values \\(42\\), \\[42\\], and \\[AB\\]',
					expected: {
						latex: [{ formula: '42', display: false }, { formula: '42', display: true }, { formula: 'AB', display: true }],
						paragraphs: 1,
						rendered: 'Values <inline:42>, <block:42>, and <block:AB>',
					},
				},
				// Trailing prose and punctuation after valid closers
				{
					markdown: 'the \\(n\\)th term and arr\\[0\\]th',
					expected: { latex: [{ formula: 'n', display: false }], paragraphs: 1, rendered: 'the <inline:n>th term and arr[0]th' },
				},
				{
					markdown: '\\[\nx + y\n\\].\nNext',
					expected: { latex: [{ formula: 'x + y', display: true }], paragraphs: 1, rendered: '<block:x + y>\n.\nNext' },
				},
				// Empty delimiters, adjacent display blocks, and delimiter-aware escaping
				{
					markdown: '\\(\\) and \\(x\\)',
					expected: { latex: [{ formula: 'x', display: false }], paragraphs: 1, rendered: '() and <inline:x>' },
				},
				{
					markdown: '\\[\\] and \\[x\\]',
					expected: { latex: [{ formula: 'x', display: true }], paragraphs: 1, rendered: '[] and <block:x>' },
				},
				{
					markdown: '\\[x\\] and \\[y\\]',
					expected: { latex: [{ formula: 'x', display: true }, { formula: 'y', display: true }], paragraphs: 1, rendered: '<block:x> and <block:y>' },
				},
				{
					markdown: '\\[x\\] and then\n\\[y\\]',
					expected: { latex: [{ formula: 'x', display: true }, { formula: 'y', display: true }], paragraphs: 1, rendered: '<block:x> and then<block:y>' },
				},
				{
					markdown: '\\(a \\\\ (b)\\)',
					expected: { latex: [{ formula: 'a \\\\ (b)', display: false }], paragraphs: 1, rendered: '<inline:a \\\\ (b)>' },
				},
				{
					markdown: '\\(x\\\\\\) and \\(y\\)',
					expected: { latex: [{ formula: 'x\\\\', display: false }, { formula: 'y', display: false }], paragraphs: 1, rendered: '<inline:x\\\\> and <inline:y>' },
				},
				{
					markdown: '\\(x\\\\) and \\(y\\)',
					expected: { latex: [{ formula: 'y', display: false }], paragraphs: 1, rendered: '(x\\) and <inline:y>' },
				},
				{
					markdown: '\\(line 1\nline 2\\) and \\(unclosed and \\(x\\)',
					expected: { latex: [{ formula: 'x', display: false }], paragraphs: 1, rendered: '(line 1\nline 2) and (unclosed and <inline:x>' },
				},
				// Backslash parity
				{
					markdown: '\\\\[x\\]',
					expected: { latex: [], paragraphs: 1, rendered: '\\[x]' },
				},
				{
					markdown: '\\\\(x\\)',
					expected: { latex: [], paragraphs: 1, rendered: '\\(x)' },
				},
				{
					markdown: 'Line 1\n\\\\[x\\]',
					expected: { latex: [], paragraphs: 1, rendered: 'Line 1\n\\[x]' },
				},
				{
					markdown: '\\\\\\(x\\) and \\\\\\\\(y\\)',
					expected: { latex: [{ formula: 'x', display: false }], paragraphs: 1, rendered: '\\<inline:x> and \\\\(y)' },
				},
				// Character references protect literal fragments next to authored math
				{
					markdown: 'See \\(x\\) and &#40;OK&#41; &#91;1&#93;',
					expected: { latex: [{ formula: 'x', display: false }], paragraphs: 1, rendered: 'See <inline:x> and (OK) [1]' },
				},
			];

		for (const testCase of cases) {
			assert.deepStrictEqual(
				await inspectLatex(testCase.markdown, testCase.options),
				testCase.expected,
				testCase.markdown,
			);
		}
	});

	test('Should omit inline dollar start hint when input has no dollar sign', async () => {
		const noDollarExt = await MarkedKatexSupport.loadExtension(getWindow(document), { backslashDelimiters: true, enableDollarHint: false });
		const inlineWithoutHint = noDollarExt.extensions?.find((e): e is marked.TokenizerExtension => e.name === 'inlineKatex');
		assert.strictEqual(inlineWithoutHint?.start, undefined);

		const withDollarExt = await MarkedKatexSupport.loadExtension(getWindow(document), { backslashDelimiters: true, enableDollarHint: true });
		const inlineWithHint = withDollarExt.extensions?.find((e): e is marked.TokenizerExtension => e.name === 'inlineKatex');
		assert.strictEqual(typeof inlineWithHint?.start, 'function');

		const backslashOnly = Array.from({ length: 32 }, (_, i) => `term \\(x_${i}\\) prose`).join(' ');
		const result = await inspectLatex(backslashOnly, { backslashDelimiters: true, enableDollarHint: false });
		assert.strictEqual(result.latex.length, 32);
		assert.strictEqual(result.latex[0].formula, 'x_0');
		assert.strictEqual(result.latex[31].formula, 'x_31');
	});

	test('Should render complex LaTeX inside GFM containers, keep code literal, and sanitize streaming/error inputs', async () => {
		const katexStrict = await MarkedKatexSupport.loadExtension(getWindow(document), { backslashDelimiters: true });
		const katexLenient = await MarkedKatexSupport.loadExtension(getWindow(document), { throwOnError: false, backslashDelimiters: true });
		const render = (markdown: string, opts?: { fillInIncompleteTokens?: boolean; lenient?: boolean }) => {
			const rendered = store.add(renderMarkdown(new MarkdownString(markdown), {
				sanitizerConfig: MarkedKatexSupport.getSanitizerOptions({
					allowedTags: basicMarkupHtmlTags,
					allowedAttributes: defaultAllowedAttrs,
				}),
				markedOptions: { gfm: true, breaks: true },
				fillInIncompleteTokens: opts?.fillInIncompleteTokens,
				markedExtensions: [opts?.lenient ? katexLenient : katexStrict],
			}));
			return rendered;
		};

		const gfmMarkdown = [
			'Compute:',
			'\\[',
			'f(x) = \\begin{cases} x^2 & x \\ge 0 \\\\ -x & x < 0 \\end{cases}',
			'\\]',
			'> Derive \\(A = \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}\\)',
			'- Item \\(a^2 + b^2 = c^2\\)',
			'',
			'| Escaped | Math |',
			'|---|---|',
			'| &#91;1&#93; | \\[x^2\\] |',
			'',
			'中文\\(u + v\\)中文 and `\\(code\\)`',
			'```',
			'\\[',
			'not_math',
			'\\]',
			'```',
		].join('\n');
		const gfmRendered = render(gfmMarkdown);
		assert.deepStrictEqual(
			[...gfmRendered.element.querySelectorAll('.vscode-katex-container')].map(el => el.getAttribute('data-latex')),
			[
				'f(x) = \\begin{cases} x^2 & x \\ge 0 \\\\ -x & x < 0 \\end{cases}',
				'A = \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}',
				'a^2 + b^2 = c^2',
				'x^2',
				'u + v',
			]
		);
		assert.ok(gfmRendered.element.querySelector('.katex-display'));
		assert.strictEqual(gfmRendered.element.querySelectorAll('table .vscode-katex-container').length, 1);

		const streamedTarget = 'Intro \\(E = mc^2\\) and block:\n\\[\nx^2 + y^2 = z^2\n\\]';
		for (let i = 1; i <= streamedTarget.length; i++) {
			const partial = render(streamedTarget.slice(0, i), { fillInIncompleteTokens: true });
			assert.strictEqual(partial.element.querySelectorAll('script, img').length, 0);
			if (i === streamedTarget.length) {
				assert.deepStrictEqual(
					[...partial.element.querySelectorAll('.vscode-katex-container')].map(el => el.getAttribute('data-latex')),
					['E = mc^2', 'x^2 + y^2 = z^2']
				);
			}
		}

		for (const lenient of [false, true]) {
			const xss = render('\\(\\unknownmacro{<img src=x onerror=alert(1)>}\\) and \\[<script>alert(1)</script>\\]', { lenient });
			const hasInlineEventAttr = [...xss.element.querySelectorAll('*')].some(el => [...el.attributes].some(attr => /^on/i.test(attr.name)));
			assert.deepStrictEqual({
				scripts: xss.element.querySelectorAll('script').length,
				imgs: xss.element.querySelectorAll('img').length,
				eventHandlers: hasInlineEventAttr,
			}, { scripts: 0, imgs: 0, eventHandlers: false });
		}
	});
});

