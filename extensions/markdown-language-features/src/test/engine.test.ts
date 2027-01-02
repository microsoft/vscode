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

		test('Renders inline and display math in HTML without interpreting jQuery in a table as math', async () => {
			const markdown = '<div>$a &lt; b$ and $$c &#62; d$$</div>\n\n| Calls |\n|---|\n| $("#dialog").show() / $.getJSON |';
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual({
				formulas: mathAnnotations(html),
				hasDisplay: html.includes('class="katex-display"'),
				hasError: html.includes('katex-error'),
				hasJQuery: html.includes('$.getJSON'),
			}, { formulas: ['a &lt; b', 'c &gt; d'], hasDisplay: true, hasError: false, hasJQuery: true });
		});

		test('Preserves SVG labels, image text and programming dollars next to math', async () => {
			const svg = '<svg><text>$x$</text><rect width="20" height="20"/></svg>';
			const markdown = `${svg}\n\n<div>${svg}</div>\n\n<span>$5 <img src="p.png" alt="$"></span> ![graph $x$](p.png)\n\n$(this).hide(); $("#id").show() and $(y)$`;
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual({
				svgCount: html.split(svg).length - 1,
				imageAlt: Array.from(html.matchAll(/ alt="([^"]*)"/g), match => match[1]),
				formulas: mathAnnotations(html),
			}, { svgCount: 2, imageAlt: ['$', 'graph $x$'], formulas: ['(y)'] });
		});

		test('Distinguishes punctuation after padded math from shell parameters', async () => {
			const markdown = 'What is $x $? Then echo $x $? Next $ z $.';
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual({
				formulas: mathAnnotations(html),
				shell: html.includes('echo $x $?'),
			}, { formulas: ['x ', ' z '], shell: true });
		});

		test('Keeps Markdown after multiline displays and prices inside image labels', async () => {
			const markdown = '$$\nx\n$$ then **after** ![![$5](i.png) $ x $](o.png) and $ z $\n\n# End';
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual({
				formulas: mathAnnotations(html).map(tex => tex.trim()),
				suffix: html.includes('then <strong>after</strong>'),
				alt: html.match(/ alt="([^"]*)"/)?.[1],
				heading: html.match(/<h1\b[^>]*data-line="(\d+)"[^>]*>End<\/h1>/)?.[1],
			}, { formulas: ['x', 'z'], suffix: true, alt: '$5 $ x $', heading: '4' });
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
			assert.deepStrictEqual({
				formulas: mathAnnotations(html),
				literalCode: html.includes('$y$</code>'),
				literalPlaintext: html.includes('$x$</plaintext> $y$'),
				literalDisplay: html.includes('$$z$$'),
			}, { formulas: [String.raw`\text{\&amp;lt;}`], literalCode: true, literalPlaintext: true, literalDisplay: true });
		});

		test('Preserves headings and multi-letter products after a display marker in a split attribute', async () => {
			const markdown = '<div title="start\n\n$$\nliteral">\n\n# After\n\n$(AB) CD $ then $ z $';
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			assert.deepStrictEqual({
				heading: html.match(/<h1\b[^>]*data-line="(\d+)"[^>]*>After<\/h1>/)?.[1],
				formulas: mathAnnotations(html),
				hasError: html.includes('katex-error'),
			}, { heading: '5', formulas: ['(AB) CD ', ' z '], hasError: false });
		});

		test('Restores Markdown math after HTML in a quote or list item', async () => {
			const probe = String.raw`$\text{\&amp;lt;}$`;
			const markdown = `> <div>one\n\n${probe}\n\n- <div>two\n- ${probe}\n\n${probe}`;
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
			const literal = String.raw`\text{\&amp;amp;lt;}`;
			assert.deepStrictEqual(mathAnnotations(html), [literal, literal, literal]);
		});

		test('Renders comparisons inside formatted link labels', async () => {
			const html = await vscode.commands.executeCommand<string>('markdown.api.render', '[<b>$a<b>c$</b>](url)');
			assert.deepStrictEqual({
				formulas: mathAnnotations(html),
				boldTags: html.match(/<\/?b>/g),
			}, { formulas: ['a&lt;b&gt;c'], boldTags: ['<b>', '</b>'] });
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
