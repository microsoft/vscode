/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { it } from 'node:test';
import { promisify } from 'node:util';
import MarkdownIt from 'markdown-it';
import { chromium } from 'playwright';

const mathExtension = path.resolve(import.meta.dirname, '../../markdown-math');
const mathRequire = createRequire(path.join(mathExtension, 'package.json'));
const plugin = mathRequire.resolve('@vscode/markdown-it-katex');
// The notebook and preview use the plugin's KaTeX assets, not the top-level KaTeX.
const katexDist = path.dirname(createRequire(plugin).resolve('katex/dist/katex.min.css'));

const svgCases = ['text', 'tspan', 'textPath'].flatMap(tag => ['$x$', '$$x$$'].flatMap(label => {
	const content = tag === 'text' ? label : `<${tag}>${label}</${tag}>`;
	const svg = `<svg><text>${content}</text><rect width="20" height="20"/></svg>`;
	return [{ source: svg, label }, { source: `<div>${svg}</div>`, label }];
}));
const literalCorpus = [
	...svgCases.map(test => test.source),
	'<math><mi>$x$</mi></math>',
	'<span>$5 <img src="p.png" alt="$"></span> ![graph $x$](p.png) ![<span>$x$</span>](p.png)',
	'<div><span data-$x$ class=intact>text</span></div>',
	'$(this).hide(); $("#id").show() and echo $1 $#',
	'$z$',
].join('\n\n');

