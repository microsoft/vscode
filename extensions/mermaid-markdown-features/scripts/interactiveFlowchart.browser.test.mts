/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Verifies interactive flowchart editing, read-only isolation, live read-only toggling,
// and that double-clicking a node does not trigger native DOM selection over the diagram.
// Run with `node --test scripts/interactiveFlowchart.browser.test.mts` from this extension's directory.

import assert from 'node:assert/strict';
import path from 'node:path';
import { it } from 'node:test';
import esbuild from 'esbuild';
import { chromium } from 'playwright';
import { renderMermaidEditorHtml } from '../src/markdownEditor/editorHtml.ts';

const extensionDir = path.join(import.meta.dirname, '..');

it('keeps read-only mode untouched, toggles interactivity live, and edits labels without stray native selection', async () => {
	const build = (contents: string) => esbuild.build({
		stdin: { contents, resolveDir: extensionDir, loader: 'ts' },
		bundle: true,
		write: false,
		format: 'esm',
		platform: 'browser',
		loader: { '.ttf': 'dataurl', '.css': 'text' },
	});
	const [guest, host] = await Promise.all([
		build(`import './preview-src/markdownEditor/index';`),
		build(`
			import { HubRpcConnection, WindowMessageTransport } from '@vscode/hubrpc/web';
			import { WebEditorHost } from '@vscode/web-editors';
			const frame = document.querySelector('iframe');
			const host = new WebEditorHost({
				connection: HubRpcConnection.fromTransport(new WindowMessageTransport(window, frame.contentWindow, true)),
				initialText: 'flowchart LR\\n  A[First] --> B[Second]\\n',
				readOnly: true,
			});
			const reportedHeights = [];
			host.onDidReportSize(({ height }) => reportedHeights.push(height));
			window.mermaidInteractiveTest = {
				setReadOnly: ro => host.setReadOnly(ro),
				reuse: (text, ro) => host.reuse(text, ro),
				getText: () => host.getText(),
				reportedHeights,
			};
		`),
	]);
	const configSpan = `<span id="markdown-mermaid" aria-hidden="true" data-config="${JSON.stringify({ interactiveEditing: true }).replace(/"/g, '&quot;')}"></span>`;
	const editorHtml = renderMermaidEditorHtml(configSpan);

	const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true });
	try {
		const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
		const errors: string[] = [];
		page.on('pageerror', e => errors.push(e.message));
		await page.route('https://mermaid-interactive.test/**', route => {
			const url = route.request().url();
			const body = url.endsWith('/editor/index.html') ? editorHtml
				: url.endsWith('/editor/markdown-editor.js') ? guest.outputFiles[0].text
					: url.endsWith('/host.js') ? host.outputFiles[0].text
						: `<html><body style="margin: 0"><iframe src="/editor/index.html" style="width: 800px; height: 220px; border: none; display: block"></iframe><script type="module" src="/host.js"></script></body></html>`;
			return route.fulfill({ contentType: url.endsWith('.js') ? 'text/javascript' : 'text/html', body });
		});
		await page.goto('https://mermaid-interactive.test/');
		const frame = page.frames().find(f => f.url().endsWith('/editor/index.html'))!;
		await frame.locator('svg').filter({ hasText: 'First' }).waitFor();

		// 1. Read-only mode: zero interactive DOM, attributes, or injected styles.
		const readOnlyInitial = await frame.evaluate(() => ({
			mmeNodes: document.querySelectorAll('.mme-node').length,
			overlays: document.querySelectorAll('.mme-overlay-layer').length,
			styles: !!document.getElementById('mme-interactive-styles'),
			docClass: document.documentElement.classList.contains('mme-interactive-doc'),
		}));
		assert.deepEqual(readOnlyInitial, { mmeNodes: 0, overlays: 0, styles: false, docClass: false });

		// 2. Toggle to edit mode live: interactive handles attach immediately.
		await page.evaluate(() => window.mermaidInteractiveTest.setReadOnly(false));
		await frame.locator('g.node.mme-node[data-mme-node-id="A"]').waitFor();

		// 3. Double-click node A: inline editor opens without selecting the SVG/iframe, and Enter commits to host.
		await frame.locator('g.node.mme-node[data-mme-node-id="A"]').dblclick();
		const input = frame.locator('input.mme-inline-input');
		await input.waitFor();
		const selectionState = await frame.evaluate(() => {
			const sel = window.getSelection();
			const svg = document.querySelector('svg');
			const activeIsInput = document.activeElement?.classList.contains('mme-inline-input') ?? false;
			const svgSelected = !!sel && !!svg && sel.rangeCount > 0 && sel.containsNode(svg, true);
			return { activeIsInput, svgSelected };
		});
		assert.deepEqual(selectionState, { activeIsInput: true, svgSelected: false });

		await input.fill('Updated');
		await input.press('Enter');
		await frame.locator('svg').filter({ hasText: 'Updated' }).waitFor();
		await page.waitForFunction(() => window.mermaidInteractiveTest.getText().includes('Updated'), { timeout: 5000 });
		assert.equal(await page.evaluate(() => window.mermaidInteractiveTest.getText()), 'flowchart LR\n  A[Updated] --> B[Second]\n');

		// 4. Selecting a node highlights it, blurring the iframe clears selection, and Delete removes the node.
		await frame.locator('g.node.mme-node[data-mme-node-id="B"]').click();
		await frame.locator('.mme-selection-ring').waitFor();
		await page.evaluate(() => {
			const btn = document.createElement('button');
			btn.id = 'outside-focus';
			document.body.appendChild(btn);
			btn.focus();
		});
		await frame.waitForFunction(() => document.querySelectorAll('.mme-selection-ring').length === 0);

		await frame.locator('g.node.mme-node[data-mme-node-id="B"]').click();
		await frame.locator('.mme-selection-ring').waitFor();
		await page.keyboard.press('Delete');
		await page.waitForFunction(() => !window.mermaidInteractiveTest.getText().includes('Second'), { timeout: 5000 });

		// 4b. Single-node diagram: dragging a port outside Mermaid's narrow `<svg>` renders the drag preview
		// in a full-viewport overlay (unclipped) and creates a new connected node on release.
		await frame.locator('g.node.mme-node[data-mme-node-id="A"]').click();
		const dragSetup = await frame.evaluate(() => {
			const mermaidSvg = document.querySelector('main > .mermaid > svg')!.getBoundingClientRect();
			const ports = [...document.querySelectorAll('.mme-port')].map(p => {
				const r = p.getBoundingClientRect();
				return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
			}).sort((a, b) => b.x - a.x);
			return { port: ports[0], svgRight: mermaidSvg.right, frameWidth: document.documentElement.clientWidth };
		});
		const iframeBox = (await page.locator('iframe').boundingBox())!;
		await page.mouse.move(iframeBox.x + dragSetup.port.x, iframeBox.y + dragSetup.port.y);
		await page.mouse.down();
		await page.mouse.move(iframeBox.x + dragSetup.port.x + 180, iframeBox.y + dragSetup.port.y, { steps: 6 });
		const dragOverlayCheck = await frame.evaluate(svgRight => {
			const overlay = document.querySelector('svg.mme-drag-overlay')?.getBoundingClientRect();
			const ghost = document.querySelector('svg.mme-drag-overlay .mme-ghost-node')?.getBoundingClientRect();
			return {
				overlaySpansViewport: !!overlay && overlay.width >= document.documentElement.clientWidth - 1,
				ghostOutsideMermaidSvg: !!ghost && ghost.left > svgRight,
			};
		}, dragSetup.svgRight);
		assert.deepEqual(dragOverlayCheck, { overlaySpansViewport: true, ghostOutsideMermaidSvg: true });
		await page.mouse.up();
		await page.waitForFunction(() => window.mermaidInteractiveTest.getText().includes('Node1[New Node]'), { timeout: 5000 });

		// 5. Frame reuse (`force: true`) re-reports height even when the diagram height is unchanged.
		const countBeforeReuse = await page.evaluate(() => window.mermaidInteractiveTest.reportedHeights.length);
		const currentText = await page.evaluate(() => window.mermaidInteractiveTest.getText());
		await page.evaluate(t => window.mermaidInteractiveTest.reuse(t, false), currentText);
		await page.waitForFunction(n => window.mermaidInteractiveTest.reportedHeights.length > n, countBeforeReuse, { timeout: 5000 });

		// 6. Toggle back to read-only live: all interactive DOM/classes detach cleanly.
		await page.evaluate(() => window.mermaidInteractiveTest.setReadOnly(true));
		await frame.waitForFunction(() => document.querySelectorAll('.mme-node').length === 0);
		const readOnlyAfter = await frame.evaluate(() => ({
			mmeNodes: document.querySelectorAll('.mme-node').length,
			overlays: document.querySelectorAll('.mme-overlay-layer').length,
			docClass: document.documentElement.classList.contains('mme-interactive-doc'),
		}));
		assert.deepEqual(readOnlyAfter, { mmeNodes: 0, overlays: 0, docClass: false });
		assert.deepEqual(errors, []);
	} finally {
		await browser.close();
	}
});
