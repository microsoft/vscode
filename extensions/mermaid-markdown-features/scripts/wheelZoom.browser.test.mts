/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Verifies how far one wheel event zooms a diagram in the Markdown preview and in the chat and editor webviews.
// Run with `node --test scripts/wheelZoom.browser.test.mts` from this extension's directory.

import assert from 'node:assert/strict';
import path from 'node:path';
import { it } from 'node:test';
import esbuild from 'esbuild';
import { chromium } from 'playwright';

const extensionDir = path.join(import.meta.dirname, '..');

it('limits Ctrl + mouse wheel zoom without changing pinch or Alt + wheel zoom', async () => {
	const { outputFiles } = await esbuild.build({
		stdin: {
			contents: `
				import { PanZoomHandler } from './preview-src/chat/mermaidWebview';
				import { defaultExtensionConfig } from './preview-src/shared';
				import { DiagramElement } from './preview-src/shared/diagramManager';

				const create = {
					preview: (container, content) => new DiagramElement(container, content, defaultExtensionConfig, undefined),
					webview: (container, content) => new PanZoomHandler(container, content, { getState: () => undefined, setState: () => { } }),
				};

				window.zoomOnce = (kind, init) => {
					const container = document.createElement('div');
					const content = document.createElement('div');
					container.append(content);
					document.body.replaceChildren(container);
					create[kind](container, content);
					container.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }));
					return Number(new DOMMatrix(getComputedStyle(content).transform).a.toFixed(3));
				};
			`,
			resolveDir: extensionDir,
			loader: 'js',
		},
		bundle: true,
		write: false,
		format: 'iife',
		platform: 'browser',
		logLevel: 'silent',
		loader: { '.css': 'text' },
	});

	const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true });
	try {
		const page = await browser.newPage();
		await page.setContent('<!DOCTYPE html><html><body></body></html>');
		await page.addScriptTag({ content: outputFiles[0].text });

		const zoom = (kind: 'preview' | 'webview') => page.evaluate(kind => ({
			ctrlWheel: [-100, 100].map(deltaY => window.zoomOnce(kind, { deltaY, ctrlKey: true })),
			pinch: [-5, 5].map(deltaY => window.zoomOnce(kind, { deltaY, ctrlKey: true })),
			fastPinch: [-15, 15].map(deltaY => window.zoomOnce(kind, { deltaY, ctrlKey: true })),
			altWheel: [-100, 100].map(deltaY => window.zoomOnce(kind, { deltaY, altKey: true })),
		}), kind);

		assert.deepStrictEqual({ preview: await zoom('preview'), webview: await zoom('webview') }, {
			preview: { ctrlWheel: [1.3, 0.7], pinch: [1.1, 0.9], fastPinch: [1.3, 0.7], altWheel: [1.2, 0.8] },
			webview: { ctrlWheel: [1.3, 0.7], pinch: [1.05, 0.95], fastPinch: [1.15, 0.85], altWheel: [1.2, 0.8] },
		});
	} finally {
		await browser.close();
	}
});

declare global {
	interface Window {
		zoomOnce(kind: 'preview' | 'webview', init: WheelEventInit): number;
	}
}
