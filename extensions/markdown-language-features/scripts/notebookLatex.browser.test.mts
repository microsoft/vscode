/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import MarkdownIt from 'markdown-it';
import { type Browser, chromium, type Page } from 'playwright';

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

describe('Notebook math', () => {
	let browser: Browser;
	let page: Page;
	const matrix = String.raw`\left[ \begin{matrix} 1 & 2 \\ 3 & 4 \end{matrix} \right]`;
	const mixed = String.raw`Given : $\pi = 3.14$ , $\alpha = \frac{3\pi}{4}\, rad$`;
	const invalid = String.raw`\left[ \gdef\testmarker{z}\gdef\failedmarker{z}\unknowncommand{x} \right]`;
	const restricted = String.raw`\left[ \htmlClass{inert-test-marker}{x} \right]`;
	before(async () => {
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
		browser = await chromium.launch();
		page = await browser.newPage();
		await page.route('https://notebook.test/**', route => {
			const pathname = new URL(route.request().url()).pathname;
			if (pathname === '/katex.min.css' || pathname.startsWith('/fonts/')) {
				return route.fulfill({ path: path.join(katexDist, pathname) });
			}
			return pathname === '/' ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><style id="_defaultStyles"></style>' })
				: pathname.endsWith('.js') ? route.fulfill({ contentType: 'text/javascript', body: pathname === '/katex.js' ? math : markdown })
					: route.fulfill({ status: 404 });
		});
	});
	after(() => browser?.close());

	const previewParser = new MarkdownIt({ html: true }).use(mathRequire(plugin), {
		enableMathInlineInHtml: true, enableMathBlockInHtml: true, enableFencedBlocks: true
	});
	const previewHtml = previewParser.render(literalCorpus);
	const plain = new MarkdownIt({ html: true });
	const contextCases = [
		'<div><code title="one\n\n<div>$x$">$y$</code></div>',
		'<div><plaintext>$x$</plaintext> $y$</div>\n\n$z$',
		'<div><script type="application/json">{"label":"<!--<script></script>$x$-->"}</script></div>',
		'Before $a<b>c$<i>note</i>\n\nstill bold</b> after',
		'Before $a<b>c$\n\n<svg> `code` </b>',
		'Before <a href="outer">[link](inner) $x<a>y$\n\nend</a>',
		'Before <a href="outer"><https://example.com> $x<a>y$ end</a>',
		'Before $a<x-y>b$</x-y> and $a<custom-tag>c$</custom-tag>',
	].map(source => ({ source, expected: plain.render(source), preview: previewParser.render(source) }));
	const afterHtml = '<ul><li>one</ul>\n\n$\\text{\\&lt;}$\n\n<p>one<p>two</p>\n\n$\\text{\\&gt;}$\n\nBefore $$a<br>b$$ then $$z$$';
	const previewAfterHtml = previewParser.render(afterHtml);
	const probe = String.raw`$\text{\&amp;lt;}$`;
	const transitions = [
		{ source: `> <div>one\n>\n> ${probe}\n\n${probe}`, text: ['&lt;', '&amp;lt;'] },
		{ source: `- <div>two\n- ${probe}\n\n${probe}`, text: ['&amp;lt;', '&amp;lt;'] },
		{ source: `Before <span>one\n\n${probe}`, text: ['&amp;lt;'] },
		{ source: `<div><span><div>one</span></div>\n\n${probe}\n\n</div>`, text: ['&lt;'] },
		{ source: '<div>$a &lt b$ and $c &#60 d$</div>', text: ['a<b', 'c<d'] },
		{ source: '<div><svg><p>$x$</p></svg> $y$</div>', text: ['x', 'y'] },
		{ source: '<div><svg><font \u00a0color=red>$x$</font></svg> $y$</div>', text: ['y'] },
		{ source: '<table><tr><td><pre>literal<th>$x$<td><code>literal<td>$y$</table>', text: ['x', 'y'] },
		{ source: '[$ a<br>b $](url) then $ z $', text: ['z'] },
		{ source: '<div>$ a<br>b $ then $ z $</div>', text: ['z'] },
		{ source: '<div><svg><!--\n\n--><svg></svg></svg> $a<b>c$</b> then $z$', text: ['z'] },
		{ source: 'Before <svg>label  \n$x$</svg> and <math> *label $y$* </math>', text: ['x', 'y'] },
		{ source: '<svg>\n\n~~~\ncode\n~~~\n\n$$x$$', text: ['x'] },
		{ source: '<math>\n<mrow>\n\n    code\n\n$$y$$', text: ['y'] },
		{ source: '<svg>\n<desc>\n\n~~~\ncode\n~~~\n\n$$x$$', text: [] },
		{ source: '<math>\n\n~~~math\nx\n~~~\n\n$$y$$', text: ['x', 'y'] },
		{ source: '<div><button><object><pre>$x$</button>$y$</pre></object></button></div>\n\n$z$', text: ['z'] },
		{ source: `<form><form></form>\n\n${probe}`, text: ['&amp;lt;'] },
		{ source: `<form><template></form></template>\n\n${probe}`, text: ['&lt;'] },
		{ source: `Before <a href="outer">[link](inner) ${probe}`, text: ['&amp;lt;'] },
		{ source: `<li><span>one<li>two</li>\n\n${probe}`, text: ['&amp;lt;'] },
		{ source: '<div><x$foo title="$x$">$y$</x$foo></div>', text: ['y'] },
		{ source: '<div><?note> $x$ <![CDATA[> $y$</div>\n\n$z$', text: ['x', 'y', 'z'] },
		{ source: `# <span>title\n\n${probe}`, text: ['&amp;lt;'], heading: 'title' },
		{ source: `| a | b |\n|---|---|\n| <span>one | ${probe} |`, text: ['&amp;lt;'] },
		{ source: `Before <span class=a/>${probe}</span> ${probe}`, text: ['&lt;', '&amp;lt;'] },
		{ source: '<div><textarea>$x$</textarea/> $y$</div>\n\n$z$', text: ['y', 'z'] },
		{ source: '<div><pre>\n\n$$\nliteral\n</div>\n\n# After\n\n$z$', text: ['z'], heading: 'After' },
		{ source: '<div title=\n\n$$\nliteral>\n\n# After\n\n$z$', text: ['z'], heading: 'After' },
		{ source: '<div title="start\n\n$$\n\n</div>">\n\n# After\n\n$z$', text: ['z'], heading: 'After' },
		{ source: 'What is $ x $? Next $ y $.', text: ['x', 'y'] },
		{ source: 'What is $x $?', text: ['x'] },
		{ source: '<div>What is $x $? Then echo $x $? Next $ z $.</div>', text: ['x', 'z'] },
		{ source: 'What is $(2)(3)$?', text: ['(2)(3)'] },
		{ source: '$(x) y $, $(x), y $ and $(x), (y) $ then $ z $', text: ['(x)y', '(x),y', '(x),(y)', 'z'] },
		{ source: '$(AB) CD $ then $ z $', text: ['(AB)CD', 'z'] },
		{ source: '<div>$(uv) xy $ and $(AB) CD $ then $ z $</div>', text: ['(uv)xy', '(AB)CD', 'z'] },
		{ source: '$? \\in \\mathbb{R} $ and $? + x = y $ then $ z $', text: ['?\u2208R', '?+x=y', 'z'] },
		{ source: '<div>$@ + x $ and $? + y $</div>', text: ['@+x', '?+y'] },
		{ source: 'echo $? $@ Next $ z $', text: ['z'] },
		{ source: '$(x) / $(y) Next $ z $', text: ['z'] },
		{ source: '$().hide(); $().show() Next $ z $', text: ['z'] },
		{ source: '> $$\n> x\n> $$ then [$5](url) and $ z $\n\n# End', text: ['x', 'z'], heading: 'End' },
		{ source: '<div>$( ) Next $(x)$ and $() + y $</div>', text: ['(x)', '()+y'] },
		{ source: '$("#id") Next $ z $', text: ['z'] },
		{ source: 'Before $a<x-y>b$ and $a<x-2>b$', text: ['a<x\u2212y>b', 'a<x\u22122>b'] },
		{ source: '<div>$a<x-y>b$</div>', text: ['a<x\u2212y>b'] },
		{ source: `<p><code>x\n\n</code> ${probe}`, text: ['&amp;lt;'] },
		{ source: `Before <p><code>x<div></code>text</div> ${probe}`, text: ['&amp;lt;'] },
		{ source: `<div></div><![cDaTa[>\n\n${probe}`, text: ['&amp;lt;'] },
		{ source: `<li><form><span>x</form><li>y</li>\n\n${probe}`, text: ['&amp;lt;'] },
		{ source: `<dt><form><div>x</form><dd>y</dd>\n\n${probe}`, text: ['&amp;lt;'] },
		{ source: '<div><svg><desc><![CDATA[a></desc></svg>$x$]]></desc></svg></div>\n\n$z$', text: ['z'] },
	].map(test => ({ ...test, preview: previewParser.render(test.source) }));

	for (const trusted of [true, false]) {
		const mode = trusted ? 'trusted' : 'untrusted';

		async function openNotebook() {
			await page.goto('https://notebook.test/');
			return page.evaluateHandle(async trusted => {
				const load = (name: string) => import(name);
				const renderer = (await load('/markdown.js')).activate({ workspace: { isTrusted: trusted } });
				await (await load('/katex.js')).activate({ getRenderer: async () => renderer });
				const render = (text: string, mime = 'text/latex', output = document.createElement('div')): HTMLElement => {
					renderer.renderOutputItem({ mime, text: () => text }, output);
					return output.shadowRoot!.getElementById('preview')!;
				};
				return render;
			}, trusted);
		}

		it(`respects HTML text boundaries and renders subsequent Markdown math (${mode})`, async () => {
			const renderer = await openNotebook();
			const actual = await renderer.evaluate((render, { contextCases, trusted, afterHtml, previewAfterHtml }) => {
				const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html').body;
				const boundaries = contextCases.map(({ source, expected, preview }) => {
					const reference = parse(expected);
					const notebook = render(source, 'text/markdown');
					if (!trusted) {
						reference.querySelectorAll('plaintext, script').forEach(node => node.remove());
					}
					return {
						preview: parse(preview).isEqualNode(parse(expected)),
						notebookText: notebook.textContent === reference.textContent,
						title: notebook.querySelector('code')?.title === reference.querySelector('code')?.title,
						script: notebook.querySelector('script')?.textContent === reference.querySelector('script')?.textContent,
					};
				});
				return {
					boundaries,
					afterHtml: [parse(previewAfterHtml), render(afterHtml, 'text/markdown')].map(root => Array.from(root.querySelectorAll('.katex-html'), node => node.textContent)),
				};
			}, { contextCases, trusted, afterHtml, previewAfterHtml });
			assert.deepStrictEqual(actual, {
				boundaries: contextCases.map(() => ({ preview: true, notebookText: true, title: true, script: true })),
				afterHtml: [['&lt;', '&gt;', 'z'], ['&lt;', '&gt;', 'z']],
			});
		});

		it(`preserves math across HTML, Markdown containers and punctuation (${mode})`, async () => {
			const renderer = await openNotebook();
			const actual = await renderer.evaluate((render, transitions) => transitions.map(({ source, preview }) => {
				const read = (root: HTMLElement) => ({
					text: Array.from(root.querySelectorAll('.katex-html'), node => node.textContent),
					customElement: !!root.querySelector('x-y, x-2'),
					inForeignContent: !!root.querySelector('svg .katex, math .katex'),
					heading: root.querySelector('h1')?.textContent,
				});
				return {
					preview: read(new DOMParser().parseFromString(preview, 'text/html').body),
					notebook: read(render(source, 'text/markdown')),
				};
			}), transitions);
			assert.deepStrictEqual(actual, transitions.map(({ text, heading }) => {
				const expected = { text, heading, inForeignContent: false, customElement: false };
				return { preview: expected, notebook: expected };
			}));
		});

		for (const [name, prefixes] of [
			['explicit select end and textarea', ['<select>\n</select>', '<select>\n<textarea>literal</textarea>']],
			['implicit select end', ['<select>\n<input>', '<select>\n<option><select>']],
			['numbered heading end', ['<h1><pre>literal</h2>', '<h6><pre>literal</h1>']],
			['HTML in link labels', ['[<code>literal](url)\n\n$$\nliteral\n</code>\n\n# After']],
		] as const) {
			it(`follows Chromium's paragraph context after ${name} (${mode})`, async () => {
				const renderer = await openNotebook();
				const inputs = prefixes.map(prefix => {
					const source = `${prefix}\n\n${probe}`;
					return { prefix, source, preview: previewParser.render(source), reference: plain.render(`${prefix}\n\nPROBE`) };
				});
				const results = await renderer.evaluate((render, inputs) => inputs.map(({ prefix, source, preview, reference }) => {
					const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html').body;
					const stock = parse(reference);
					const paragraph = Array.from(stock.querySelectorAll('p')).find(p => p.textContent === 'PROBE')!;
					const read = (root: HTMLElement) => ({
						heading: root.querySelector('h1')?.textContent,
						formulas: Array.from(root.querySelectorAll('.katex-html'), node => node.textContent),
					});
					return {
						prefix,
						expected: { heading: read(stock).heading, formulas: [paragraph.closest('select') ? '&lt;' : '&amp;lt;'] },
						preview: read(parse(preview)),
						notebook: read(render(source, 'text/markdown')),
					};
				}), inputs);
				assert.deepStrictEqual(
					results.map(({ prefix, preview, notebook }) => ({ prefix, preview, notebook })),
					results.map(({ prefix, expected }) => ({ prefix, preview: expected, notebook: expected }))
				);
			});
		}

		it(`preserves SVG geometry, MathML and image labels in the browser DOM (${mode})`, async () => {
			const renderer = await openNotebook();
			const actual = await renderer.evaluate((render, { literalCorpus, previewHtml }) => {
				const preview = new DOMParser().parseFromString(previewHtml, 'text/html').body;
				const inspect = (root: HTMLElement) => ({
					labels: Array.from(root.querySelectorAll('svg text'), node => node.textContent),
					// The HTML parser can move the rect outside SVG even if the source string contains it.
					shapes: Array.from(root.querySelectorAll('svg rect')).filter(node => node.namespaceURI === 'http://www.w3.org/2000/svg').length,
					mathLabel: root.querySelector('math mi')?.textContent,
					alt: Array.from(root.querySelectorAll('img'), img => img.alt),
					attribute: root.querySelector('.intact')?.textContent,
					formulas: Array.from(root.querySelectorAll('.katex-html'), node => node.textContent),
				});
				return [inspect(preview), inspect(render(literalCorpus, 'text/markdown'))];
			}, { literalCorpus, previewHtml });
			const expected = {
				labels: svgCases.map(test => test.label), shapes: svgCases.length, mathLabel: '$x$',
				alt: ['$', 'graph $x$', '<span>$x$</span>'], attribute: 'text', formulas: ['z'],
			};
			assert.deepStrictEqual(actual, [expected, expected]);
		});

		it(`renders equations in details and links without changing surrounding Markdown (${mode})`, async () => {
			const renderer = await openNotebook();
			const actual = await renderer.evaluate(render => {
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
				const label = render('[<b>$a<b>c$</b>](url)', 'text/markdown');
				const split = render('<div>\n\n$a &lt; b$\n\n$$c &gt; d$$\n\n</div>', 'text/markdown');
				return {
					inline: html.querySelector('summary .katex-html')?.textContent,
					display: html.querySelector('details .katex-display .katex-html')?.textContent,
					title: html.querySelector('details')?.title,
					code: html.querySelector('code')?.textContent,
					prices: html.textContent.includes('It costs $5 or $10'),
					heading: unmatched.querySelector('h1')?.textContent,
					link: label.querySelector('a b .katex-html')?.textContent,
					splitEntities: Array.from(split.querySelectorAll('.katex-html'), node => node.textContent),
				};
			});
			assert.deepStrictEqual(actual, {
				inline: 'x', display: 'x+y=z', title: '$title$', code: '$z$', prices: true,
				heading: 'After', link: 'a<b>c', splitEntities: ['a<b', 'c>d'],
			});
		});

		it(`keeps prose and following math in the same paragraph as a bare equation (${mode})`, async () => {
			const renderer = await openNotebook();
			const actual = await renderer.evaluate(render => {
				const tex = '\\begin{equation}x\\end{equation}';
				const images = render(`![${tex}](a.png) ![caption\n${tex}](b.png) ![[text ](url)\n${tex}](c.png) ![![$5](i.png) $ x $](o.png)`, 'text/markdown');
				const root = render('Before\n\\begin{equation}x\\end{equation} after $y$', 'text/markdown');
				const display = root.querySelector('p > span.katex-block');
				const matrix = '\\begin{bmatrix}1\\end{bmatrix}';
				return {
					failedContinuations: ['\\operatorname*{rank}(A)', '\\verb|x|', '\\textcolor{red}xy', '\\overline{x}', '\\fcolorbox{red}{blue}xy',
						'\\left[x\\right]', '\\left\\{x\\middle|x>0\\right\\}', '\\left|x\\right|', '\\bigl[x\\bigr]',
						'\\big {(}x\\big {)}', '\\bigl[x+\\bigl(y\\bigr),z\\bigr]', '\\Bigl { [ }x\\bigm|y,z\\Bigr { ] }'].filter(command => {
						const tex = `${matrix} + ${command}`;
						const displayHtml = (source: string) => render(source, 'text/markdown').querySelector('.katex-display .katex-html')?.innerHTML;
						const bare = displayHtml(tex);
						return !bare || bare !== displayHtml(`$$${tex}$$`);
					}),
					incomplete: ['\\overline', '\\bigl[x,\\frac{1}'].map(command => {
						const output = render(`${matrix} + ${command} after $z$`, 'text/markdown');
						return {
							suffix: output.querySelector('.katex-block')?.nextSibling?.textContent,
							formulas: Array.from(output.querySelectorAll('math'), node => node.querySelector('mn, mi')?.textContent),
							errors: output.querySelectorAll('.katex-error').length,
						};
					}),
					alt: Array.from(images.querySelectorAll('img'), img => img.alt),
					paragraphs: root.querySelectorAll('p').length,
					before: display?.previousSibling?.textContent,
					after: display?.nextSibling?.textContent,
					formulas: Array.from(root.querySelectorAll('p math'), node => node.querySelector('mi')?.textContent),
				};
			});
			assert.deepStrictEqual(actual, {
				failedContinuations: [],
				incomplete: [
					{ suffix: ' + \\overline after ', formulas: ['1', 'z'], errors: 0 },
					{ suffix: ' + \\bigl[x,\\frac{1} after ', formulas: ['1', 'z'], errors: 0 },
				],
				alt: ['\\begin{equation}x\\end{equation}', 'caption\n\\begin{equation}x\\end{equation}', 'text \n\\begin{equation}x\\end{equation}', '$5 $ x $'],
				paragraphs: 1, before: 'Before', after: ' after ', formulas: ['x', 'y'],
			});
		});

		it(`renders IPython Latex matrices without treating all LaTeX or Markdown as math (${mode})`, async () => {
			const renderer = await openNotebook();
			const actual = await renderer.evaluate((render, { matrix, mixed, invalid, restricted }) => {
				const bare = render(matrix);
				const inline = render(`$${matrix}$`);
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
					matrixMatchesInline: !!inline.querySelector('.mtable') && bare.innerHTML === inline.innerHTML,
					nestedMatricesMatchInline: nested.map(text => {
						const expected = render(`$${text}$`);
						return !!expected.querySelector('.mtable') && render(text).innerHTML === expected.innerHTML;
					}),
					displayModes: [bare, inline, render(`$$${matrix}$$`)].map(node => !!node.querySelector('.katex-display')),
					proseMatchesMarkdown: [mixed, String.raw`\left[x\right] followed by \left[y\right]`].every(text => render(text).innerHTML === render(text, 'text/markdown').innerHTML),
					markdownMath: !!render(matrix, 'text/markdown').querySelector('.katex'),
					invalidMatchesMarkdown,
					macroExpansion: [beforeInvalid, afterInvalid],
					macroRemainsUndefined: !!render(String.raw`$\failedmarker$`).querySelector('.katex-error'),
					restrictedClass: !!render(restricted).querySelector('.inert-test-marker'),
				};
			}, { matrix, mixed, invalid, restricted });
			assert.deepStrictEqual(actual, {
				matrixMatchesInline: true, nestedMatricesMatchInline: [true, true], displayModes: [false, false, true], proseMatchesMarkdown: true,
				markdownMath: false, invalidMatchesMarkdown: true, macroExpansion: ['xy', 'xy'], macroRemainsUndefined: true, restrictedClass: false,
			});
		});

		it(`exposes each equation once and retains presentation MathML (${mode})`, async () => {
			const renderer = await openNotebook();
			const structure = await renderer.evaluate((render, matrix) => {
				const cell = document.body.appendChild(document.createElement('div'));
				const accessible = render('<div>$x$</div>\n\n<div>$$\\frac{a}{b}+x^2$$</div>\n\n$z$', 'text/markdown', cell);
				return {
					fraction: accessible.querySelector('math mfrac')?.textContent,
					power: accessible.querySelector('math msup')?.textContent,
					matrixCells: render(matrix).querySelectorAll('math mtable mtd').length,
					annotationXml: !!render('<math><annotation-xml>note</annotation-xml></math>', 'text/markdown').querySelector('annotation-xml'),
					form: !!render('<form>Given $x$</form>', 'text/markdown').querySelector('form'),
				};
			}, matrix);
			assert.deepStrictEqual(structure, { fraction: 'ab', power: 'x2', matrixCells: 4, annotationXml: trusted, form: trusted });
			const formulas = await page.locator('.katex').all();
			assert.deepStrictEqual(await Promise.all(formulas.map(formula => formula.ariaSnapshot())), [
				'- math: x', '- math: a b + x 2', '- math: z',
			]);
		});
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