it('renders IPython Latex matrices without treating all LaTeX or Markdown as math', async () => {
	const matrix = String.raw`\left[ \begin{matrix} 1 & 2 \\ 3 & 4 \end{matrix} \right]`;
	const mixed = String.raw`Given : $\pi = 3.14$ , $\alpha = \frac{3\pi}{4}\, rad$`;
	const invalid = String.raw`\left[ \gdef\testmarker{z}\gdef\failedmarker{z}\unknowncommand{x} \right]`;
	const restricted = String.raw`\left[ \htmlClass{inert-test-marker}{x} \right]`;
	const entries = [
		['../esbuild.notebook.mts', 'index.js'],
		['../../markdown-math/esbuild.notebook.mts', 'katex.js'],
	];
	const [markdown, math] = await Promise.all(entries.map(async ([build, entry]) => {
		const outputRoot = await mkdtemp(path.join(import.meta.dirname, '.notebook-latex-test-'));
		try {
			await promisify(execFile)(process.execPath, [path.resolve(import.meta.dirname, build), '--outputRoot', outputRoot]);
			return await readFile(path.join(outputRoot, 'notebook-out', entry), 'utf8');
		} finally {
			await rm(outputRoot, { recursive: true, force: true });
		}
	}));
	const browser = await chromium.launch();
	try {
		const page = await browser.newPage();
		await page.route('https://notebook.test/**', route => {
			const pathname = new URL(route.request().url()).pathname;
			if (pathname === '/katex.min.css' || pathname.startsWith('/fonts/')) {
				return route.fulfill({ path: path.join(katexDist, pathname) });
			}
			return pathname === '/' ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><style id="_defaultStyles"></style>' })
				: pathname.endsWith('.js') ? route.fulfill({ contentType: 'text/javascript', body: pathname === '/katex.js' ? math : markdown })
					: route.fulfill({ status: 404 });
		});
		const trustModes = [true, false];
		const actual = [];
		const previewParser = new MarkdownIt({ html: true }).use(mathRequire(plugin), {
			enableMathInlineInHtml: true, enableMathBlockInHtml: true
		});
		const previewHtml = previewParser.render(literalCorpus);
		const plain = new MarkdownIt({ html: true });
		const contextCases = [
			'<div><code title="one\n\n<div>$x$">$y$</code></div>',
			'<div><plaintext>$x$</plaintext> $y$</div>\n\n$z$',
		].map(source => ({ source, expected: plain.render(source), preview: previewParser.render(source) }));
		const afterList = '<ul><li>one</ul>\n\n$\\text{\\&lt;}$';
		const previewAfterList = previewParser.render(afterList);
		for (const trusted of trustModes) {
			await page.goto('https://notebook.test/');
			actual.push(await page.evaluate(async ({ trusted, matrix, mixed, invalid, restricted, literalCorpus, previewHtml, contextCases, afterList, previewAfterList }) => {
				const load = (name: string) => import(name);
				const renderer = (await load('/markdown.js')).activate({ workspace: { isTrusted: trusted } });
				await (await load('/katex.js')).activate({ getRenderer: async () => renderer });
				const render = (text: string, mime = 'text/latex', output = document.createElement('div')): HTMLElement => {
					renderer.renderOutputItem({ mime, text: () => text }, output);
					return output.shadowRoot!.getElementById('preview')!;
				};
				const cell = document.body.appendChild(document.createElement('div'));
				const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html').body;
				const preview = parse(previewHtml);
				const boundaries = contextCases.map(({ source, expected, preview }) => {
					const reference = parse(expected);
					const notebook = render(source, 'text/markdown');
					// Untrusted cells strip the entire obsolete plaintext element.
					if (!trusted) {
						reference.querySelector('plaintext')?.remove();
					}
					return {
						preview: parse(preview).isEqualNode(parse(expected)),
						notebookText: notebook.textContent === reference.textContent,
						title: notebook.querySelector('code')?.title === reference.querySelector('code')?.title,
					};
				});
				const inspect = (root: HTMLElement) => ({
					labels: Array.from(root.querySelectorAll('svg text'), node => node.textContent),
					// The HTML parser can move the rect outside SVG even if the source string contains it.
					shapes: Array.from(root.querySelectorAll('svg rect')).filter(node => node.namespaceURI === 'http://www.w3.org/2000/svg').length,
					mathLabel: root.querySelector('math mi')?.textContent,
					alt: Array.from(root.querySelectorAll('img'), img => img.alt),
					attribute: root.querySelector('.intact')?.textContent,
					formulas: Array.from(root.querySelectorAll('.katex-html'), node => node.textContent),
				});
				const accessible = render('<div>$x$</div>\n\n<div>$$\\frac{a}{b}+x^2$$</div>\n\n$z$', 'text/markdown', cell);
				const bare = render(matrix);
				const inline = render(`$${matrix}$`);
				const html = render([
					'<details title="$title$">',
					'    <summary>Equation for $x$</summary>',
					'    $$',
					'    x + y = z',
					'    $$',
					'    <code>$z$</code> It costs $5 or $10',
					'</details>',
				].join('\n'), 'text/markdown');
				const unmatched = render('<code>\n\n\\begin{equation}\n</code>\n\n# After', 'text/markdown');
				const inequality = render('$a<b>c$', 'text/markdown');
				const comparisons = render('$a<b> c$ and $a<b>-c$', 'text/markdown');
				const angles = render('$a <b> c$ and $a<b>+c$ and $<x>^2$ and $a^{<t>}$', 'text/markdown');
				const subscripts = render('$<a_n>$, $<E_k>$, $<x_1>$ and $x<y_1>z$ then $a<b>c$ [link](</b>)', 'text/markdown');
				const operands = render('$a<bc>d$ and $<xy>$\n\n<div>$a<x1>b$</div>', 'text/markdown');
				const spaced = render('$a<b >c$ and $<x >^2$\n\n<div>$a<bc >d$ and $a<x1\t>b$</div>\n\n$a<b >c$<i>note</i></b>', 'text/markdown');
				const label = render('[<b>$a<b>c$</b>](url)', 'text/markdown');
				const shortcut = render('$a<b>c$ ![</b>]\n\n[</b>]: image.png', 'text/markdown');
				const afterQuote = render('> <pre>literal\n\n$x$', 'text/markdown');
				const splitClose = render('<div><code>\n\nprose\n$$\nliteral\n\n</code\n></div>\n\n# After', 'text/markdown');
				const rejected = render('<div>$a<b>c<br>d$ and $e<b>f$</b></div>', 'text/markdown');
				const splitInequality = render('Before <b>\n\n$a<b>c$<i>note</i></b> after', 'text/markdown');
				const formatted = render('<div>$a<b>c$<i>note</i></b></div>', 'text/markdown');
				const entities = render('<div>$a &lt; b$ and $$c &#x3e; d$$</div>', 'text/markdown');
				const split = render('Before <span>\n\n$a &lt; b$\n\n$$c &gt; d$$\n\n</span> after', 'text/markdown');
				const nested = [
					String.raw`\left[\begin{matrix}\left(1+2\right) & 3 \\ 4 & 5\end{matrix}\right]`,
					String.raw`\left\langle \begin{matrix} \left(\%\right) & 2 \\right & 3 % ignore \right]
\end{matrix}\right\rangle`,
				];
				render(String.raw`\left[\gdef\testmarker{x}\def\testalias{y}x\right]`);
				const readMacros = () => render(String.raw`$\testmarker\testalias$`).querySelector('.katex-html')?.textContent;
				const beforeInvalid = readMacros();
				const invalidMatchesMarkdown = render(invalid).innerHTML === render(invalid, 'text/markdown').innerHTML;
				const afterInvalid = readMacros();
				return {
					boundaries,
					afterList: [parse(previewAfterList), render(afterList, 'text/markdown')].map(root => root.querySelector('.katex-html')?.textContent),
					literals: [inspect(preview), inspect(render(literalCorpus, 'text/markdown'))],
					fraction: accessible.querySelector('math mfrac')?.textContent,
					power: accessible.querySelector('math msup')?.textContent,
					matrixCells: bare.querySelectorAll('math mtable mtd').length,
					annotationXml: !!render('<math><annotation-xml>note</annotation-xml></math>', 'text/markdown').querySelector('annotation-xml'),
					matrixMatchesInline: !!inline.querySelector('.mtable') && bare.innerHTML === inline.innerHTML,
					nestedMatricesMatchInline: nested.map(text => {
						const expected = render(`$${text}$`);
						return !!expected.querySelector('.mtable') && render(text).innerHTML === expected.innerHTML;
					}),
					displayModes: [bare, inline, render(`$$${matrix}$$`)].map(node => !!node.querySelector('.katex-display')),
					proseMatchesMarkdown: [mixed, String.raw`\left[x\right] followed by \left[y\right]`].every(text => render(text).innerHTML === render(text, 'text/markdown').innerHTML),
					markdownMath: !!render(matrix, 'text/markdown').querySelector('.katex'),
					htmlInline: html.querySelector('summary .katex-html')?.textContent,
					htmlDisplay: html.querySelector('details .katex-display .katex-html')?.textContent,
					htmlTitle: html.querySelector('details')?.title,
					htmlCode: html.querySelector('code')?.textContent,
					htmlPrices: html.textContent.includes('It costs $5 or $10'),
					headingAfterCode: unmatched.querySelector('h1')?.textContent,
					inequality: inequality.querySelector('.katex-html')?.textContent,
					comparisons: Array.from(comparisons.querySelectorAll('.katex-html'), node => node.textContent),
					angles: Array.from(angles.querySelectorAll('.katex-html'), node => node.textContent),
					subscripts: Array.from(subscripts.querySelectorAll('.katex-html'), node => node.textContent?.replaceAll('\u200b', '')),
					subscriptCount: subscripts.querySelectorAll('.katex-html .msupsub').length,
					operands: Array.from(operands.querySelectorAll('.katex-html'), node => node.textContent),
					spaced: Array.from(spaced.querySelectorAll('.katex-html'), node => node.textContent),
					spacedBold: spaced.querySelector('b')?.textContent,
					linkFormula: label.querySelector('a b .katex-html')?.textContent,
					beforeImage: shortcut.querySelector('.katex-html')?.textContent,
					imageAlt: shortcut.querySelector('img')?.alt,
					mathAfterQuote: afterQuote.querySelector('blockquote ~ p .katex-html')?.textContent,
					splitText: splitClose.textContent.match(/prose|literal|After/g),
					headingAfterSplitClose: splitClose.querySelector('h1')?.textContent,
					afterRejected: rejected.querySelector('b .katex-html')?.textContent,
					splitInequality: splitInequality.querySelector('.katex-html')?.textContent,
					formatted: formatted.querySelector('b')?.textContent,
					inlineEntity: entities.querySelector('.katex-html')?.textContent,
					displayEntity: entities.querySelector('.katex-display .katex-html')?.textContent,
					splitEntities: Array.from(split.querySelectorAll('.katex-html'), node => node.textContent),
					invalidMatchesMarkdown,
					macroExpansion: [beforeInvalid, afterInvalid],
					macroRemainsUndefined: !!render(String.raw`$\failedmarker$`).querySelector('.katex-error'),
					restrictedClass: !!render(restricted).querySelector('.inert-test-marker'),
					form: !!render('<form>Given $x$</form>').querySelector('form'),
				};
			}, { trusted, matrix, mixed, invalid, restricted, literalCorpus, previewHtml, contextCases, afterList, previewAfterList }));
			const formulas = await page.locator('.katex').all();
			assert.deepStrictEqual(await Promise.all(formulas.map(formula => formula.ariaSnapshot())), [
				'- math: x', '- math: a b + x 2', '- math: z',
			], `Accessible notebook math (trusted: ${trusted})`);
		}
		const literals = {
			labels: svgCases.map(test => test.label), shapes: svgCases.length, mathLabel: '$x$',
			alt: ['$', 'graph $x$', '<span>$x$</span>'], attribute: 'text', formulas: ['z'],
		};
		assert.deepStrictEqual(actual, trustModes.map(trusted => ({
			boundaries: contextCases.map(() => ({ preview: true, notebookText: true, title: true })),
			afterList: ['&lt;', '&lt;'],
			literals: [literals, literals],
			fraction: 'ab', power: 'x2', matrixCells: 4, annotationXml: trusted,
			matrixMatchesInline: true, nestedMatricesMatchInline: [true, true], displayModes: [false, false, true], proseMatchesMarkdown: true,
			markdownMath: false, invalidMatchesMarkdown: true, macroExpansion: ['xy', 'xy'], macroRemainsUndefined: true, restrictedClass: false, form: trusted,
			htmlInline: 'x', htmlDisplay: 'x+y=z', htmlTitle: '$title$', htmlCode: '$z$', htmlPrices: true,
			headingAfterCode: 'After',
			inequality: 'a<b>c',
			comparisons: ['a<b>c', 'a<b>\u2212c'],
			angles: ['a<b>c', 'a<b>+c', '<x>2', 'a<t>'],
			subscripts: ['<an>', '<Ek>', '<x1>', 'x<y1>z', 'a<b>c'],
			subscriptCount: 4,
			operands: ['a<bc>d', '<xy>', 'a<x1>b'],
			spaced: ['a<b>c', '<x>2', 'a<bc>d', 'a<x1>b'],
			spacedBold: 'c$note',
			linkFormula: 'a<b>c',
			beforeImage: 'a<b>c',
			imageAlt: '</b>',
			mathAfterQuote: 'x',
			splitText: ['prose', 'literal', 'After'],
			headingAfterSplitClose: 'After',
			afterRejected: 'e<b>f',
			splitInequality: 'a<b>c',
			formatted: 'c$note',
			inlineEntity: 'a<b',
			displayEntity: 'c>d',
			splitEntities: ['a<b', 'c>d'],
		})));
	} finally {
		await browser.close();
	}
});

