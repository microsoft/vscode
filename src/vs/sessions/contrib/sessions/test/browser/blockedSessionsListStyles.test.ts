/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../../../../workbench/browser/media/style.css';
import '../../../../../workbench/contrib/sessions/browser/media/sessionsList.css';
import '../../browser/media/blockedSessionsList.css';
import assert from 'assert';
import { $, append } from '../../../../../base/browser/dom.js';
import { unthemedListStyles } from '../../../../../base/browser/ui/list/listWidget.js';
import { ObjectTree } from '../../../../../base/browser/ui/tree/objectTree.js';
import { ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

suite('Command Center Sessions List Styles', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
		for (const count of [1, 3, 10]) {
			test(`only the last visible row of ${count} sessions has rounded bottom corners in ${theme}`, () => {
				const root = append(mainWindow.document.body, $(`.monaco-workbench.agent-sessions-workbench.context-menu-visible.${theme}`));
				root.style.cssText = [
					'position: absolute',
					'width: 362px',
					'--vscode-spacing-size40: 4px',
					'--vscode-spacing-size60: 6px',
					'--vscode-spacing-size100: 10px',
					'--vscode-cornerRadius-large: 8px',
					'--vscode-editorWidget-border: #112233',
				].join(';');
				store.add(toDisposable(() => root.remove()));

				const popup = append(root, $('.agent-sessions-command-center-list.agent-sessions-blocked-list'));
				const header = append(popup, $('.agent-sessions-blocked-list-header'));
				header.textContent = 'Sessions needing attention';
				const rows = append(popup, $('.agent-sessions-blocked-list-rows'));
				rows.style.width = '360px';
				const listRoot = append(rows, $('.sessions-list-control'));
				const renderer: ITreeRenderer<number, void, HTMLElement> = {
					templateId: 'session',
					renderTemplate: container => append(container, $('.session-item')),
					renderElement: (node, _index, template) => { template.textContent = `Session ${node.element}`; },
					disposeTemplate: () => { },
				};
				const tree = store.add(new ObjectTree<number>('CommandCenterSessionsListStyles', listRoot, {
					getHeight: () => 54,
					getTemplateId: () => 'session',
				}, [renderer], { horizontalScrolling: false }));
				tree.style({ ...unthemedListStyles, listFocusOutline: '#778899' });
				tree.domFocus();
				assert.strictEqual(mainWindow.document.activeElement, tree.getHTMLElement());
				tree.getHTMLElement().classList.add('last-focused');

				const counts = count === 3 ? [3, 1, 3] : count === 10 ? [10, 3] : [1];
				const snapshots = counts.map(currentCount => {
					const height = Math.min(currentCount, 8) * 54;
					rows.style.height = `${height}px`;
					tree.setChildren(null, Array.from({ length: currentCount }, (_, index) => ({ element: index })));
					tree.layout(height, 360);
					const indexes = currentCount > 8 ? [0, 7, currentCount - 1, 7, 0, 7] : currentCount > 1 ? [0, currentCount - 1] : [0];
					return indexes.map((index, position) => {
						tree.setFocus([index]);
						tree.reveal(index);
						const row = listRoot.querySelector<HTMLElement>('.monaco-list-row.focused')!;
						const bounds = row.getBoundingClientRect();
						const popupBounds = popup.getBoundingClientRect();
						const rowsBounds = rows.getBoundingClientRect();
						const style = mainWindow.getComputedStyle(row);
						return {
							left: bounds.left - popupBounds.left,
							right: popupBounds.right - bounds.right,
							top: index === 0 ? bounds.top - rowsBounds.top : null,
							bottom: index === currentCount - 1 || (currentCount > 8 && (position === 1 || position === 5)) ? popupBounds.bottom - bounds.bottom : null,
							corners: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius],
							outline: [style.outlineStyle, style.outlineWidth, style.outlineOffset, style.outlineColor],
						};
					});
				});

				assert.deepStrictEqual(snapshots, counts.map(currentCount => {
					const indexes = currentCount > 8 ? [0, 7, currentCount - 1, 7, 0, 7] : currentCount > 1 ? [0, currentCount - 1] : [0];
					return indexes.map((index, position) => ({
						left: 1,
						right: 1,
						top: index === 0 ? 0 : null,
						bottom: index === currentCount - 1 || (currentCount > 8 && (position === 1 || position === 5)) ? 1 : null,
						corners: index === currentCount - 1 || (currentCount > 8 && (position === 1 || position === 5)) ? ['0px', '0px', '8px', '8px'] : ['0px', '0px', '0px', '0px'],
						outline: ['solid', '1px', '-1px', 'rgb(119, 136, 153)'],
					}));
				}));

				if (count === 10) {
					rows.style.height = `${8 * 54}px`;
					tree.setChildren(null, Array.from({ length: 10 }, (_, index) => ({ element: index })));
					tree.layout(8 * 54, 360);
					tree.scrollTop = 0;
					tree.updateElementHeight(0, 108);
					tree.setFocus([6]);
					tree.reveal(6);
					const row = listRoot.querySelector<HTMLElement>('.monaco-list-row.focused')!;
					const style = mainWindow.getComputedStyle(row);
					assert.deepStrictEqual({
						bottom: popup.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom,
						corners: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius],
					}, { bottom: 1, corners: ['0px', '0px', '8px', '8px'] });
				}
			});
		}
	}
});
