/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { getWindow } from '../../../../../base/browser/dom.js';
import { basicMarkupHtmlTags, defaultAllowedAttrs, safeSetInnerHtml } from '../../../../../base/browser/domSanitize.js';
import { renderMarkdown } from '../../../../../base/browser/markdownRenderer.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { assertSnapshot } from '../../../../../base/test/common/snapshot.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { MarkedKatexSupport } from '../../browser/markedKatexSupport.js';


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

	async function renderMarkdownWithKatex(str: string) {
		const katex = await MarkedKatexSupport.loadExtension(getWindow(document), {});
		const rendered = store.add(renderMarkdown(new MarkdownString(str), {
			sanitizerConfig: MarkedKatexSupport.getSanitizerOptions({
				allowedTags: basicMarkupHtmlTags,
				allowedAttributes: defaultAllowedAttrs,
			}),
			markedExtensions: [katex],
		}));
		return rendered;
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

	test('Should handle empty delimiters and delimiter-aware escaping without merging formulas', async () => {
		const renderLatex = async (markdown: string) => {
			const rendered = await renderMarkdownWithKatex(markdown);
			const clone = rendered.element.cloneNode(true) as HTMLElement;
			for (const el of clone.querySelectorAll('.vscode-katex-container')) {
				el.replaceWith(el.querySelector('.katex-display') ? `<block:${el.getAttribute('data-latex')}>` : `<inline:${el.getAttribute('data-latex')}>`);
			}
			return {
				latex: [...rendered.element.querySelectorAll('.vscode-katex-container')].map(el => ({
					formula: el.getAttribute('data-latex'),
					display: !!el.querySelector('.katex-display'),
				})),
				rendered: clone.textContent?.trim(),
			};
		};

		assert.deepStrictEqual(await Promise.all([
			renderLatex('\\(\\) and \\(x\\)'),
			renderLatex('\\[\\] and \\[x\\]'),
			renderLatex('\\[x\\] and \\[y\\]'),
			renderLatex('\\[x\\] and then\n\\[y\\]'),
			renderLatex('\\(a \\\\ (b)\\)'),
			renderLatex('\\(x\\\\\\) and \\(y\\)'),
			renderLatex('\\(x\\\\) and \\(y\\)'),
		]), [
			{ latex: [{ formula: 'x', display: false }], rendered: '() and <inline:x>' },
			{ latex: [{ formula: 'x', display: true }], rendered: '[] and <block:x>' },
			{ latex: [{ formula: 'x', display: true }, { formula: 'y', display: true }], rendered: '<block:x> and <block:y>' },
			{ latex: [{ formula: 'x', display: true }, { formula: 'y', display: true }], rendered: '<block:x> and then<block:y>' },
			{ latex: [{ formula: 'a \\\\ (b)', display: false }], rendered: '<inline:a \\\\ (b)>' },
			{ latex: [{ formula: 'x\\\\', display: false }, { formula: 'y', display: false }], rendered: '<inline:x\\\\> and <inline:y>' },
			{ latex: [{ formula: 'y', display: false }], rendered: '(x\\) and <inline:y>' },
		]);
	});

	test('Should respect backslash parity for inline and block LaTeX delimiters', async () => {
		const inspect = async (markdown: string) => {
			const rendered = await renderMarkdownWithKatex(markdown);
			const clone = rendered.element.cloneNode(true) as HTMLElement;
			for (const el of clone.querySelectorAll('.vscode-katex-container')) {
				el.replaceWith(el.querySelector('.katex-display') ? `<block:${el.getAttribute('data-latex')}>` : `<inline:${el.getAttribute('data-latex')}>`);
			}
			return {
				latex: [...rendered.element.querySelectorAll('.vscode-katex-container')].map(el => el.getAttribute('data-latex')),
				paragraphs: rendered.element.querySelectorAll('p').length,
				rendered: clone.textContent?.trim(),
			};
		};

		assert.deepStrictEqual(await Promise.all([
			inspect('\\\\[x\\]'),
			inspect('\\\\(x\\)'),
			inspect('Line 1\n\\\\[x\\]'),
			inspect('\\\\\\(x\\)'),
			inspect('\\\\\\\\(x\\)'),
		]), [
			{ latex: [], paragraphs: 1, rendered: '\\[x]' },
			{ latex: [], paragraphs: 1, rendered: '\\(x)' },
			{ latex: [], paragraphs: 1, rendered: 'Line 1\n\\[x]' },
			{ latex: ['x'], paragraphs: 1, rendered: '\\<inline:x>' },
			{ latex: [], paragraphs: 1, rendered: '\\\\(x)' },
		]);
	});

	test('Should preserve Markdown-escaped user text while rendering model-authored math', async () => {
		const katex = await MarkedKatexSupport.loadExtension(getWindow(document), {});
		const render = (markdown: MarkdownString) => {
			const rendered = store.add(renderMarkdown(markdown, {
				sanitizerConfig: MarkedKatexSupport.getSanitizerOptions({
					allowedTags: basicMarkupHtmlTags,
					allowedAttributes: defaultAllowedAttrs,
				}),
				markedExtensions: [katex],
			}));
			const clone = rendered.element.cloneNode(true) as HTMLElement;
			for (const el of clone.querySelectorAll('.vscode-katex-container')) {
				el.replaceWith(el.querySelector('.katex-display') ? `<block:${el.getAttribute('data-latex')}>` : `<inline:${el.getAttribute('data-latex')}>`);
			}
			return {
				latex: [...rendered.element.querySelectorAll('.vscode-katex-container')].map(el => el.getAttribute('data-latex')),
				rendered: clone.textContent?.trim(),
			};
		};

		assert.deepStrictEqual([
			render(new MarkdownString().appendText('Retry (optional)')),
			render(new MarkdownString().appendText('[1]')),
			render(new MarkdownString('Retry \\(optional\\) and \\[1\\]')),
			render(new MarkdownString().appendText('(a + b) and (see details)')),
			render(new MarkdownString('Run f\\(x\\) and arr\\[0\\]')),
			render(new MarkdownString('\\[\n\\begin{aligned}\na &= b \\\\[4pt]\nc &= d\n\\end{aligned}\n\\]')),
			render(new MarkdownString('Compute \\(x\\), \\(x + y\\), and \\[E = mc^2\\]')),
		], [
			{ latex: [], rendered: 'Retry\u00a0(optional)' },
			{ latex: [], rendered: '[1]' },
			{ latex: [], rendered: 'Retry (optional) and [1]' },
			{ latex: [], rendered: '(a\u00a0+\u00a0b)\u00a0and\u00a0(see\u00a0details)' },
			{ latex: [], rendered: 'Run f(x) and arr[0]' },
			{ latex: ['\\begin{aligned}\na &= b \\\\[4pt]\nc &= d\n\\end{aligned}'], rendered: '<block:\\begin{aligned}\na &= b \\\\[4pt]\nc &= d\n\\end{aligned}>' },
			{ latex: ['x', 'x + y', 'E = mc^2'], rendered: 'Compute <inline:x>, <inline:x + y>, and <block:E = mc^2>' },
		]);
	});

	test('Should bound inline LaTeX patterns to single lines and skip unfinished openers', async () => {
		const renderedCrossLine = await renderMarkdownWithKatex('\\(line 1\nline 2\\)');
		assert.deepStrictEqual({
			crossLineLatex: renderedCrossLine.element.querySelectorAll('.vscode-katex-container').length,
			unfinishedLatex: [...(await renderMarkdownWithKatex('\\(unclosed and \\(x\\)')).element.querySelectorAll('.vscode-katex-container')].map(e => e.getAttribute('data-latex')),
		}, {
			crossLineLatex: 0,
			unfinishedLatex: ['x'],
		});
	});

	test('Should preserve escaped UI punctuation patterns while rendering real math subscripts and differences', async () => {
		const katex = await MarkedKatexSupport.loadExtension(getWindow(document), {});
		const render = (markdown: MarkdownString) => {
			const rendered = store.add(renderMarkdown(markdown, {
				sanitizerConfig: MarkedKatexSupport.getSanitizerOptions({
					allowedTags: basicMarkupHtmlTags,
					allowedAttributes: defaultAllowedAttrs,
				}),
				markedOptions: { gfm: true, breaks: true },
				markedExtensions: [katex],
			}));
			return {
				latex: [...rendered.element.querySelectorAll('.vscode-katex-container')].map(el => el.getAttribute('data-latex')),
				hasKatex: !!rendered.element.querySelector('.katex'),
			};
		};

		const literalSamples = [
			'(etc.)',
			'(v1.2)',
			'(1.2.3)',
			'(foo_bar)',
			'(exit_code_1)',
			'(a_b.ts)',
			'(file.ts)',
			'(utf-8)',
			'(phase-2)',
			'(read-only)',
			'(#123)',
			'(Done!)',
			'(arr[0])',
			'(see [1])',
			'[f(x)]',
			'[see (optional)]',
			'[1]',
			'[1.2]',
			'[1.2.3]',
			'[foo_bar]',
			'[file.ts]',
			'[#123]',
			'[v1-v2]',
			'[1\u20133]',
			'[Done!]',
			'[optional]',
		];
		for (const sample of literalSamples) {
			assert.deepStrictEqual(render(new MarkdownString().appendText(sample)), { latex: [], hasKatex: false }, `Expected literal text for appendText(${sample})`);
		}

		assert.deepStrictEqual([
			render(new MarkdownString('\\(n-1\\) and \\(a-b\\)')),
			render(new MarkdownString('\\(total - discount\\) and \\[revenue - cost\\]')),
			render(new MarkdownString('\\(x_1 + x_{max}\\) and \\(v_0\\)')),
			render(new MarkdownString('\\(foo\\_bar = 1\\) and \\(\\text{base\\_rate} = 0.05\\)')),
			render(new MarkdownString('\\(n!\\) and \\[x!\\]')),
			render(new MarkdownString('\\(O(n \\log n)\\) and \\(3.14\\)')),
			render(new MarkdownString('\\(\\dot{x}\\) and \\(\\text{\\.{o}}\\) and \\(\\{a, b\\}\\)')),
			render(new MarkdownString('aaaaaaaaaa $.5 and $x$ and\nPrice is $100\nand $y$')),
			render(new MarkdownString('\\(unclosed and \\[x\\] and \\[y = 1\\]')),
			render(new MarkdownString('\\[x = 1\\\\] and \\[y = 2\\]')),
		], [
			{ latex: ['n-1', 'a-b'], hasKatex: true },
			{ latex: ['total - discount', 'revenue - cost'], hasKatex: true },
			{ latex: ['x_1 + x_{max}', 'v_0'], hasKatex: true },
			{ latex: ['foo\\_bar = 1', '\\text{base\\_rate} = 0.05'], hasKatex: true },
			{ latex: ['n!', 'x!'], hasKatex: true },
			{ latex: ['O(n \\log n)', '3.14'], hasKatex: true },
			{ latex: ['\\dot{x}', '\\text{\\.{o}}', '\\{a, b\\}'], hasKatex: true },
			{ latex: ['x', 'y'], hasKatex: true },
			{ latex: ['x', 'y = 1'], hasKatex: true },
			{ latex: ['y = 2'], hasKatex: true },
		]);
	});

	test('Should render complex LaTeX inside GFM containers, keep code literal, and sanitize streaming/error inputs', async () => {
		const katexStrict = await MarkedKatexSupport.loadExtension(getWindow(document), {});
		const katexLenient = await MarkedKatexSupport.loadExtension(getWindow(document), { throwOnError: false });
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
			'| \\[1\\] | \\[x^2\\] |',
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

