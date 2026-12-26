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

	suite('github-alerts', () => {
		const settingName = 'preview.githubAlerts';

		let originalValue: boolean | undefined;

		suiteSetup(() => {
			originalValue = vscode.workspace.getConfiguration('markdown').inspect<boolean>(settingName)?.globalValue;
		});

		suiteTeardown(async () => {
			await vscode.workspace.getConfiguration('markdown').update(settingName, originalValue, vscode.ConfigurationTarget.Global);
		});

		async function setEnabled(enabled: boolean | undefined) {
			await vscode.workspace.getConfiguration('markdown').update(settingName, enabled, vscode.ConfigurationTarget.Global);
		}

		test('Renders alerts as plain blockquotes by default', async () => {
			await setEnabled(undefined);
			const html = (await createNewMarkdownEngine().render('> [!NOTE]\n> Hello')).html;
			assert.ok(html.includes('<blockquote'), `Expected a blockquote. Got: ${html}`);
			assert.ok(!html.includes('markdown-alert'), `Expected no alert. Got: ${html}`);
			assert.ok(html.includes('[!NOTE]'), `Expected the marker to be kept. Got: ${html}`);
		});

		for (const type of ['note', 'tip', 'important', 'warning', 'caution']) {
			test(`Renders a ${type} alert`, async () => {
				await setEnabled(true);
				const html = (await createNewMarkdownEngine().render(`> [!${type.toUpperCase()}]\n> Hello`)).html;
				assert.ok(html.includes(`class="markdown-alert markdown-alert-${type} code-line"`), `Expected a ${type} alert. Got: ${html}`);
				assert.ok(html.includes('markdown-alert-title'), `Expected a title. Got: ${html}`);
				assert.ok(html.includes('Hello'), `Expected the body. Got: ${html}`);
				assert.ok(!html.includes('[!'), `Expected the marker to be removed. Got: ${html}`);
			});
		}

		test('Marker is case insensitive', async () => {
			await setEnabled(true);
			const html = (await createNewMarkdownEngine().render('> [!Note]\n> Hello')).html;
			assert.ok(html.includes('markdown-alert-note'), `Expected a note alert. Got: ${html}`);
		});

		test('Body source map skips the marker line', async () => {
			await setEnabled(true);
			const html = (await createNewMarkdownEngine().render('intro\n\n> [!NOTE]\n> Hello')).html;
			assert.ok(/<blockquote[^>]*data-line="2"/.test(html), `Expected the blockquote at line 2. Got: ${html}`);
			assert.ok(/<p class="markdown-alert-title[^"]*" data-line="2"/.test(html), `Expected the title at line 2. Got: ${html}`);
			assert.ok(/<p data-line="3"[^>]*>Hello<\/p>/.test(html), `Expected the body at line 3. Got: ${html}`);
		});

		test('Renders markdown in the body', async () => {
			await setEnabled(true);
			const html = (await createNewMarkdownEngine().render('> [!TIP]\n> Use **bold** text\n>\n> - one\n> - two')).html;
			assert.ok(html.includes('<strong>bold</strong>'), `Expected inline markdown. Got: ${html}`);
			assert.ok(html.includes('<li'), `Expected a list. Got: ${html}`);
		});

		test('Renders an alert with only a marker', async () => {
			await setEnabled(true);
			const html = (await createNewMarkdownEngine().render('> [!NOTE]')).html;
			assert.ok(html.includes('markdown-alert-note'), `Expected a note alert. Got: ${html}`);
			assert.ok(html.includes('markdown-alert-title'), `Expected a title. Got: ${html}`);
		});

		test('Ignores unknown types', async () => {
			await setEnabled(true);
			const html = (await createNewMarkdownEngine().render('> [!DANGER]\n> Hello')).html;
			assert.ok(!html.includes('markdown-alert'), `Expected no alert. Got: ${html}`);
		});

		test('Ignores a marker that is not alone on its line', async () => {
			await setEnabled(true);
			const html = (await createNewMarkdownEngine().render('> [!NOTE] Hello')).html;
			assert.ok(!html.includes('markdown-alert'), `Expected no alert. Got: ${html}`);
		});

		test('Ignores a marker that is not at the start of the blockquote', async () => {
			await setEnabled(true);
			const html = (await createNewMarkdownEngine().render('> Hello\n> [!NOTE]')).html;
			assert.ok(!html.includes('markdown-alert'), `Expected no alert. Got: ${html}`);
		});

		test('Ignores a marker after a link reference definition', async () => {
			await setEnabled(true);
			const html = (await createNewMarkdownEngine().render('> [ref]: https://example.com\n> [!NOTE]\n> Body')).html;
			assert.ok(!html.includes('markdown-alert'), `Expected no alert. Got: ${html}`);
		});

		test('Ignores a marker after an empty first line', async () => {
			await setEnabled(true);
			const html = (await createNewMarkdownEngine().render('>\n> [!NOTE]\n> Body')).html;
			assert.ok(!html.includes('markdown-alert'), `Expected no alert. Got: ${html}`);
		});

		test('Does not change a regular blockquote', async () => {
			await setEnabled(true);
			const html = (await createNewMarkdownEngine().render('> Hello')).html;
			assert.ok(!html.includes('markdown-alert'), `Expected no alert. Got: ${html}`);
		});

		test('Picks up setting changes on the same engine', async () => {
			const engine = createNewMarkdownEngine();
			const doc = new InMemoryDocument(testFileName, '> [!NOTE]\n> Hello');

			await setEnabled(false);
			assert.ok(!(await engine.render(doc)).html.includes('markdown-alert'));

			await setEnabled(true);
			assert.ok((await engine.render(doc)).html.includes('markdown-alert-note'));
		});
	});
});
