/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestThemeService } from '../../../../platform/theme/test/common/testThemeService.js';
import { ConnectedTabOutline } from '../../../browser/parts/connectedTabOutline.js';

suite('ConnectedTabOutline', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createOutline() {
		const root = append(mainWindow.document.body, $('.modern-ui-connected-editor-tabs.connected-outline-test'));
		store.add(toDisposable(() => root.remove()));
		const style = append(root, $('style'));
		style.textContent = `
			.connected-outline-test .strip {
				position: relative; width: 300px; height: 32px;
				--modern-ui-connected-tab-border: rgba(255, 0, 255, .4);
				--vscode-strokeThickness: 1px;
			}
			.connected-outline-test .tab-fill {
				position: absolute; inset-inline-start: 80px; width: 80px; top: 0; bottom: 0;
			}
			.connected-outline-test .tab-connected-edge {
				position: absolute; inset: 0; border: 1px solid var(--modern-ui-connected-tab-border);
			}
			.connected-outline-test .tab-fill::before, .connected-outline-test .tab-fill::after {
				content: ''; position: absolute; bottom: 0; width: 14px; height: 14px;
				border-bottom: 1px solid var(--modern-ui-connected-tab-border);
			}
			.connected-outline-test .tab-fill::before { border-right: 1px solid var(--modern-ui-connected-tab-border); border-bottom-right-radius: var(--modern-ui-connected-tab-shoulder-radius, 7px); }
			.connected-outline-test .tab-fill::after { border-left: 1px solid var(--modern-ui-connected-tab-border); border-bottom-left-radius: var(--modern-ui-connected-tab-shoulder-radius, 7px); }
			.connected-outline-test.without-leading-shoulder .tab-fill::before { content: none; }
		`;
		const host = append(root, $('.strip'));
		const tab = append(host, $('.tab.active'));
		const fill = append(tab, $('.tab-fill'));
		const edge = append(fill, $('.tab-connected-edge'));
		const outline = store.add(new ConnectedTabOutline(host, new TestConfigurationService(), new TestThemeService()));
		const path = host.getElementsByTagName('path')[0];
		return { root, host, tab, fill, edge, outline, path };
	}

	async function waitFor(condition: () => boolean): Promise<void> {
		if (condition()) {
			return;
		}
		await new Promise<void>(resolve => {
			const observer = new mainWindow.MutationObserver(() => {
				if (condition()) {
					observer.disconnect();
					resolve();
				}
			});
			store.add(toDisposable(() => observer.disconnect()));
			observer.observe(mainWindow.document.body, { subtree: true, attributes: true, childList: true });
		});
	}

	test('replaces shoulder strokes and baseline with continuous curve-to-run paths', async () => {
		const { host, fill, edge, path } = createOutline();
		await waitFor(() => path.hasAttribute('d'));
		assert.deepStrictEqual({
			path: path.getAttribute('d'),
			color: path.getAttribute('stroke'),
			oldShoulderColor: mainWindow.getComputedStyle(fill, '::after').borderBottomColor,
			capColor: mainWindow.getComputedStyle(edge).borderTopColor,
			clip: host.style.getPropertyValue('--connected-tab-outline-clip-bottom'),
			decorative: path.parentElement?.getAttribute('aria-hidden'),
		}, {
			path: 'M 0 31.5 H 74 A 6.5 6.5 0 0 0 80.5 25 M 159.5 25 A 6.5 6.5 0 0 0 166 31.5 H 300',
			color: 'rgba(255, 0, 255, .4)',
			oldShoulderColor: 'rgba(0, 0, 0, 0)',
			capColor: 'rgba(255, 0, 255, 0.4)',
			clip: '7px',
			decorative: 'true',
		});
	});

	test('repositions from direction changes in local coordinates under CSS zoom', async () => {
		const { root, host, path } = createOutline();
		await waitFor(() => path.hasAttribute('d'));
		root.style.zoom = '2';
		root.dir = 'rtl';
		await waitFor(() => path.getAttribute('d')?.includes('140.5 25') === true);
		host.style.width = '360px';
		await waitFor(() => path.getAttribute('d')?.endsWith('H 360') === true);
		assert.strictEqual(path.getAttribute('d'), 'M 0 31.5 H 194 A 6.5 6.5 0 0 0 200.5 25 M 279.5 25 A 6.5 6.5 0 0 0 286 31.5 H 360');
	});

	test('uses the stroke token for an empty strip and mirrors footer geometry', async () => {
		const { host, tab, path } = createOutline();
		await waitFor(() => path.hasAttribute('d'));
		host.classList.add('footer');
		tab.remove();
		host.style.setProperty('--vscode-strokeThickness', '2px');
		await waitFor(() => path.getAttribute('d') === 'M 0 31 H 300');
		assert.deepStrictEqual({
			path: path.getAttribute('d'),
			stroke: path.getAttribute('stroke-width'),
			transform: path.getAttribute('transform'),
		}, { path: 'M 0 31 H 300', stroke: '2', transform: 'translate(0 32) scale(1 -1)' });
	});

	test('assigns the full square junction to the separator when the shoulder radius is zero', async () => {
		const { host, fill, path } = createOutline();
		await waitFor(() => path.hasAttribute('d'));
		fill.style.setProperty('--modern-ui-connected-tab-shoulder-radius', '0px');
		await waitFor(() => !path.getAttribute('d')?.includes(' A '));
		assert.deepStrictEqual({
			path: path.getAttribute('d'),
			clip: host.style.getPropertyValue('--connected-tab-outline-clip-bottom'),
		}, { path: 'M 0 31.5 H 81 M 159 31.5 L 159.5 31.5 H 300', clip: '1px' });
	});

	test('preserves the exposed baseline when a host omits a shoulder', async () => {
		const { root, path } = createOutline();
		await waitFor(() => path.hasAttribute('d'));
		root.classList.add('without-leading-shoulder');
		await waitFor(() => path.getAttribute('d')?.startsWith('M 0 31.5 H 80 M ') === true);
		assert.strictEqual(path.getAttribute('d'), 'M 0 31.5 H 80 M 159.5 25 A 6.5 6.5 0 0 0 166 31.5 H 300');
	});

	test('restores legacy painting when disabled and removes owned state on disposal', async () => {
		const { root, host, outline, path } = createOutline();
		await waitFor(() => path.hasAttribute('d'));
		root.classList.add('phone-layout');
		await waitFor(() => !host.classList.contains('connected-tab-outline-enabled'));
		const display = mainWindow.getComputedStyle(path.parentElement!).display;
		outline.dispose();
		assert.deepStrictEqual({
			display,
			outlines: host.getElementsByTagName('svg').length,
			top: host.style.getPropertyValue('--connected-tab-outline-clip-top'),
			bottom: host.style.getPropertyValue('--connected-tab-outline-clip-bottom'),
		}, { display: 'none', outlines: 0, top: '', bottom: '' });
	});
});
