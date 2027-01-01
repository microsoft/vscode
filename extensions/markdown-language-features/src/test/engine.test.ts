/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';
import { InMemoryDocument } from '../client/inMemoryDocument';
import { createNewMarkdownEngine } from './engine';


const testFileName = vscode.Uri.file('test.md');

suite('markdown.engine', () => {
	suite('rendering', () => {
		function mathAnnotations(html: string) {
			return Array.from(html.matchAll(/<annotation encoding="application\/x-tex">([^<]+)<\/annotation>/g), match => match[1]);
		}

		const input = '# hello\n\nworld!';
		const output = '<h1 data-line="0" class="code-line" dir="auto" id="hello">hello</h1>\n'
			+ '<p data-line="2" class="code-line" dir="auto">world!</p>\n';

		test('Renders a document', async () => {
			const doc = new InMemoryDocument(testFileName, input);
			const engine = createNewMarkdownEngine();
			assert.strictEqual((await engine.render(doc)).html, output);
		});

		test('Renders a string', async () => {
			const engine = createNewMarkdownEngine();
			assert.strictEqual((await engine.render(input)).html, output);
		});

		test('Renders math in HTML without interpreting jQuery in a table as math', async () => {
			const markdown = '<div>$x$ and $$y$$</div>\n\n| Calls |\n|---|\n| $("#dialog").show() / $.getJSON |';
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual({
				formulas: html.match(/class="katex"/g)?.length,
				hasDisplay: html.includes('class="katex-display"'),
				hasError: html.includes('katex-error'),
				hasJQuery: html.includes('$.getJSON'),
			}, { formulas: 2, hasDisplay: true, hasError: false, hasJQuery: true });
		});

		test('Renders a compact inequality without opening a bold tag', async () => {
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', '$a<b>c$ `</b>`');
			assert.deepStrictEqual({
				hasMath: html.includes('class="katex"'),
				hasBold: html.includes('<b>'),
			}, { hasMath: true, hasBold: false });
		});

		test('Preserves SVG labels, image text and programming dollars next to math', async () => {
			const svg = '<svg><text>$x$</text><rect width="20" height="20"/></svg>';
			const markdown = `${svg}\n\n<div>${svg}</div>\n\n<span>$5 <img src="p.png" alt="$"></span> ![graph $x$](p.png)\n\n$(this).hide(); $("#id").show() and $(y)$`;
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.strictEqual(html.split(svg).length - 1, 2);
			assert.ok(html.includes('alt="$"') && html.includes('alt="graph $x$"'));
			assert.deepStrictEqual(mathAnnotations(html), ['(y)']);
		});

		test('Tracks HTML context across split tags, implicit end tags and plaintext', async () => {
			const markdown = [
				'<div><code title="one\n\n<div>$x$">$y$</code></div>',
				'<ul><li>one</ul>',
				String.raw`$\text{\&lt;}$`,
				'<div><plaintext>$x$</plaintext> $y$</div>',
				'$$z$$',
			].join('\n\n');
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual(mathAnnotations(html), [String.raw`\text{\&amp;lt;}`]);
			assert.ok(html.includes('$y$</code>') && html.includes('$x$</plaintext> $y$') && html.includes('$$z$$'));
		});

		test('Renders angle-bracket formulas without introducing HTML tags', async () => {
			const markdown = '$a<b> c$ and $a<b>-c$ and $a <b> c$ and $a<b>+c$ and $<x>^2$ and $a^{<t>}$';
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual({
				formulas: mathAnnotations(html),
				hasTags: /<[bxt]>/.test(html),
			}, {
				formulas: ['a&lt;b&gt; c', 'a&lt;b&gt;-c', 'a &lt;b&gt; c', 'a&lt;b&gt;+c', '&lt;x&gt;^2', 'a^{&lt;t&gt;}'],
				hasTags: false,
			});
		});

		test('Distinguishes spaced angle operands from paired HTML tags', async () => {
			const markdown = '$a<b >c$ and $<x >^2$\n\n<div>$a<bc >d$ and $a<x1\t>b$</div>\n\n$a<b >c$<i>note</i></b>';
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual(mathAnnotations(html), ['a&lt;b &gt;c', '&lt;x &gt;^2', 'a&lt;bc &gt;d', 'a&lt;x1\t&gt;b']);
			assert.ok(html.includes('$a<b >c$<i>note</i></b>'));
		});

		test('Renders math after a rejected formula opens a formatting tag', async () => {
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', '<div>$a<b>c<br>d$ and $e<b>f$</b></div>');
			assert.deepStrictEqual({
				hasMarkup: html.includes('$a<b>c<br>d$ and '),
				hasComparison: html.includes('<annotation encoding="application/x-tex">e&lt;b&gt;f</annotation>'),
			}, { hasMarkup: true, hasComparison: true });
		});

		test('Renders subscripted angles and comparisons before link destinations', async () => {
			const markdown = '$<a_n>$, $<E_k>$, $<x_1>$ and $x<y_1>z$ then $a<b>c$ [link](</b>)';
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual({
				formulas: mathAnnotations(html),
				hasBold: html.includes('<b>'),
			}, {
				formulas: ['&lt;a_n&gt;', '&lt;E_k&gt;', '&lt;x_1&gt;', 'x&lt;y_1&gt;z', 'a&lt;b&gt;c'],
				hasBold: false,
			});
		});

		test('Renders multi-character angle operands in Markdown and HTML', async () => {
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', '$a<bc>d$ and $<xy>$\n\n<div>$a<x1>b$</div>');
			assert.deepStrictEqual({
				formulas: mathAnnotations(html),
				hasTags: /<(?:bc|xy|x1)>/.test(html),
			}, { formulas: ['a&lt;bc&gt;d', '&lt;xy&gt;', 'a&lt;x1&gt;b'], hasTags: false });
		});

		test('Renders comparisons inside formatted link labels', async () => {
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', '[<b>$a<b>c$</b>](url)');
			assert.deepStrictEqual({
				formulas: mathAnnotations(html),
				boldTags: html.match(/<\/?b>/g),
			}, { formulas: ['a&lt;b&gt;c'], boldTags: ['<b>', '</b>'] });
		});

		test('Ignores shortcut image descriptions when pairing HTML around math', async () => {
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', '$a<b>c$ ![</b>]\n\n[</b>]: image.png');
			assert.deepStrictEqual({
				formulas: mathAnnotations(html),
				hasBold: html.includes('<b>'),
				hasImage: html.includes('alt="&lt;/b&gt;"'),
			}, { formulas: ['a&lt;b&gt;c'], hasBold: false, hasImage: true });
		});

		test('Resumes math outside a blockquote containing preformatted HTML', async () => {
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', '> <pre>literal\n\n$x$');
			assert.deepStrictEqual({
				hasLiteral: html.includes('<pre>literal'),
				mathAfterQuote: /<\/blockquote>[\s\S]*<annotation encoding="application\/x-tex">x<\/annotation>/.test(html),
			}, { hasLiteral: true, mathAfterQuote: true });
		});

		test('Keeps dollars literal in custom element attributes and boolean names', async () => {
			const markdown = '<div><x.foo-bar title="$attr$">$y$</x.foo-bar><span data-$x$>literal</span></div>';
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual({
				title: html.includes('<x.foo-bar title="$attr$">'),
				boolean: html.includes('<span data-$x$>literal</span>'),
				formulas: html.match(/class="katex"/g)?.length,
			}, { title: true, boolean: true, formulas: 1 });
		});

		test('Recognizes matching HTML tags across nested markup next to math', async () => {
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', '$a<b>c$<i>note</i></b> then $x$');
			assert.deepStrictEqual({
				hasMarkup: html.includes('$a<b>c$<i>note</i></b> then '),
				formulas: html.match(/class="katex"/g)?.length,
			}, { hasMarkup: true, formulas: 1 });
		});

		test('Renders a compact inequality inside formatting opened in a previous paragraph', async () => {
			const markdown = 'Before <b>\n\n$a<b>c$<i>note</i></b> after';
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual({
				hasInequality: html.includes('<annotation encoding="application/x-tex">a&lt;b&gt;c</annotation>'),
				hasTrailingMarkup: html.includes('<i>note</i></b> after'),
			}, { hasInequality: true, hasTrailingMarkup: true });
		});

		test('Renders HTML entities in inline and display math', async () => {
			const markdown = '<div>$a &lt; b$ and $$c &#62; d$$</div>';
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual({
				hasError: html.includes('katex-error'),
				hasInlineEntity: html.includes('<annotation encoding="application/x-tex">a &lt; b</annotation>'),
				hasDisplayEntity: html.includes('<annotation encoding="application/x-tex">c &gt; d</annotation>'),
				hasDisplay: html.includes('class="katex-display"'),
			}, { hasError: false, hasInlineEntity: true, hasDisplayEntity: true, hasDisplay: true });
		});

		test('Decodes math entities across blank lines inside HTML formatting', async () => {
			const markdown = 'Before <span>\n\n$a &lt; b$\n\n$$c &gt; d$$\n\n</span> after';
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual({
				hasError: html.includes('katex-error'),
				formulas: html.match(/class="katex"/g)?.length,
				hasDisplay: html.includes('class="katex-display"'),
			}, { hasError: false, formulas: 2, hasDisplay: true });
		});

		test('Keeps one source marker outside an HTML paragraph containing math', async () => {
			const markdown = '# Heading\n\n<p>before $x$ between $$y$$ after</p>';
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual({
				markers: html.match(/<div\b/g)?.length,
				markerBeforeParagraph: /<div\s+data-line="2" class="code-line"[^>]*><\/div>\s*<p>before /.test(html),
				textBetweenFormulas: html.includes('</span> between <span '),
				textAfterDisplay: html.includes('</span> after</p>'),
			}, { markers: 1, markerBeforeParagraph: true, textBetweenFormulas: true, textAfterDisplay: true });
		});
	});

	suite('image-caching', () => {
		const input = '![](img.png) [](no-img.png) ![](http://example.org/img.png) ![](img.png) ![](./img2.png)';

		test('Extracts all images', async () => {
			const engine = createNewMarkdownEngine();
			const result = await engine.render(input);
			assert.deepStrictEqual(result.html,
				'<p data-line="0" class="code-line" dir="auto">'
				+ '<img src="img.png" alt="" data-src="img.png"> '
				+ '<a href="no-img.png" data-href="no-img.png"></a> '
				+ '<img src="http://example.org/img.png" alt="" data-src="http://example.org/img.png"> '
				+ '<img src="img.png" alt="" data-src="img.png"> '
				+ '<img src="./img2.png" alt="" data-src="./img2.png">'
				+ '</p>\n'
			);

			assert.deepStrictEqual([...result.containingImages], ['img.png', 'http://example.org/img.png', './img2.png']);
		});
	});

	suite('front-matter', () => {
		const settingName = 'preview.frontMatter';
		const input = '---\ntitle: Hello\n---\n\n# World';

		let originalValue: string | undefined;

		suiteSetup(() => {
			originalValue = vscode.workspace.getConfiguration('markdown').inspect<string>(settingName)?.globalValue;
		});

		suiteTeardown(async () => {
			await vscode.workspace.getConfiguration('markdown').update(settingName, originalValue, vscode.ConfigurationTarget.Global);
		});

		async function setStyle(style: string) {
			await vscode.workspace.getConfiguration('markdown').update(settingName, style, vscode.ConfigurationTarget.Global);
		}

		test('Hides frontmatter when style is "hide"', async () => {
			await setStyle('hide');
			const engine = createNewMarkdownEngine();
			assert.strictEqual(
				(await engine.render(input)).html,
				'<h1 data-line="4" class="code-line" dir="auto" id="world">World</h1>\n'
			);
		});

		test('Renders frontmatter as a code block when style is "codeBlock"', async () => {
			await setStyle('codeBlock');
			const engine = createNewMarkdownEngine();
			const html = (await engine.render(input)).html;
			assert.match(html, /<pre[^>]*class="[^"]*frontmatter[^"]*"[^>]*>[\s\S]*<\/pre>/);
			assert.ok(html.includes('title'), `Expected frontmatter content to be rendered. Got: ${html}`);
			assert.ok(html.includes('<h1 data-line="4"'), `Expected body to render after frontmatter. Got: ${html}`);
		});

		test('Renders frontmatter as a table when style is "table"', async () => {
			await setStyle('table');
			const engine = createNewMarkdownEngine();
			assert.strictEqual(
				(await engine.render(input)).html,
				'<table class="frontmatter" title="Frontmatter" data-vscode-context=\'{&quot;webviewSection&quot;:&quot;frontMatter&quot;}\'><tbody><tr><th>title</th><td>Hello</td></tr></tbody></table>\n'
				+ '<h1 data-line="4" class="code-line" dir="auto" id="world">World</h1>\n'
			);
		});

		test('Shows an error when frontmatter has invalid YAML', async () => {
			await setStyle('table');
			const engine = createNewMarkdownEngine();
			const html = (await engine.render('---\nfoo: [unclosed\n---\n\n# Body')).html;
			assert.match(html, /<div class="frontmatter-error"[\s\S]*<\/div>/);
			assert.ok(html.includes('<h1 data-line="4"'), `Expected body to render after error. Got: ${html}`);
		});

		test('Ignores frontmatter that is not at the start of the document', async () => {
			await setStyle('table');
			const engine = createNewMarkdownEngine();
			const html = (await engine.render('# World\n\n---\ntitle: Hello\n---')).html;
			assert.ok(!html.includes('<table class="frontmatter">'), `Expected no frontmatter table. Got: ${html}`);
		});

		test('Ignores frontmatter without a closing delimiter', async () => {
			await setStyle('table');
			const engine = createNewMarkdownEngine();
			const html = (await engine.render('---\ntitle: Hello\n\n# World')).html;
			assert.ok(!html.includes('<table class="frontmatter">'), `Expected no frontmatter table. Got: ${html}`);
		});
	});
});
