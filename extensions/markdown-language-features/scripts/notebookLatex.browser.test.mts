/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { it } from 'node:test';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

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
			return pathname === '/' ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><style id="_defaultStyles"></style>' })
				: pathname.endsWith('.js') ? route.fulfill({ contentType: 'text/javascript', body: pathname === '/katex.js' ? math : markdown })
					: route.fulfill({ status: 404 });
		});
		await page.goto('https://notebook.test/');
		const trustModes = [true, false];
		const actual = [];
		for (const trusted of trustModes) {
			actual.push(await page.evaluate(async ({ trusted, matrix, mixed, invalid, restricted }) => {
				const load = (name: string) => import(name);
				const renderer = (await load('/markdown.js')).activate({ workspace: { isTrusted: trusted } });
				await (await load('/katex.js')).activate({ getRenderer: async () => renderer });
				const render = (text: string, mime = 'text/latex'): HTMLElement => {
					const output = document.createElement('div');
					renderer.renderOutputItem({ mime, text: () => text }, output);
					return output.shadowRoot!.getElementById('preview')!;
				};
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
					form: !!render('<form>Given $x$</form>').querySelector('form'),
				};
			}, { trusted, matrix, mixed, invalid, restricted }));
		}
		assert.deepStrictEqual(actual, trustModes.map(trusted => ({
			matrixMatchesInline: true, nestedMatricesMatchInline: [true, true], displayModes: [false, false, true], proseMatchesMarkdown: true,
			markdownMath: false, invalidMatchesMarkdown: true, macroExpansion: ['xy', 'xy'], macroRemainsUndefined: true, restrictedClass: false, form: trusted,
		})));
	} finally {
		await browser.close();
	}
});
