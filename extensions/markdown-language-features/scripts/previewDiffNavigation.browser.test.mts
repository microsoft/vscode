/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Run with `node --test scripts/previewDiffNavigation.browser.test.mts` from this extension's directory.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import esbuild from 'esbuild';
import MarkdownIt from 'markdown-it';
import { chromium } from 'playwright';

const extensionDir = path.join(import.meta.dirname, '..');

function escapeAttribute(value: string): string {
	return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
}

function escapeScript(value: string): string {
	return value.replaceAll('</script', '<\\/script');
}

async function bundlePreviewScript(entry: string): Promise<string> {
	const result = await esbuild.build({
		entryPoints: [path.join(extensionDir, 'preview-src', entry)],
		bundle: true,
		format: 'iife',
		write: false,
		logLevel: 'silent',
	});
	return result.outputFiles[0].text;
}

it('keeps the outlined paragraph and fenced-code block in view when a change starts inside them', async () => {
	const lines = ['# Diff navigation', ''];
	for (let i = 0; i < 40; i++) {
		lines.push(`Filler paragraph ${i + 1} adds vertical space before the changes.`, '');
	}
	const paragraphLine = lines.length;
	lines.push('Paragraph first source line.', 'Paragraph changed second source line.', 'Paragraph third source line.', '');
	const codeFenceLine = lines.length;
	lines.push('```js', 'const a = 1;', 'const b = 2;', 'const c = 3;', '```', '');
	const markdown = lines.join('\n');

	const md = new MarkdownIt({ html: true });
	md.core.ruler.push('source_map_data_attribute', state => {
		for (const token of state.tokens) {
			if (token.map && token.type !== 'inline') {
				token.attrSet('data-line', String(token.map[0]));
				token.attrJoin('class', 'code-line');
			}
		}
	});
	const render = (text: string) => `<div class="markdown-body" dir="auto">${md.render(text)}</div>`;

	const source = 'file:///workspace/notes.md';
	const settings = {
		source,
		line: 0,
		scrollPreviewWithEditor: true,
		scrollEditorWithPreview: true,
		disableSecurityWarnings: true,
		doubleClickToSwitchToEditor: false,
		webviewResourceRoot: 'https://example.invalid/',
	};
	const html = `<!DOCTYPE html>
		<html>
		<head>
			<meta id="vscode-markdown-preview-data"
				data-settings="${escapeAttribute(JSON.stringify(settings))}"
				data-strings="{}"
				data-state="{}"
				data-initial-md-content="${escapeAttribute(render(markdown))}">
			<style>${fs.readFileSync(path.join(extensionDir, 'media', 'markdown.css'), 'utf8')}</style>
			<script>window.acquireVsCodeApi = () => ({ getState: () => undefined, setState: () => { }, postMessage: () => { } });</script>
			<script>${escapeScript(await bundlePreviewScript('pre.ts'))}</script>
		</head>
		<body class="vscode-body scrollBeyondLastLine">
			<script>${escapeScript(await bundlePreviewScript('index.ts'))}</script>
		</body>
		</html>`;

	const browser = await chromium.launch({ headless: true });
	try {
		const page = await browser.newPage({ viewport: { width: 600, height: 400 } });
		await page.route('https://preview.test/**', route => route.fulfill({ contentType: 'text/html', body: html }));
		await page.goto('https://preview.test/');
		await page.locator('.markdown-body').waitFor();

		const revealAndMeasure = async (line: number, text: string) => {
			await page.evaluate(([source, line]) => window.postMessage({ type: 'revealDiffChange', source, line, lineCount: 1 }, '*'), [source, line] as const);
			await page.waitForFunction(text => document.querySelector('.code-line-diff-current')?.textContent?.includes(text), text);
			const target = await page.evaluate(() => {
				const element = document.querySelector<HTMLElement>('.code-line-diff-current');
				return element ? { top: element.getBoundingClientRect().top, viewportHeight: window.innerHeight } : undefined;
			});
			assert.ok(target, `Expected a highlighted element for ${text}`);
			return target;
		};

		const paragraph = await revealAndMeasure(paragraphLine + 1, 'Paragraph changed second source line.');
		const code = await revealAndMeasure(codeFenceLine + 3, 'const c = 3;');
		assert.ok(paragraph.top >= 0 && paragraph.top <= paragraph.viewportHeight / 3, `Paragraph was not revealed near the top: ${JSON.stringify(paragraph)}`);
		assert.ok(code.top >= 0 && code.top <= code.viewportHeight / 3, `Fenced code was not revealed near the top: ${JSON.stringify(code)}`);
	} finally {
		await browser.close();
	}
});