it('preserves wide typeset math and its accessible MathML in a narrow Markdown preview', async () => {
	const mathStyles: string[] = mathRequire('./package.json').contributes['markdown.previewStyles'];
	const html = new MarkdownIt().use(mathRequire(plugin)).render(`$$\n${'x_i + '.repeat(24)}\\frac{a}{b}\n$$`);

	const browser = await chromium.launch();
	try {
		const page = await browser.newPage({ viewport: { width: 240, height: 160 } });
		await page.route('https://preview.test/**', route => {
			const { pathname } = new URL(route.request().url());
			if (pathname === '/') {
				return route.fulfill({ contentType: 'text/html', body: `<!doctype html><div class="markdown-body">${html}</div>` });
			}
			const resource = pathname.startsWith('/notebook-out/')
				? path.join(katexDist, pathname.slice('/notebook-out/'.length))
				: path.join(mathExtension, pathname);
			return route.fulfill({ path: resource });
		});
		await page.goto('https://preview.test/');
		const previewStyles: string[] = createRequire(import.meta.url)('../package.json').contributes['markdown.previewStyles'];
		for (const style of previewStyles) {
			await page.addStyleTag({ path: path.resolve(import.meta.dirname, '..', style) });
		}
		const snapshot = async () => {
			const geometry = await page.locator('.katex-html .mfrac').evaluate(async fraction => {
				await document.fonts.ready;
				window.scrollTo({ left: document.documentElement.scrollWidth, behavior: 'instant' });
				const { left, right, width } = fraction.getBoundingClientRect();
				return { scroll: window.scrollX, fractionVisible: width > 0 && left >= 0 && right <= window.innerWidth };
			});
			return { geometry, math: await page.locator('.katex').ariaSnapshot(), pixels: await page.screenshot() };
		};
		const katexOnly = await page.addStyleTag({ url: '/notebook-out/katex.min.css' });
		const before = await snapshot();
		assert.ok(before.geometry.scroll > 0 && before.geometry.fractionVisible, 'the final fraction should be reachable by scrolling');
		assert.match(before.math, /- math\b/);
		await katexOnly.evaluate(sheet => { sheet.parentNode!.removeChild(sheet); });
		for (const url of mathStyles) {
			await page.addStyleTag({ url });
		}
		assert.match(await page.locator('math').evaluate(math => getComputedStyle(math.parentElement!).contain), /\bpaint\b/);
		const after = await snapshot();
		assert.deepStrictEqual([after.geometry, after.math], [before.geometry, before.math]);
		assert.ok(after.pixels.equals(before.pixels), 'the right end of the typeset equation should paint identically');
	} finally {
		await browser.close();
	}
});
