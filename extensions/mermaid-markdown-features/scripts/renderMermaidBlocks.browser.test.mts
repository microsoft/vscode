/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Runs the renderer for Mermaid blocks that the Markdown preview, notebooks and the Markdown editor share.
// Run with `node --test scripts/renderMermaidBlocks.browser.test.mts` from this extension's directory.

import assert from 'node:assert/strict';
import path from 'node:path';
import { it } from 'node:test';
import esbuild from 'esbuild';
import { chromium } from 'playwright';

const extensionDir = path.join(import.meta.dirname, '..');

interface WrittenBlock {
	readonly content: string;
	readonly isError: boolean;
}

async function bundle(contents: string): Promise<string> {
	const result = await esbuild.build({
		stdin: { contents, resolveDir: extensionDir, loader: 'ts' },
		bundle: true,
		write: false,
		format: 'iife',
		platform: 'browser',
		logLevel: 'silent',
	});
	return result.outputFiles[0].text;
}

function launchBrowser() {
	return chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true });
}

it('shows the failure of a diagram that fails with something other than an Error, unless the render was aborted', async () => {
	const script = await bundle(`
				import mermaid from 'mermaid';
				import { renderMermaidBlocksInElement } from './preview-src/shared';

				// A diagram type whose parser fails with a plain object instead of an Error.
				const brokenDiagram = {
					id: 'broken',
					detector: text => text.trim().startsWith('broken'),
					loader: async () => ({
						id: 'broken',
						diagram: { db: {}, renderer: { draw: () => { } }, styles: () => '', parser: { parse: () => { throw { str: 'Broken diagram' }; } } },
					}),
				};

				window.renderBrokenDiagram = async aborted => {
					mermaid.initialize({ startOnLoad: false });
					await mermaid.registerExternalDiagrams([brokenDiagram]);
					const root = document.createElement('div');
					root.innerHTML = '<div class="mermaid">broken</div>';
					const abort = new AbortController();
					if (aborted) {
						abort.abort();
					}
					const written = [];
					await renderMermaidBlocksInElement(root, (_container, content, _contentHash, isError) => written.push({ content, isError }), abort.signal).catch(() => { });
					return written;
				};
			`);

	const browser = await launchBrowser();
	try {
		const page = await browser.newPage();
		await page.setContent('<!DOCTYPE html><html><body></body></html>');
		await page.addScriptTag({ content: script });

		assert.deepStrictEqual({
			failed: await page.evaluate(() => window.renderBrokenDiagram(false)),
			aborted: await page.evaluate(() => window.renderBrokenDiagram(true)),
		}, {
			failed: [{ content: '<pre class="mermaid-error">Broken diagram</pre>', isError: true }],
			aborted: [],
		});
	} finally {
		await browser.close();
	}
});

it('keeps the labels of a diagram legible when the system forces colors', async () => {
	const script = await bundle(`
		import mermaid from 'mermaid';
		import { buildMermaidConfig, defaultExtensionConfig } from './preview-src/shared';
		import { VsCodeMermaidThemeTracker } from './preview-src/shared/vsCodeTheme';

		let count = 0;
		window.renderThemedDiagram = async source => {
			mermaid.initialize(buildMermaidConfig(defaultExtensionConfig, new VsCodeMermaidThemeTracker()));
			const { svg } = await mermaid.render('diagram' + count++, source);
			document.body.innerHTML = svg;
			// The boxes of the labels: the text inside a flowchart's HTML labels, or the SVG text of other diagrams.
			return Array.from(document.querySelectorAll('svg foreignObject p, svg text'), label => {
				const { x, y, width, height } = label.getBoundingClientRect();
				return { text: label.textContent, x, y, width, height };
			});
		};

		// The highest contrast ratio between the most common color of each box of a screenshot, the shape behind a
		// label, and any other color in that box, the label's text.
		window.measureContrast = async (screenshot, boxes) => {
			const image = new Image();
			image.src = 'data:image/png;base64,' + screenshot;
			await image.decode();
			const canvas = document.createElement('canvas');
			canvas.width = image.width;
			canvas.height = image.height;
			const context = canvas.getContext('2d');
			context.drawImage(image, 0, 0);
			const scale = image.width / window.innerWidth;
			const channel = value => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
			const luminance = color => 0.2126 * channel((color >> 16) / 255) + 0.7152 * channel(((color >> 8) & 255) / 255) + 0.0722 * channel((color & 255) / 255);
			return boxes.map(box => {
				const pixels = context.getImageData(box.x * scale, box.y * scale, box.width * scale, box.height * scale).data;
				const counts = new Map();
				for (let i = 0; i < pixels.length; i += 4) {
					const color = (pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2];
					counts.set(color, (counts.get(color) ?? 0) + 1);
				}
				const shape = luminance(Array.from(counts).reduce((a, b) => b[1] > a[1] ? b : a)[0]);
				return Math.max(...Array.from(counts.keys(), color => {
					const text = luminance(color);
					return (Math.max(text, shape) + 0.05) / (Math.min(text, shape) + 0.05);
				}));
			});
		};
	`);

	// The colors of the Dark High Contrast theme, which VS Code selects for a dark system contrast theme. The backdrop of
	// a diagram is the workbench, which keeps the colors of its theme when the system forces colors.
	const html = `<!DOCTYPE html>
		<html style="--vscode-editor-background: #000000; --vscode-editor-foreground: #ffffff; --vscode-foreground: #ffffff; --vscode-editorWidget-background: #0c141f; --vscode-editorWidget-border: #6fc3df; background: var(--vscode-editor-background); forced-color-adjust: none;">
		<body class="vscode-high-contrast" style="margin: 0; forced-color-adjust: auto;"></body>
		</html>`;
	const diagrams = [
		'flowchart TD\n Start --> Finish',
		'sequenceDiagram\n Alice->>Bob: Hello\n Note over Alice,Bob: Reminder',
	];

	const browser = await launchBrowser();
	try {
		const legibleLabels: Record<string, string[]> = {};
		// A system text color that is the same as the theme's text color, and one that is close to the theme's shapes.
		for (const colorScheme of ['dark', 'light'] as const) {
			const page = await browser.newPage({ deviceScaleFactor: 2 });
			await page.emulateMedia({ forcedColors: 'active', colorScheme });
			await page.setContent(html);
			await page.addScriptTag({ content: script });

			legibleLabels[colorScheme] = [];
			for (const diagram of diagrams) {
				const labels = await page.evaluate(source => window.renderThemedDiagram(source), diagram);
				const screenshot = (await page.screenshot()).toString('base64');
				const contrasts = await page.evaluate(([screenshot, labels]) => window.measureContrast(screenshot, labels), [screenshot, labels] as const);
				legibleLabels[colorScheme].push(...labels.filter((_label, i) => contrasts[i] >= 4.5).map(label => label.text));
			}
			await page.close();
		}

		const allLabels = ['Start', 'Finish', 'Bob', 'Alice', 'Bob', 'Alice', 'Reminder', 'Hello'];
		assert.deepStrictEqual(legibleLabels, { dark: allLabels, light: allLabels });
	} finally {
		await browser.close();
	}
});

interface LabelBox {
	readonly text: string;
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

declare global {
	interface Window {
		renderBrokenDiagram(aborted: boolean): Promise<WrittenBlock[]>;
		renderThemedDiagram(source: string): Promise<LabelBox[]>;
		measureContrast(screenshot: string, boxes: readonly LabelBox[]): Promise<number[]>;
	}
}
