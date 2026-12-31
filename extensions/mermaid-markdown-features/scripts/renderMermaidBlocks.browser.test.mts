/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Runs the renderer for Mermaid blocks that the Markdown preview, notebooks and the Markdown editor share.
// Run with `node --test scripts/renderMermaidBlocks.browser.test.mts` from this extension's directory.

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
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
		loader: { '.css': 'text' },
	});
	return result.outputFiles[0].text;
}

function launchBrowser() {
	return chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true });
}

const webviewThemeClasses = {
	vs: 'vscode-light',
	'vs-dark': 'vscode-dark',
	'hc-black': 'vscode-high-contrast',
	'hc-light': 'vscode-high-contrast vscode-high-contrast-light',
};

interface ThemeContribution {
	readonly id?: string;
	readonly label: string;
	readonly path: string;
	readonly uiTheme: keyof typeof webviewThemeClasses;
}

async function loadBuiltInThemePalettes() {
	const extensionsDir = path.dirname(extensionDir);
	const { outputFiles } = await esbuild.build({
		stdin: {
			contents: `
				export { ColorThemeData } from '../src/vs/workbench/services/themes/common/colorThemeData';
				export { getColorRegistry } from '../src/vs/platform/theme/common/colorRegistry';
				export { URI } from '../src/vs/base/common/uri';
			`,
			resolveDir: extensionsDir,
			loader: 'ts',
		},
		bundle: true,
		write: false,
		format: 'esm',
		platform: 'node',
	});
	const { ColorThemeData, getColorRegistry, URI }: {
		ColorThemeData: typeof import('../../../src/vs/workbench/services/themes/common/colorThemeData.js').ColorThemeData;
		getColorRegistry: typeof import('../../../src/vs/platform/theme/common/colorRegistry.js').getColorRegistry;
		URI: typeof import('../../../src/vs/base/common/uri.js').URI;
	} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

	const unexpectedGalleryCall = () => { throw new Error('Built-in themes are loaded from disk, not the extension gallery'); };
	const resourceLoader = {
		_serviceBrand: undefined,
		readExtensionResource: (uri: InstanceType<typeof URI>) => readFile(uri.fsPath, 'utf8'),
		supportsExtensionGalleryResources: unexpectedGalleryCall,
		isExtensionGalleryResource: unexpectedGalleryCall,
		getExtensionGalleryResourceURL: unexpectedGalleryCall,
	};
	const palettes: { name: string; themeClass: string; colors: Record<string, string> }[] = [];
	for (const entry of (await readdir(extensionsDir)).sort()) {
		if (!entry.startsWith('theme-')) {
			continue;
		}
		const directory = path.join(extensionsDir, entry);
		const manifest: { contributes?: { themes?: ThemeContribution[] } } = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
		for (const { id, label, uiTheme, path: themePath } of manifest.contributes?.themes ?? []) {
			const name = id ?? label;
			const theme = ColorThemeData.createUnloadedTheme(uiTheme);
			theme.location = URI.file(path.join(directory, themePath));
			await theme.ensureLoaded(resourceLoader);
			const colors: Record<string, string> = {};
			for (const { id } of getColorRegistry().getColors()) {
				const color = theme.getColor(id);
				if (color) {
					colors[`--vscode-${id.replace('.', '-')}`] = color.toString();
				}
			}
			palettes.push({ name, themeClass: webviewThemeClasses[uiTheme], colors });
		}
	}
	return palettes;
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

it('keeps sequence diagram labels and activation outlines legible in built-in themes', async () => {
	const script = await bundle(`
		import mermaid from 'mermaid';
		import { buildMermaidConfig, defaultExtensionConfig } from './preview-src/shared';
		import { VsCodeMermaidThemeTracker } from './preview-src/shared/vsCodeTheme';

		window.renderSequenceDiagram = async () => {
			mermaid.initialize(buildMermaidConfig(defaultExtensionConfig, new VsCodeMermaidThemeTracker()));
			const { svg } = await mermaid.render('sequence', [
				'sequenceDiagram',
				'Alice->>+John: Hello John',
				'Alice->>+John: Can you hear me?',
				'John-->>-Alice: Yes',
				'John-->>-Alice: Great',
			].join('\\n'));
			document.body.innerHTML = svg;
		};
	`);

	const themes = await loadBuiltInThemePalettes();
	const light2026 = themes.find(theme => theme.name === 'Light 2026');
	assert.ok(light2026, 'The built-in Light 2026 theme must be loaded');
	themes.push({
		...light2026,
		name: 'Light 2026 with a transparent contrast border',
		colors: { ...light2026.colors, '--vscode-contrastBorder': '#00000000' },
	}, {
		...light2026,
		name: 'Light 2026 with a translucent contrast border',
		colors: { ...light2026.colors, '--vscode-contrastBorder': '#00000001' },
	});

	const browser = await launchBrowser();
	try {
		const page = await browser.newPage();
		const failures: string[] = [];
		for (const { name, themeClass, colors } of themes) {
			await page.setContent(`<!DOCTYPE html><html style="background: var(--vscode-editor-background)"><body class="${themeClass}"></body></html>`);
			await page.evaluate(colors => {
				for (const [key, value] of Object.entries(colors)) {
					document.documentElement.style.setProperty(key, value);
				}
			}, colors);
			await page.addScriptTag({ content: script });
			await page.evaluate(() => window.renderSequenceDiagram());

			const results = await page.evaluate(theme => {
				const canvas = getComputedStyle(document.documentElement).backgroundColor;
				const actor = getComputedStyle(document.querySelector('rect.actor')!).fill;
				const actors = [...document.querySelectorAll('text.actor tspan')].map(label => getComputedStyle(label).fill);
				const messages = [...document.querySelectorAll('.messageText')].map(label => getComputedStyle(label).fill);
				const activations = [...document.querySelectorAll('rect[class^="activation"]')].map((rect, index) => {
					const { stroke, strokeWidth, strokeOpacity, opacity, fill } = getComputedStyle(rect);
					if (!stroke.startsWith('rgb(') || !(parseFloat(strokeWidth) > 0) || Number(strokeOpacity) !== 1 || Number(opacity) !== 1) {
						throw new Error(`${theme} activation ${index + 1}: expected a nonzero, opaque stroke; got ${stroke}, width ${strokeWidth}, stroke opacity ${strokeOpacity}, element opacity ${opacity}`);
					}
					return Math.min(contrast(stroke, fill), contrast(stroke, canvas));
				});
				return {
					actors: actors.map(fill => contrast(fill, actor)),
					messages: messages.map(fill => contrast(fill, canvas)),
					activations,
				};

				function contrast(a: string, b: string): number {
					const luminance = (color: string) => {
						const [r, g, b] = color.slice(4, -1).split(',').map(channel => {
							const value = Number(channel) / 255;
							return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
						});
						return 0.2126 * r + 0.7152 * g + 0.0722 * b;
					};
					const [first, second] = [luminance(a), luminance(b)];
					return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
				}
			}, name);
			assert.deepStrictEqual([results.actors.length, results.messages.length, results.activations.length], [4, 4, 2], name);
			for (const [role, ratios] of Object.entries(results)) {
				const minimum = role === 'activations' ? 3 : 4.5;
				for (const ratio of ratios) {
					if (!(ratio >= minimum)) {
						failures.push(`${name} ${role}: ${ratio.toFixed(2)}:1 (expected at least ${minimum}:1)`);
					}
				}
			}
		}
		assert.deepStrictEqual(failures, []);
	} finally {
		await browser.close();
	}
});

it('updates Markdown preview Mermaid colors when the active theme changes', async () => {
	const script = await bundle(`import './preview-src/markdown/index';`);
	const themes = await loadBuiltInThemePalettes();
	const dark = themes.find(theme => theme.name === 'Dark 2026');
	const light = themes.find(theme => theme.name === 'Light 2026');
	assert.ok(dark, 'The built-in Dark 2026 theme must be loaded');
	assert.ok(light, 'The built-in Light 2026 theme must be loaded');

	const browser = await launchBrowser();
	try {
		const page = await browser.newPage();
		await page.setContent(`<!DOCTYPE html><html style="background: var(--vscode-editor-background)"><body class="${dark.themeClass}">
			<span id="markdown-mermaid" data-config="{}"></span>
			<div class="mermaid">sequenceDiagram
				Alice-&gt;&gt;+John: Hello John
				John--&gt;&gt;-Alice: Hello Alice
			</div>
		</body></html>`);
		await page.evaluate(colors => {
			for (const [key, value] of Object.entries(colors)) {
				document.documentElement.style.setProperty(key, value);
			}
		}, dark.colors);
		await page.addScriptTag({ content: script });
		const message = page.locator('.messageText').first();
		await message.waitFor();
		const darkMessageColor = await message.evaluate(label => getComputedStyle(label).fill);

		await page.evaluate(({ colors, themeClass }) => {
			for (const [key, value] of Object.entries(colors)) {
				document.documentElement.style.setProperty(key, value);
			}
			document.body.className = themeClass;
		}, { colors: light.colors, themeClass: light.themeClass });
		await page.waitForFunction(darkMessageColor => {
			const label = document.querySelector('.messageText');
			return label !== null && getComputedStyle(label).fill !== darkMessageColor;
		}, darkMessageColor);

		const contrast = await page.evaluate(() => {
			const label = document.querySelector('.messageText')!;
			const foreground = getComputedStyle(label).fill;
			const background = getComputedStyle(document.documentElement).backgroundColor;
			const luminance = (color: string) => {
				const [r, g, b] = color.slice(4, -1).split(',').map(channel => {
					const value = Number(channel) / 255;
					return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
				});
				return 0.2126 * r + 0.7152 * g + 0.0722 * b;
			};
			const [first, second] = [luminance(foreground), luminance(background)];
			return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
		});
		assert.ok(contrast >= 4.5, `Expected readable message text after switching to Light 2026, got ${contrast.toFixed(2)}:1`);

		const lightMessageColor = await message.evaluate(label => getComputedStyle(label).fill);
		await page.evaluate(({ colors, themeClass }) => {
			for (const [key, value] of Object.entries(colors)) {
				document.documentElement.style.setProperty(key, value);
			}
			document.body.className = themeClass;
		}, { colors: dark.colors, themeClass: dark.themeClass });
		await page.waitForFunction(lightMessageColor => {
			const label = document.querySelector('.messageText');
			return label !== null && getComputedStyle(label).fill !== lightMessageColor;
		}, lightMessageColor);
		assert.deepStrictEqual(await page.evaluate(() => ({
			wrappers: document.querySelectorAll('.mermaid-wrapper').length,
			contents: document.querySelectorAll('.mermaid-content').length,
			controls: document.querySelectorAll('.mermaid-zoom-controls').length,
			diagrams: document.querySelectorAll('.mermaid svg').length,
		})), { wrappers: 1, contents: 1, controls: 1, diagrams: 1 });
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

it('only keeps the diagrams that notebook cells still show', async () => {
	const script = await bundle(`
		import { activate as activateMarkdownRenderer } from '../markdown-language-features/notebook/index';
		import { activate as activateMermaidRenderer } from './preview-src/notebook/index';

		const renderer = activateMarkdownRenderer({ workspace: { isTrusted: true } });
		const activated = activateMermaidRenderer({ getRenderer: async () => renderer });

		window.renderNotebookCell = async (id, label) => {
			await activated;
			renderer.renderOutputItem({ id, mime: 'text/markdown', text: () => ':::mermaid\\nflowchart TD\\n' + label + '\\n:::' }, document.getElementById(id));
		};
	`);

	const browser = await launchBrowser();
	try {
		const page = await browser.newPage();
		await page.setContent('<!DOCTYPE html><html><head><style id="_defaultStyles"></style></head><body><div id="a"></div><div id="b"></div><div id="c"></div></body></html>');
		await page.addScriptTag({ content: script });

		const render = async (cellId: string, label: string) => {
			await page.evaluate(([cellId, label]) => window.renderNotebookCell(cellId, label), [cellId, label] as const);
			return (await page.locator(`#${cellId} .mermaid-wrapper`).elementHandle())!;
		};
		const edited = await render('a', 'Edited');
		const deleted = await render('b', 'Deleted');
		await page.locator('#b').evaluate(cell => cell.remove());
		// Two cells show the same diagram. Replacing it in the first one must not affect the second one.
		await render('a', 'Same');
		const same = await render('c', 'Same');
		const latest = await render('a', 'Latest');

		// A diagram that still listens to the window shows another cursor while Alt is pressed.
		await page.keyboard.down('Alt');
		const cursor = (diagram: typeof edited) => diagram.evaluate(element => element.style.cursor);
		assert.deepStrictEqual({
			edited: await cursor(edited),
			deleted: await cursor(deleted),
			same: await cursor(same),
			latest: await cursor(latest),
		}, { edited: 'default', deleted: 'default', same: 'grab', latest: 'grab' });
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
		renderSequenceDiagram(): Promise<void>;
		renderThemedDiagram(source: string): Promise<LabelBox[]>;
		measureContrast(screenshot: string, boxes: readonly LabelBox[]): Promise<number[]>;
		renderNotebookCell(cellId: string, label: string): Promise<void>;
	}
}
