/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { CodeEditorWidget } from '../../../../browser/widget/codeEditor/codeEditorWidget.js';
import { createTextModel } from '../../../../test/common/testTextModel.js';
import { createCodeEditorServices } from '../../../../test/browser/testCodeEditor.js';
import { FindController, FindStartFocusAction } from '../../browser/findController.js';

suite('FindWidget layout', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const layout of [{ width: 300, nextWidth: 320, mode: 'collapsed' }, { width: 350, nextWidth: 370, mode: 'narrow' }]) {
		for (const readOnly of [true, false]) {
			for (const resized of [false, true]) {
				test(`${layout.mode} find input grows with the editor width (readOnly: ${readOnly}, resized: ${resized})`, async () => {
					const container = mainWindow.document.createElement('div');
					container.style.width = '700px';
					container.style.height = '200px';
					mainWindow.document.body.appendChild(container);
					store.add(toDisposable(() => container.remove()));
					const services = new ServiceCollection(
						[IStorageService, store.add(new InMemoryStorageService())],
						[IContextViewService, new class extends mock<IContextViewService>() {
							override hideContextView(): void { }
						}()],
					);
					const instantiationService = createCodeEditorServices(store, services);
					const editor = store.add(instantiationService.createInstance(CodeEditorWidget, container, {
						dimension: { width: 700, height: 200 }, minimap: { enabled: false }, readOnly,
					}, { contributions: [] }));
					editor.setModel(store.add(createTextModel('find a result')));
					const controller = store.add(instantiationService.createInstance(FindController, editor));
					await controller.start({
						forceRevealReplace: false, seedSearchStringFromSelection: 'none',
						seedSearchStringFromNonEmptySelection: false, seedSearchStringFromGlobalClipboard: false,
						shouldFocus: FindStartFocusAction.NoFocusChange, shouldAnimate: false,
						updateSearchScope: false, loop: true,
					});
					const widget = container.querySelector<HTMLElement>('.find-widget');
					const input = widget?.querySelector<HTMLElement>('.find-part .monaco-inputbox .input');
					assert.ok(widget);
					assert.ok(input);
					const widePadding = mainWindow.getComputedStyle(input).paddingRight;
					if (resized) {
						const sash = widget.querySelector<HTMLElement>('.monaco-sash');
						assert.ok(sash);
						sash.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
						assert.ok(widget.getBoundingClientRect().width > 419);
					}
					const resize = (width: number) => {
						container.style.width = `${width}px`;
						editor.layout({ width, height: 200 });
						editor.render();
						return input.getBoundingClientRect().width;
					};
					const narrow = resize(layout.width);
					assert.strictEqual(widget.classList.contains(`${layout.mode}-find-widget`), true);
					const wider = resize(layout.nextWidth);
					assert.strictEqual(widget.classList.contains(`${layout.mode}-find-widget`), true);
					assert.ok(wider > narrow + 10, JSON.stringify({ narrow, wider }));
					assert.ok(widget.getBoundingClientRect().width < layout.nextWidth);
					const expanded = resize(700);
					assert.strictEqual(widget.classList.contains(`${layout.mode}-find-widget`), false);
					assert.ok(expanded > wider);
					assert.strictEqual(mainWindow.getComputedStyle(input).paddingRight, widePadding);
				});
			}
		}
	}
});
