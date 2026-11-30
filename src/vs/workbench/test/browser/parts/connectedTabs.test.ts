/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { $, append } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestThemeService } from '../../../../platform/theme/test/common/testThemeService.js';
import { ConnectedTabOutline, createConnectedTabFill } from '../../../browser/parts/connectedTabs.js';
import '../../../contrib/modernUI/browser/media/connectedEditorTabs.css';
import '../../../contrib/modernUI/browser/media/connectedPaneTabs.css';

suite('ConnectedTabs', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createOutline() {
		const root = append(mainWindow.document.body, $('.modern-ui-connected-editor-tabs.connected-outline-test'));
		store.add(toDisposable(() => root.remove()));
		const style = append(root, $('style'));
		style.textContent = `
			.connected-outline-test .strip {
				position: relative; width: 300px; height: 32px;
				--modern-ui-connected-tab-border: rgba(255, 0, 255, .4);
				--vscode-strokeThickness: 1px; --modern-ui-connected-tab-shoulder-radius: 7px;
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

	test('shared fills follow selection and disabling synchronously without replacing interactive tabs', () => {
		const root = append(mainWindow.document.body, $('.monaco-workbench.modern-ui-tabs.modern-ui-connected-editor-tabs'));
		store.add(toDisposable(() => root.remove()));
		root.style.cssText = '--vscode-strokeThickness: 2px; --modern-ui-connected-tab-cap-radius: 7px; --modern-ui-connected-tab-shoulder-radius: 9px; --modern-ui-connected-tab-border: rgba(255, 0, 255, .4); --modern-ui-connected-tab-current-background: rgba(120, 40, 200, .5); --modern-ui-connected-tab-active-background: rgba(120, 40, 200, .5); --modern-ui-connected-tab-active-hover-background: rgba(120, 40, 200, .5);';
		const tabs = [0, 1].map(() => {
			const tab = append(root, $('.modern-ui-editor-tab', { role: 'tab', tabindex: '0' }));
			return { tab, fill: createConnectedTabFill(tab, '.modern-ui-editor-tab-fill') };
		});
		const selectedFill = (index: number) => {
			tabs.forEach(({ tab }, i) => tab.classList.toggle('active', i === index));
			const style = mainWindow.getComputedStyle(tabs[index].fill);
			return {
				background: style.backgroundColor,
				cap: style.borderTopRightRadius,
				stroke: style.borderTopWidth,
				bottom: style.borderBottomWidth,
				shoulder: mainWindow.getComputedStyle(tabs[index].fill, '::after').borderBottomLeftRadius,
				inactiveShoulder: mainWindow.getComputedStyle(tabs[1 - index].fill, '::after').content,
				decorative: tabs[index].fill.getAttribute('aria-hidden'),
				tabRole: tabs[index].tab.getAttribute('role'),
			};
		};
		const first = selectedFill(0);
		tabs[1].tab.focus();
		const second = selectedFill(1);
		root.classList.remove('modern-ui-connected-editor-tabs');
		assert.deepStrictEqual({ first, second, disabledShoulder: mainWindow.getComputedStyle(tabs[1].fill, '::after').content, focusPreserved: mainWindow.document.activeElement === tabs[1].tab }, {
			first: { background: 'rgba(120, 40, 200, 0.5)', cap: '7px', stroke: '2px', bottom: '0px', shoulder: '9px', inactiveShoulder: 'none', decorative: 'true', tabRole: 'tab' },
			second: { background: 'rgba(120, 40, 200, 0.5)', cap: '7px', stroke: '2px', bottom: '0px', shoulder: '9px', inactiveShoulder: 'none', decorative: 'true', tabRole: 'tab' },
			disabledShoulder: 'none',
			focusPreserved: true,
		});
	});

	test('pane fill and shoulders use the pane surface rather than an inherited editor background', () => {
		const root = append(mainWindow.document.body, $('.monaco-workbench.modern-ui.modern-ui-tabs.modern-ui-connected-editor-tabs'));
		store.add(toDisposable(() => root.remove()));
		root.style.cssText = '--vscode-strokeThickness: 1px; --modern-ui-connected-tab-cap-radius: 5px; --modern-ui-connected-tab-shoulder-radius: 6px; --modern-ui-connected-tab-current-background: red; --modern-ui-connected-tab-surface: rgb(12, 34, 56);';
		const pane = append(root, $('.pane-composite-part'));
		const header = append(pane, $('.header-or-footer.header'));
		const bar = append(append(append(header, $('.composite-bar-container')), $('.composite-bar')), $('.monaco-action-bar'));
		const tab = append(bar, $('.action-item.checked'));
		const fill = createConnectedTabFill(tab, '.active-item-indicator', 'fill');
		const surface = () => ({
			fill: mainWindow.getComputedStyle(fill).backgroundColor,
			shoulder: mainWindow.getComputedStyle(fill, '::after').boxShadow,
			edgeInsideFill: fill.querySelector('.tab-connected-edge')?.parentElement === fill,
		});
		const initial = surface();
		root.style.setProperty('--modern-ui-connected-tab-surface', 'rgb(65, 43, 21)');
		assert.deepStrictEqual({ initial, updated: surface() }, {
			initial: { fill: 'rgb(12, 34, 56)', shoulder: 'rgb(12, 34, 56) -3px 3px 0px 3px', edgeInsideFill: true },
			updated: { fill: 'rgb(65, 43, 21)', shoulder: 'rgb(65, 43, 21) -3px 3px 0px 3px', edgeInsideFill: true },
		});
	});

	test('replaces shoulder strokes and baseline with continuous curve-to-run paths', async () => {
		const { fill, edge, path } = createOutline();
		await waitFor(() => path.hasAttribute('d'));
		assert.deepStrictEqual({
			path: path.getAttribute('d'),
			color: path.getAttribute('stroke'),
			oldShoulderColor: mainWindow.getComputedStyle(fill, '::after').borderBottomColor,
			capColor: mainWindow.getComputedStyle(edge).borderTopColor,
			clip: mainWindow.getComputedStyle(edge).clipPath,
			decorative: path.parentElement?.getAttribute('aria-hidden'),
		}, {
			path: 'M 0 31.5 H 74 A 6.5 6.5 0 0 0 80.5 25 M 159.5 25 A 6.5 6.5 0 0 0 166 31.5 H 300',
			color: 'rgba(255, 0, 255, .4)',
			oldShoulderColor: 'rgba(0, 0, 0, 0)',
			capColor: 'rgba(255, 0, 255, 0.4)',
			clip: 'inset(0px 0px 7px)',
			decorative: 'true',
		});
	});

	test('batches host changes into one redraw without scheduling from its own clipping writes', async () => {
		const { root, host, fill, edge, path } = createOutline();
		await waitFor(() => path.hasAttribute('d'));
		const nextFrame = () => new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		await nextFrame();
		await nextFrame();
		const bounds = sinon.spy(host, 'getBoundingClientRect');
		store.add(toDisposable(() => bounds.restore()));
		fill.style.insetInlineStart = '120px';
		edge.style.top = '-2px';
		root.dir = 'rtl';
		await Promise.resolve();
		const readsBeforeFrame = bounds.callCount;
		await nextFrame();
		const readsAfterFrame = bounds.callCount;
		await nextFrame();
		assert.deepStrictEqual({
			readsBeforeFrame, readsAfterFrame, readsAfterSecondFrame: bounds.callCount,
			path: path.getAttribute('d'),
			top: host.style.getPropertyValue('--connected-tab-outline-clip-top'),
		}, {
			readsBeforeFrame: 0, readsAfterFrame: 1, readsAfterSecondFrame: 1,
			path: 'M 0 31.5 H 94 A 6.5 6.5 0 0 0 100.5 25 M 179.5 25 A 6.5 6.5 0 0 0 186 31.5 H 300',
			top: '2px',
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
		const { fill, edge, path } = createOutline();
		await waitFor(() => path.hasAttribute('d'));
		fill.style.setProperty('--modern-ui-connected-tab-shoulder-radius', '0px');
		await waitFor(() => !path.getAttribute('d')?.includes(' A '));
		assert.deepStrictEqual({
			path: path.getAttribute('d'),
			clip: mainWindow.getComputedStyle(edge).clipPath,
		}, { path: 'M 0 31.5 H 81 M 159 31.5 L 159.5 31.5 H 300', clip: 'inset(0px 0px 1px)' });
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
		}, { display: 'none', outlines: 0, top: '' });
	});
});
