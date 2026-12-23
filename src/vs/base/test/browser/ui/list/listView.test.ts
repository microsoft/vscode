/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CachedListVirtualDelegate, IListRenderer, IListVirtualDelegate } from '../../../../browser/ui/list/list.js';
import { CheckBoxAccessibleState, ListView } from '../../../../browser/ui/list/listView.js';
import { range } from '../../../../common/arrays.js';
import { timeout } from '../../../../common/async.js';
import { Emitter } from '../../../../common/event.js';
import { DisposableStore, toDisposable } from '../../../../common/lifecycle.js';
import { isLinux } from '../../../../common/platform.js';
import { IRange } from '../../../../common/range.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

suite('ListView', function () {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('clears aria-checked when a row is recycled for a non-checkable item', () => {
		const element = document.createElement('div');
		const listView = store.add(new ListView<CheckBoxAccessibleState | undefined>(element, {
			getHeight: () => 20,
			getTemplateId: () => 'template'
		}, [{
			templateId: 'template',
			renderTemplate() { },
			renderElement() { },
			disposeTemplate() { }
		}], {
			accessibilityProvider: {
				getRole: checked => checked === undefined ? 'option' : 'checkbox',
				isChecked: checked => checked
			}
		}));
		listView.layout(20);
		listView.splice(0, 0, [undefined]);
		const row = listView.domElement(0)!;
		const checkedStates: (CheckBoxAccessibleState | undefined)[] = [undefined, true, undefined, false, undefined, 'mixed', undefined];
		const states = checkedStates.map(checked => {
			listView.splice(0, 1, [checked]);
			return {
				reused: listView.domElement(0) === row,
				checked: row.getAttribute('aria-checked')
			};
		});

		assert.deepStrictEqual(states, [
			{ reused: true, checked: null },
			{ reused: true, checked: 'true' },
			{ reused: true, checked: null },
			{ reused: true, checked: 'false' },
			{ reused: true, checked: null },
			{ reused: true, checked: 'mixed' },
			{ reused: true, checked: null }
		]);
	});

	test('clears aria-checked and its listener when scrolling recycles a row', () => {
		const element = document.createElement('div');
		const onDidChange = store.add(new Emitter<void>());
		let checked: CheckBoxAccessibleState = false;
		const listView = store.add(new ListView<number>(element, {
			getHeight: () => 20,
			getTemplateId: () => 'template'
		}, [{
			templateId: 'template',
			renderTemplate() { },
			renderElement() { },
			disposeTemplate() { }
		}], {
			accessibilityProvider: {
				getRole: item => item === 0 ? 'checkbox' : 'option',
				isChecked: item => item === 0 ? {
					get value() { return checked; },
					onDidChange: onDidChange.event
				} : undefined
			}
		}));
		listView.layout(20);
		listView.splice(0, 0, [0, 1]);
		const row = listView.domElement(0)!;
		const states = [row.getAttribute('aria-checked')];
		checked = true;
		onDidChange.fire();
		states.push(row.getAttribute('aria-checked'));

		listView.scrollTop = 20;
		const reused = listView.domElement(1) === row;
		const listeningWhileRecycled = onDidChange.hasListeners();
		checked = 'mixed';
		onDidChange.fire();
		states.push(row.getAttribute('aria-checked'));

		listView.scrollTop = 0;
		states.push(row.getAttribute('aria-checked'));
		checked = false;
		onDidChange.fire();
		states.push(row.getAttribute('aria-checked'));
		listView.dispose();

		assert.deepStrictEqual({ states, reused, listeningWhileRecycled, listeningAfterDisposal: onDidChange.hasListeners() }, {
			states: ['false', 'true', null, 'mixed', 'false'],
			reused: true,
			listeningWhileRecycled: false,
			listeningAfterDisposal: false
		});
	});

	for (const horizontalScrolling of [false, true]) {
		for (const supportDynamicHeights of [false, true]) {
			if (horizontalScrolling && supportDynamicHeights) {
				continue;
			}
			test(`recovers when rendering collapses the viewport (horizontal: ${horizontalScrolling}, dynamic: ${supportDynamicHeights})`, () => {
				const disposables = store.add(new DisposableStore());
				const element = document.createElement('div');
				const delegate: IListVirtualDelegate<number> = {
					getHeight() { return 20; },
					getTemplateId() { return 'template'; },
					getDynamicHeight() { return 20; }
				};
				const rendered: number[] = [];
				const disposed: number[] = [];
				const dragURIs: number[] = [];
				let templates = 0;
				let collapseOnRender = true;
				const renderer: IListRenderer<number, HTMLElement> = {
					templateId: 'template',
					renderTemplate(container) {
						templates++;
						return container;
					},
					renderElement(value, _index, container) {
						rendered.push(value);
						container.textContent = String(value);
						if (collapseOnRender) {
							collapseOnRender = false;
							listView.layout(0, 200);
						}
					},
					disposeElement(value) { disposed.push(value); },
					disposeTemplate() { templates--; }
				};
				const listView = disposables.add(new ListView<number>(element, delegate, [renderer], {
					horizontalScrolling,
					supportDynamicHeights,
					dnd: {
						getDragElements(value) { return [value]; },
						getDragURI(value) {
							dragURIs.push(value);
							return value === 42 ? 'test:42' : null;
						},
						onDragStart() { },
						onDragOver() { return false; },
						drop() { },
						dispose() { }
					}
				}));
				listView.layout(200, 200);
				listView.splice(0, 0, [42]);

				assert.deepStrictEqual({
					length: listView.length,
					row: listView.domElement(0),
					rowsInDOM: element.querySelectorAll('.monaco-list-row').length,
					rendered,
					disposed,
					dragURIs
				}, {
					length: 1,
					row: null,
					rowsInDOM: 0,
					rendered: [42],
					disposed: [42],
					dragURIs: []
				});

				listView.layout(200, 200);
				const row = listView.domElement(0)!;
				assert.deepStrictEqual({
					text: row.textContent,
					draggable: row.draggable,
					rendered,
					dragURIs,
					templates
				}, {
					text: '42',
					draggable: true,
					rendered: [42, 42],
					dragURIs: [42],
					templates: 1
				});

				listView.splice(0, 1, [7]);
				assert.deepStrictEqual({
					reused: listView.domElement(0) === row,
					text: row.textContent,
					draggable: row.draggable,
					rendered,
					disposed,
					dragURIs
				}, {
					reused: true,
					text: '7',
					draggable: false,
					rendered: [42, 42, 7],
					disposed: [42, 42],
					dragURIs: [42, 7]
				});

				disposables.dispose();
				assert.deepStrictEqual({ templates, disposed }, { templates: 0, disposed: [42, 42, 7] });
			});
		}
	}

	test('does not render stale insertion ranges after a reentrant viewport collapse', () => {
		const element = document.createElement('div');
		let collapseOnRender = false;
		const renderer: IListRenderer<number, HTMLElement> = {
			templateId: 'template',
			renderTemplate(container) { return container; },
			renderElement(value, _index, container) {
				container.textContent = String(value);
				if (collapseOnRender) {
					collapseOnRender = false;
					listView.layout(0, 200);
				}
			},
			disposeTemplate() { }
		};
		const listView = store.add(new ListView<number>(element, {
			getHeight() { return 20; },
			getTemplateId() { return 'template'; }
		}, [renderer]));
		listView.layout(200, 200);
		listView.splice(0, 0, [1, 2, 3]);
		collapseOnRender = true;
		listView.splice(0, 3, [4, 5, 6]);
		const collapsedRows = element.querySelectorAll('.monaco-list-row').length;

		listView.splice(0, 3, [7]);
		listView.layout(200, 200);

		assert.deepStrictEqual({
			collapsedRows,
			length: listView.length,
			renderedRows: Array.from(element.querySelectorAll('.monaco-list-row'), row => row.textContent)
		}, {
			collapsedRows: 0,
			length: 1,
			renderedRows: ['7']
		});
	});

	test('all rows get disposed', function () {
		const element = document.createElement('div');
		element.style.height = '200px';
		element.style.width = '200px';

		const delegate: IListVirtualDelegate<number> = {
			getHeight() { return 20; },
			getTemplateId() { return 'template'; }
		};

		let templatesCount = 0;

		const renderer: IListRenderer<number, void> = {
			templateId: 'template',
			renderTemplate() { templatesCount++; },
			renderElement() { },
			disposeTemplate() { templatesCount--; }
		};

		const listView = new ListView<number>(element, delegate, [renderer]);
		listView.layout(200);

		assert.strictEqual(templatesCount, 0, 'no templates have been allocated');
		listView.splice(0, 0, range(100));
		assert.strictEqual(templatesCount, 10, 'some templates have been allocated');
		listView.dispose();
		assert.strictEqual(templatesCount, 0, 'all templates have been disposed');
	});

	test('batches horizontal width measurements', function () {
		const element = document.createElement('div');
		element.style.height = '100px';
		element.style.width = '200px';
		document.body.appendChild(element);

		const delegate: IListVirtualDelegate<number> = {
			getHeight() { return 20; },
			getTemplateId() { return 'template'; }
		};

		const rows: HTMLElement[] = [];
		const widthReads: { renderedRows: number; fitContentRows: number }[] = [];
		const renderer: IListRenderer<number, void> = {
			templateId: 'template',
			renderTemplate(container) {
				const rowIndex = rows.length;
				const paddingLeft = rowIndex;
				const paddingRight = rowIndex * 2;
				rows.push(container);
				container.style.paddingLeft = `${paddingLeft}px`;
				container.style.paddingRight = `${paddingRight}px`;
				container.style.borderLeft = '1px solid';
				container.style.borderRight = '2px solid';
				Object.defineProperty(container, 'offsetWidth', {
					configurable: true,
					get: () => {
						widthReads.push({
							renderedRows: rows.length,
							fitContentRows: rows.filter(row => row.style.width === 'fit-content').length
						});
						return 100 + rowIndex + paddingLeft + paddingRight + 3;
					}
				});
			},
			renderElement() { },
			disposeTemplate() { }
		};

		const listView = store.add(new ListView<number>(element, delegate, [renderer], { horizontalScrolling: true }));
		store.add(toDisposable(() => element.remove()));
		const expectedBatch = range(5).map(() => ({ renderedRows: 5, fitContentRows: 5 }));
		const results: { phase: string; widthReads: typeof widthReads; contentWidth: number; rowWidths: string[] }[] = [];
		listView.layout(100, 200);
		listView.splice(0, 0, range(10));
		results.push({
			phase: 'splice',
			widthReads: widthReads.slice(),
			contentWidth: listView.contentWidth,
			rowWidths: rows.map(row => row.style.width)
		});

		widthReads.length = 0;
		listView.setScrollTop(100);
		results.push({
			phase: 'scroll',
			widthReads: widthReads.slice(),
			contentWidth: listView.contentWidth,
			rowWidths: rows.map(row => row.style.width)
		});

		widthReads.length = 0;
		listView.updateOptions({ horizontalScrolling: false });
		listView.updateOptions({ horizontalScrolling: true });
		results.push({
			phase: 'enable',
			widthReads: widthReads.slice(),
			contentWidth: listView.contentWidth,
			rowWidths: rows.map(row => row.style.width)
		});

		assert.deepStrictEqual(results, [
			{ phase: 'splice', widthReads: expectedBatch, contentWidth: 0, rowWidths: ['', '', '', '', ''] },
			{ phase: 'scroll', widthReads: expectedBatch, contentWidth: 0, rowWidths: ['', '', '', '', ''] },
			{ phase: 'enable', widthReads: expectedBatch, contentWidth: 116, rowWidths: ['', '', '', '', ''] }
		]);
	});

	test('tracks horizontal scroll offset for viewport-anchored content', function () {
		const element = document.createElement('div');
		element.style.height = '100px';
		element.style.width = '100px';
		document.body.appendChild(element);
		store.add(toDisposable(() => element.remove()));

		const delegate: IListVirtualDelegate<number> = {
			getHeight() { return 20; },
			getTemplateId() { return 'template'; }
		};
		const renderer: IListRenderer<number, HTMLElement> = {
			templateId: 'template',
			renderTemplate(container) {
				Object.defineProperty(container, 'offsetWidth', { configurable: true, get: () => 300 });
				return container;
			},
			renderElement() { },
			disposeTemplate() { }
		};
		const listView = store.add(new ListView<number>(element, delegate, [renderer], { horizontalScrolling: true }));
		listView.layout(100, 100);
		listView.splice(0, 0, [1]);
		listView.updateOptions({ horizontalScrolling: false });
		listView.updateOptions({ horizontalScrolling: true });
		listView.setScrollLeft(50);

		assert.deepStrictEqual({
			scrollLeft: listView.getScrollLeft(),
			cssOffset: element.querySelector<HTMLElement>('.monaco-list')!.style.getPropertyValue('--list-scroll-left-offset')
		}, {
			scrollLeft: 50,
			cssOffset: '50px'
		});
	});

	test('batches dynamic height measurements', function () {
		const element = document.createElement('div');
		element.style.height = '100px';
		element.style.width = '200px';
		document.body.appendChild(element);

		type TestElement = { height: number };
		const publishedHeights = new Map<TestElement, number>();
		const delegate: IListVirtualDelegate<TestElement> = {
			getHeight() { return 25; },
			getTemplateId() { return 'template'; },
			hasDynamicHeight() { return true; },
			setDynamicHeight(element, height) { publishedHeights.set(element, height); }
		};

		const rows: HTMLElement[] = [];
		const heightReads: { renderedRows: number; unconstrainedRows: number }[] = [];
		const renderCounts = new Map<TestElement, number>();
		let disposedElements = 0;
		const renderer: IListRenderer<TestElement, HTMLElement> = {
			templateId: 'template',
			renderTemplate(container) {
				rows.push(container);
				container.style.height = '999px';
				Object.defineProperty(container, 'offsetHeight', {
					configurable: true,
					get: () => {
						heightReads.push({
							renderedRows: rows.filter(row => row.dataset.testHeight !== undefined).length,
							unconstrainedRows: rows.filter(row => row.style.height === '').length
						});
						return Number(container.dataset.testHeight);
					}
				});
				return container;
			},
			renderElement(element, _index, templateData) {
				templateData.dataset.testHeight = String(element.height);
				renderCounts.set(element, (renderCounts.get(element) ?? 0) + 1);
			},
			disposeElement() {
				disposedElements++;
			},
			disposeTemplate() { }
		};

		const elements: TestElement[] = range(10).map(() => ({ height: 5 }));
		const listView = store.add(new ListView<TestElement>(element, delegate, [renderer], { supportDynamicHeights: true }));
		store.add(toDisposable(() => element.remove()));
		listView.layout(100, 200);
		listView.splice(0, 0, elements);

		assert.deepStrictEqual({
			heightReads,
			publishedHeights: elements.map(element => publishedHeights.get(element)),
			renderCounts: elements.map(element => renderCounts.get(element)),
			renderedRows: elements.map((_element, index) => listView.domElement(index) !== null),
			disposedElements
		}, {
			heightReads: [
				{ renderedRows: 4, unconstrainedRows: 4 },
				{ renderedRows: 4, unconstrainedRows: 4 },
				{ renderedRows: 4, unconstrainedRows: 4 },
				{ renderedRows: 4, unconstrainedRows: 4 },
				{ renderedRows: 8, unconstrainedRows: 8 },
				{ renderedRows: 8, unconstrainedRows: 8 },
				{ renderedRows: 8, unconstrainedRows: 8 },
				{ renderedRows: 8, unconstrainedRows: 8 },
				{ renderedRows: 10, unconstrainedRows: 10 },
				{ renderedRows: 10, unconstrainedRows: 10 },
			],
			publishedHeights: [5, 5, 5, 5, 5, 5, 5, 5, 5, 5],
			renderCounts: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
			renderedRows: [true, true, true, true, true, true, true, true, true, true],
			disposedElements: 0
		});
	});

	test('does not render an existing row again when the estimated render range changes', () => {
		const rendered: number[] = [];
		const renderer: IListRenderer<number, HTMLElement> = {
			templateId: 'template',
			renderTemplate(container) { return container; },
			renderElement(value, _index, container) {
				rendered.push(value);
				container.textContent = String(value);
			},
			disposeTemplate() { }
		};
		const list = store.add(new class extends ListView<number> {
			renderWithEstimatedRange(): void {
				this.render({ start: 0, end: 1 }, 0, 100, undefined, undefined);
			}
		}(document.createElement('div'), {
			getHeight() { return 20; },
			getTemplateId() { return 'template'; },
		}, [renderer]));
		list.layout(100, 200);
		list.splice(0, 0, [1, 2]);
		const row = list.domElement(1);
		list.renderWithEstimatedRange();

		assert.deepStrictEqual({ rendered: rendered.sort(), sameRow: list.domElement(1) === row }, {
			rendered: [1, 2],
			sameRow: true,
		});
	});

	test('preserves existing rows while measuring overestimated appended rows', function () {
		const container = document.createElement('div');
		container.style.height = '300px';
		container.style.width = '200px';
		document.body.appendChild(container);

		type TestElement = { height: number };
		type Template = { container: HTMLElement; element?: TestElement };
		const delegate = new class extends CachedListVirtualDelegate<TestElement> {
			protected estimateHeight() { return 200; }
			getTemplateId() { return 'template'; }
			hasDynamicHeight() { return true; }
		};
		const renderer: IListRenderer<TestElement, Template> = {
			templateId: 'template',
			renderTemplate(container) { return { container }; },
			renderElement(element, _index, template) {
				if (template.element !== element) {
					template.element = element;
					const content = document.createElement('div');
					content.style.height = `${element.height}px`;
					template.container.replaceChildren(content);
				}
			},
			disposeTemplate() { }
		};
		const listView = store.add(new ListView<TestElement>(container, delegate, [renderer], { supportDynamicHeights: true }));
		store.add(toDisposable(() => container.remove()));
		listView.layout(300, 200);
		listView.splice(0, 0, [{ height: 400 }]);
		listView.scrollTop = listView.scrollHeight;
		const originalContent = listView.domElement(0)?.firstElementChild;
		assert.ok(originalContent);

		listView.splice(1, 0, [{ height: 30 }, { height: 20 }]);
		listView.scrollTop = listView.scrollHeight;

		assert.deepStrictEqual({
			sameContent: listView.domElement(0)?.firstElementChild === originalContent,
			connected: originalContent.isConnected,
			contentHeight: listView.contentHeight,
			scrollTop: listView.scrollTop,
		}, {
			sameContent: true,
			connected: true,
			contentHeight: 450,
			scrollTop: 150,
		});
	});

	for (const precedingHeight of [1500, 2999, 3000, 3001]) {
		test(`keeps the last row rendered while measuring taller preceding rows with a bottom anchor (${precedingHeight})`, () => {
			const container = document.createElement('div');
			document.body.appendChild(container);
			type Element = { id: number; height: number };
			const rendered: number[] = [];
			const disposed: number[] = [];
			const delegate: IListVirtualDelegate<Element> = {
				getHeight: () => 20,
				getTemplateId: () => 'template',
				hasDynamicHeight: () => true,
				getDynamicHeight: element => element.height,
			};
			const renderer: IListRenderer<Element, HTMLElement> = {
				templateId: 'template',
				renderTemplate: container => container,
				renderElement(element, _index, container) {
					rendered.push(element.id);
					container.textContent = String(element.id);
				},
				disposeElement(element) {
					disposed.push(element.id);
				},
				disposeTemplate() { },
			};
			const list = store.add(new ListView(container, delegate, [renderer], { supportDynamicHeights: true }));
			store.add(toDisposable(() => container.remove()));
			const elements = [{ id: 1, height: 1000 }, { id: 2, height: 2000 }];
			list.layout(100, 200);
			list.withScrollAnchorAtBottom(() => list.splice(0, 0, elements));
			assert.deepStrictEqual({ rendered: rendered.sort(), scrollTop: list.scrollTop, contentHeight: list.contentHeight, last: list.domElement(1)?.textContent }, {
				rendered: [1, 2], scrollTop: 2900, contentHeight: 3000, last: '2',
			});
			const lastRow = list.domElement(1);
			assert.ok(lastRow);
			lastRow.tabIndex = -1;
			lastRow.focus({ preventScroll: true });
			const disposedBefore = disposed.length;
			elements[0].height = precedingHeight;
			list.withScrollAnchorAtBottom(() => list.updateElementHeight(0, precedingHeight, null));
			assert.deepStrictEqual({ sameRow: list.domElement(1) === lastRow, focused: document.activeElement === lastRow, scrollTop: list.scrollTop, rendered, disposed: disposed.slice(disposedBefore) }, {
				sameRow: true, focused: true, scrollTop: precedingHeight + 1900, rendered: [1, 2], disposed: [],
			});
			list.scrollTop = 0;
			assert.throws(() => list.withScrollAnchorAtBottom(() => { throw new Error('test'); }), /test/);
			elements[0].height = 2000;
			list.updateElementHeight(0, 2000, null);
			assert.strictEqual(list.scrollTop, 0, 'The bottom anchor must not outlive the operation');
		});
	}

	test('renders bottom-anchored content that replaces every row only at its final position', () => {
		const container = document.createElement('div');
		document.body.appendChild(container);
		const rendered: number[] = [];
		const disposed: number[] = [];
		const delegate: IListVirtualDelegate<number> = {
			getHeight: () => 20,
			getTemplateId: () => 'template',
			hasDynamicHeight: () => true,
			getDynamicHeight: () => 20,
		};
		const renderer: IListRenderer<number, HTMLElement> = {
			templateId: 'template',
			renderTemplate: container => container,
			renderElement(element, _index, container) {
				rendered.push(element);
				container.textContent = String(element);
			},
			disposeElement(element) {
				disposed.push(element);
			},
			disposeTemplate() { },
		};
		const list = store.add(new ListView(container, delegate, [renderer], { supportDynamicHeights: true }));
		const takeSnapshot = () => ({
			rendered: rendered.splice(0).sort((a, b) => a - b),
			disposed: disposed.splice(0).sort((a, b) => a - b),
			rows: range(list.length).filter(index => list.domElement(index)).map(index => list.element(index)),
			scrollTop: list.scrollTop,
		});
		store.add(toDisposable(() => container.remove()));
		list.layout(100, 200);
		list.withScrollAnchorAtBottom(() => list.splice(0, 0, range(50)));
		const opened = takeSnapshot();
		list.withScrollAnchorAtBottom(() => list.splice(50, 0, [50, 51]));
		const appended = takeSnapshot();
		list.withScrollAnchorAtBottom(() => list.splice(0, 52, range(100, 160)));
		const replaced = takeSnapshot();
		assert.deepStrictEqual({ opened, appended, replaced }, {
			opened: { rendered: [45, 46, 47, 48, 49], disposed: [], rows: [45, 46, 47, 48, 49], scrollTop: 900 },
			// Rows that stay in view keep their rendering.
			appended: { rendered: [50, 51], disposed: [45, 46], rows: [47, 48, 49, 50, 51], scrollTop: 940 },
			replaced: { rendered: [155, 156, 157, 158, 159], disposed: [47, 48, 49, 50, 51], rows: [155, 156, 157, 158, 159], scrollTop: 1100 },
		});
	});

	test('keeps a list without dynamic heights rendered at its scroll position while anchored', () => {
		const container = document.createElement('div');
		document.body.appendChild(container);
		const renderer: IListRenderer<number, HTMLElement> = {
			templateId: 'template',
			renderTemplate: container => container,
			renderElement(element, _index, container) { container.textContent = String(element); },
			disposeTemplate() { },
		};
		const list = store.add(new ListView<number>(container, { getHeight: () => 20, getTemplateId: () => 'template' }, [renderer]));
		store.add(toDisposable(() => container.remove()));
		list.layout(100, 200);
		list.splice(0, 0, range(50));
		list.scrollTop = list.scrollHeight;
		// Growing the padding emits a synchronous scroll event; only lists with dynamic heights re-anchor afterwards.
		list.withScrollAnchorAtBottom(() => list.updateOptions({ paddingBottom: 20 }));
		assert.deepStrictEqual({
			scrollTop: list.scrollTop,
			rowsTop: container.querySelector<HTMLElement>('.monaco-list-rows')?.style.top,
			firstVisibleIndex: list.firstVisibleIndex,
		}, { scrollTop: 900, rowsTop: '-900px', firstVisibleIndex: 45 });
	});

	test('renders the bottom when an anchored replacement ends at the previous scroll position', () => {
		const container = document.createElement('div');
		document.body.appendChild(container);
		type Element = { id: string; height: number };
		const renderer: IListRenderer<Element, HTMLElement> = {
			templateId: 'template',
			renderTemplate: container => container,
			renderElement(element, _index, container) { container.textContent = element.id; },
			disposeTemplate() { },
		};
		// Rows are estimated at half their measured height, so a replacement is first rendered at an estimated bottom.
		const list = store.add(new ListView<Element>(container, {
			getHeight: () => 200,
			getTemplateId: () => 'template',
			hasDynamicHeight: () => true,
			getDynamicHeight: element => element.height,
		}, [renderer], { supportDynamicHeights: true }));
		store.add(toDisposable(() => container.remove()));
		list.layout(100, 200);
		list.withScrollAnchorAtBottom(() => list.splice(0, 0, [{ id: 'a', height: 400 }]));
		// The replacement measures to the previous content height, so its final scroll position emits no scroll event.
		list.withScrollAnchorAtBottom(() => list.splice(0, 1, [{ id: 'b', height: 400 }]));
		assert.deepStrictEqual({
			scrollTop: list.scrollTop,
			rowsTop: container.querySelector<HTMLElement>('.monaco-list-rows')?.style.top,
			row: list.domElement(0)?.textContent,
		}, { scrollTop: 300, rowsTop: '-300px', row: 'b' });
	});

	for (const hide of ['display:none', 'detached'] as const) {
		test(`measures rows only once a hidden list is shown again (${hide})`, () => {
			const container = document.createElement('div');
			document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));
			type Element = { readonly id: number; readonly height: number };
			const delegate = new class extends CachedListVirtualDelegate<Element> {
				protected estimateHeight() { return 100; }
				getTemplateId() { return 'template'; }
				hasDynamicHeight() { return true; }
			};
			let renders = 0;
			const renderer: IListRenderer<Element, HTMLElement> = {
				templateId: 'template',
				renderTemplate(container) {
					const content = document.createElement('div');
					container.appendChild(content);
					return content;
				},
				renderElement(element, _index, content) {
					renders++;
					content.style.height = `${element.height}px`;
				},
				disposeTemplate() { },
			};
			const list = store.add(new ListView<Element>(container, delegate, [renderer], { supportDynamicHeights: true }));
			list.layout(1000, 800);
			const update = (index: number, height: number) => {
				list.withScrollAnchorAtBottom(() => list.splice(index, 1, [{ id: index, height }]));
				list.scrollTop = list.scrollHeight;
			};
			list.withScrollAnchorAtBottom(() => list.splice(0, 0, range(1000).map(id => ({ id, height: 100 }))));
			list.scrollTop = list.scrollHeight;

			if (hide === 'display:none') {
				container.style.display = 'none';
			} else {
				container.remove();
			}
			renders = 0;
			update(999, 300);
			const hidden = { renders, scrollHeight: list.scrollHeight };

			if (hide === 'display:none') {
				container.style.display = '';
			} else {
				document.body.appendChild(container);
			}
			list.withScrollAnchorAtBottom(() => list.layout(1000, 800));
			const shown = { scrollHeight: list.scrollHeight, scrollTop: list.scrollTop, lastRowHeight: list.elementHeight(999) };

			assert.deepStrictEqual({ hidden, shown }, {
				hidden: { renders: 1, scrollHeight: 100000 },
				shown: { scrollHeight: 100200, scrollTop: 99200, lastRowHeight: 300 },
			});
		});
	}

	test('reuses a bounded row pool while measuring appended rows', function () {
		const container = document.createElement('div');
		document.body.appendChild(container);

		type TestElement = { height: number };
		const delegate = new class extends CachedListVirtualDelegate<TestElement> {
			protected estimateHeight() { return 200; }
			getTemplateId() { return 'template'; }
			hasDynamicHeight() { return true; }
		};
		let templatesCount = 0;
		const renderer: IListRenderer<TestElement, HTMLElement> = {
			templateId: 'template',
			renderTemplate(container) {
				templatesCount++;
				const content = document.createElement('div');
				container.appendChild(content);
				return content;
			},
			renderElement(element, _index, content) {
				content.style.height = `${element.height}px`;
			},
			disposeTemplate() { templatesCount--; }
		};
		const listView = new ListView<TestElement>(container, delegate, [renderer], { supportDynamicHeights: true });
		let warmedTemplatesCount = 0;
		let finalTemplatesCount = 0;
		try {
			listView.layout(300, 200);
			for (let batch = 0; batch < 100; batch++) {
				listView.splice(listView.length, 0, [{ height: 30 }, { height: 20 }]);
				listView.scrollTop = listView.scrollHeight;
				if (batch === 49) {
					warmedTemplatesCount = templatesCount;
				}
			}
			finalTemplatesCount = templatesCount;
		} finally {
			listView.dispose();
			container.remove();
		}
		assert.deepStrictEqual({
			allocatedTemplates: warmedTemplatesCount > 0,
			templatesAfterMoreRows: finalTemplatesCount,
			templatesAfterDisposal: templatesCount,
		}, {
			allocatedTemplates: true,
			templatesAfterMoreRows: warmedTemplatesCount,
			templatesAfterDisposal: 0,
		});
	});

	test('updates data-index when reusing dynamic height measurement rows', function () {
		const container = document.createElement('div');
		document.body.appendChild(container);

		type TestElement = { id: string; height: number };
		type Template = { row: HTMLElement; content: HTMLElement };
		const delegate: IListVirtualDelegate<TestElement> = {
			getHeight() { return 25; },
			getTemplateId() { return 'template'; },
			hasDynamicHeight() { return true; }
		};

		const cachedRows = new Set<HTMLElement>();
		let phase: 'single' | 'batched' | undefined;
		const renderedIndices: { phase: string; index: number; dataIndex: string | undefined; reused: boolean }[] = [];
		const contextMenuTargets: { index: number | undefined; element: string | undefined }[] = [];
		const renderer: IListRenderer<TestElement, Template> = {
			templateId: 'template',
			renderTemplate(row) {
				const content = document.createElement('div');
				row.appendChild(content);
				return { row, content };
			},
			renderElement(element, index, { row, content }) {
				content.style.height = `${element.height}px`;
				if (phase) {
					renderedIndices.push({ phase, index, dataIndex: row.dataset.index, reused: cachedRows.has(row) });
					content.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
				}
			},
			disposeTemplate() { }
		};

		const elements: TestElement[] = range(10).map(index => ({ id: String(index), height: 25 }));
		const listView = store.add(new ListView<TestElement>(container, delegate, [renderer], { supportDynamicHeights: true }));
		store.add(listView.onContextMenu(event => {
			contextMenuTargets.push({ index: event.index, element: event.element?.id });
		}));
		store.add(toDisposable(() => container.remove()));
		listView.layout(250, 200);
		listView.splice(0, 0, elements);
		for (let index = 1; index < listView.length; index++) {
			cachedRows.add(listView.domElement(index)!);
		}

		listView.layout(25, 200);
		listView.splice(3, 7);
		assert.strictEqual(listView.domElement(2), null);

		phase = 'single';
		listView.updateElementHeight(2, undefined, null);

		phase = 'batched';
		for (const element of elements) {
			element.height = 5;
		}
		listView.domElement(0)!.querySelector<HTMLElement>('div')!.style.height = '5px';
		listView.rerender();

		assert.deepStrictEqual({
			renderedIndices,
			contextMenuTargets,
			finalIndices: range(listView.length).map(index => listView.domElement(index)?.dataset.index)
		}, {
			renderedIndices: [
				{ phase: 'single', index: 2, dataIndex: '2', reused: true },
				{ phase: 'batched', index: 1, dataIndex: '1', reused: true },
				{ phase: 'batched', index: 2, dataIndex: '2', reused: true }
			],
			contextMenuTargets: [
				{ index: 2, element: '2' },
				{ index: 1, element: '1' },
				{ index: 2, element: '2' }
			],
			finalIndices: ['0', '1', '2']
		});
	});

	test('cleans up retained dynamic height rows after a render error', function () {
		const element = document.createElement('div');
		element.style.height = '100px';
		element.style.width = '200px';
		document.body.appendChild(element);

		type TestElement = { height: number; throwOnRender?: boolean };
		const delegate: IListVirtualDelegate<TestElement> = {
			getHeight() { return 100; },
			getTemplateId() { return 'template'; },
			hasDynamicHeight() { return true; }
		};

		let disposedElements = 0;
		const renderer: IListRenderer<TestElement, HTMLElement> = {
			templateId: 'template',
			renderTemplate(container) {
				Object.defineProperty(container, 'offsetHeight', {
					configurable: true,
					get: () => Number(container.dataset.testHeight)
				});
				return container;
			},
			renderElement(element, _index, templateData) {
				templateData.dataset.testHeight = String(element.height);
				if (element.throwOnRender) {
					throw new Error('render failed');
				}
			},
			disposeElement() {
				disposedElements++;
			},
			disposeTemplate() { }
		};

		const listView = store.add(new ListView<TestElement>(element, delegate, [renderer], { supportDynamicHeights: true }));
		try {
			listView.layout(100, 200);
			assert.throws(() => listView.splice(0, 0, [
				{ height: 20 },
				{ height: 20, throwOnRender: true },
			]), /render failed/);
			assert.deepStrictEqual({
				rowsInDom: element.querySelectorAll('.monaco-list-row').length,
				disposedElements
			}, {
				rowsInDom: 1,
				disposedElements: 1
			});
		} finally {
			// Dispose before a queued animation frame can rerender the element that intentionally throws.
			listView.dispose();
			element.remove();
		}
	});

	test('does not promote a retained row after a reentrant splice', function () {
		const element = document.createElement('div');
		element.style.height = '100px';
		element.style.width = '200px';
		document.body.appendChild(element);

		type TestElement = { id: string; height: number };
		const delegate: IListVirtualDelegate<TestElement> = {
			getHeight() { return 100; },
			getTemplateId() { return 'template'; },
			hasDynamicHeight() { return true; }
		};

		const listViewRef: { value?: ListView<TestElement> } = {};
		let spliceOnRender: TestElement | undefined;
		const renderer: IListRenderer<TestElement, HTMLElement> = {
			templateId: 'template',
			renderTemplate(container) {
				Object.defineProperty(container, 'offsetHeight', {
					configurable: true,
					get: () => Number(container.dataset.testHeight)
				});
				return container;
			},
			renderElement(element, _index, templateData) {
				templateData.textContent = element.id;
				templateData.dataset.testHeight = String(element.height);
				if (spliceOnRender === element) {
					spliceOnRender = undefined;
					listViewRef.value!.splice(0, 1);
				}
			},
			disposeTemplate() { }
		};

		const elements: TestElement[] = range(10).map(index => ({ id: String(index), height: 100 }));
		const listView = listViewRef.value = store.add(new ListView<TestElement>(element, delegate, [renderer], { supportDynamicHeights: true }));
		store.add(toDisposable(() => element.remove()));
		listView.layout(100, 200);
		listView.splice(0, 0, elements);
		elements[0].height = 20;
		elements[1].height = 20;
		listView.domElement(0)!.dataset.testHeight = String(elements[0].height);
		spliceOnRender = elements[1];

		listView.layout(100, 201);

		const renderedRows = range(listView.length)
			.filter(index => listView.domElement(index) !== null)
			.map(index => ({
				element: listView.element(index).id,
				rendered: listView.domElement(index)!.textContent
			}));
		assert.deepStrictEqual({
			length: listView.length,
			renderedRows
		}, {
			length: elements.length - 1,
			renderedRows: [
				{ element: '1', rendered: '1' },
				{ element: '2', rendered: '2' }
			]
		});
	});

	test('preserves delegated height measurements after a reentrant replacement', function () {
		const element = document.createElement('div');
		element.style.height = '100px';
		element.style.width = '200px';
		document.body.appendChild(element);

		type TestElement = { id: string; height: number; delegated?: boolean };
		const delegate: IListVirtualDelegate<TestElement> = {
			getHeight() { return 100; },
			getTemplateId() { return 'template'; },
			hasDynamicHeight() { return true; },
			getDynamicHeight(element) { return element.delegated ? element.height : null; }
		};

		const listViewRef: { value?: ListView<TestElement> } = {};
		let replaceOnRender: TestElement | undefined;
		const replacement: TestElement = { id: 'replacement', height: 100 };
		const renderer: IListRenderer<TestElement, HTMLElement> = {
			templateId: 'template',
			renderTemplate(container) {
				Object.defineProperty(container, 'offsetHeight', {
					configurable: true,
					get: () => Number(container.dataset.testHeight)
				});
				return container;
			},
			renderElement(element, index, templateData) {
				templateData.textContent = element.id;
				templateData.dataset.testHeight = String(element.height);
				if (replaceOnRender === element) {
					replaceOnRender = undefined;
					listViewRef.value!.splice(index, 1, [replacement]);
				}
			},
			disposeTemplate() { }
		};

		const elements: TestElement[] = [
			{ id: 'delegated', height: 100, delegated: true },
			{ id: 'dom', height: 100 },
			{ id: 'last', height: 100 }
		];
		const listView = listViewRef.value = store.add(new class extends ListView<TestElement> {
			includeSecond = false;

			protected override getRenderRange(renderTop: number, renderHeight: number): IRange {
				const renderRange = super.getRenderRange(renderTop, renderHeight);
				if (this.includeSecond) {
					renderRange.end = Math.min(this.length, Math.max(renderRange.end, 2));
				}
				return renderRange;
			}
		}(element, delegate, [renderer], { supportDynamicHeights: true }));
		store.add(toDisposable(() => element.remove()));
		listView.layout(100, 200);
		listView.splice(0, 0, elements);
		elements[0].height = 20;
		listView.includeSecond = true;
		replaceOnRender = elements[1];

		listView.layout(100, 201);

		assert.deepStrictEqual({
			contentHeight: listView.contentHeight,
			elementHeights: range(listView.length).map(index => listView.elementHeight(index)),
			elements: range(listView.length).map(index => listView.element(index).id)
		}, {
			contentHeight: 220,
			elementHeights: [20, 100, 100],
			elements: ['delegated', 'replacement', 'last']
		});
	});

	test('handles removing all items during dynamic height measurement', function () {
		const element = document.createElement('div');
		element.style.height = '100px';
		element.style.width = '200px';
		document.body.appendChild(element);

		type TestElement = { id: string; height: number };
		const delegate: IListVirtualDelegate<TestElement> = {
			getHeight() { return 100; },
			getTemplateId() { return 'template'; },
			hasDynamicHeight() { return true; }
		};

		const listViewRef: { value?: ListView<TestElement> } = {};
		let removeAllOnRender: TestElement | undefined;
		const renderer: IListRenderer<TestElement, HTMLElement> = {
			templateId: 'template',
			renderTemplate(container) {
				Object.defineProperty(container, 'offsetHeight', {
					configurable: true,
					get: () => Number(container.dataset.testHeight)
				});
				return container;
			},
			renderElement(element, _index, templateData) {
				templateData.dataset.testHeight = String(element.height);
				if (removeAllOnRender === element) {
					removeAllOnRender = undefined;
					listViewRef.value!.splice(0, listViewRef.value!.length);
				}
			},
			disposeTemplate() { }
		};

		const elements: TestElement[] = range(3).map(index => ({ id: String(index), height: 100 }));
		const listView = listViewRef.value = store.add(new ListView<TestElement>(element, delegate, [renderer], { supportDynamicHeights: true }));
		store.add(toDisposable(() => element.remove()));
		listView.layout(100, 200);
		listView.splice(0, 0, elements);
		elements[0].height = 20;
		listView.domElement(0)!.dataset.testHeight = String(elements[0].height);
		removeAllOnRender = elements[1];

		listView.layout(100, 201);

		assert.deepStrictEqual({
			length: listView.length,
			rowsInDom: element.querySelectorAll('.monaco-list-row').length
		}, {
			length: 0,
			rowsInDom: 0
		});
	});

	test('handles a reentrant shrink that leaves later probed indices out of bounds', function () {
		const element = document.createElement('div');
		element.style.height = '100px';
		element.style.width = '200px';
		document.body.appendChild(element);

		type TestElement = { id: string; height: number };
		const delegate: IListVirtualDelegate<TestElement> = {
			getHeight() { return 100; },
			getTemplateId() { return 'template'; },
			hasDynamicHeight() { return true; }
		};

		const listViewRef: { value?: ListView<TestElement> } = {};
		let shrinkOnRender: TestElement | undefined;
		const renderer: IListRenderer<TestElement, HTMLElement> = {
			templateId: 'template',
			renderTemplate(container) {
				Object.defineProperty(container, 'offsetHeight', {
					configurable: true,
					get: () => Number(container.dataset.testHeight)
				});
				return container;
			},
			renderElement(element, _index, templateData) {
				templateData.dataset.testHeight = String(element.height);
				if (shrinkOnRender === element) {
					shrinkOnRender = undefined;
					// Shrink mid-loop so the render range's end extends past the model while a later index is still pending.
					listViewRef.value!.splice(1, listViewRef.value!.length - 1);
				}
			},
			disposeTemplate() { }
		};

		const elements: TestElement[] = range(4).map(index => ({ id: String(index), height: 100 }));
		const listView = listViewRef.value = store.add(new class extends ListView<TestElement> {
			includeAll = false;

			protected override getRenderRange(renderTop: number, renderHeight: number): IRange {
				const renderRange = super.getRenderRange(renderTop, renderHeight);
				if (this.includeAll) {
					renderRange.end = this.length;
				}
				return renderRange;
			}
		}(element, delegate, [renderer], { supportDynamicHeights: true }));
		store.add(toDisposable(() => element.remove()));
		listView.layout(100, 200);
		listView.splice(0, 0, elements);
		// Keep later indices in the probe range before row 1's new height is measured.
		listView.includeAll = true;
		elements[0].height = 20;
		listView.domElement(0)!.dataset.testHeight = String(elements[0].height);
		shrinkOnRender = elements[1];

		listView.layout(100, 201);

		assert.deepStrictEqual({
			length: listView.length,
			rowsInDom: element.querySelectorAll('.monaco-list-row').length
		}, {
			length: 1,
			rowsInDom: 1
		});
	});

	test('publishes freshly measured dynamic heights', function () {
		const element = document.createElement('div');
		element.style.height = '200px';
		element.style.width = '200px';
		document.body.appendChild(element);

		type TestElement = { height: number };
		const delegate = new class extends CachedListVirtualDelegate<TestElement> {
			protected estimateHeight() { return 100; }
			getTemplateId() { return 'template'; }
			hasDynamicHeight() { return true; }
			getMeasuredHeight(element: TestElement) { return this.getCachedHeight(element); }
		};
		const renderer: IListRenderer<TestElement, HTMLElement> = {
			templateId: 'template',
			renderTemplate(container) {
				const content = document.createElement('div');
				container.appendChild(content);
				return content;
			},
			renderElement(element, _index, templateData) { templateData.style.height = `${element.height}px`; },
			disposeTemplate() { }
		};

		const elements: TestElement[] = [{ height: 40 }, { height: 100 }, { height: 160 }];
		const listView = store.add(new ListView<TestElement>(element, delegate, [renderer], { supportDynamicHeights: true }));
		store.add(toDisposable(() => element.remove()));
		listView.layout(200, 200);
		listView.splice(0, 0, elements);
		assert.deepStrictEqual(elements.map(element => delegate.getMeasuredHeight(element)), [40, 100, 160]);
	});

	test('publishes positive delegate-provided dynamic heights', function () {
		type TestElement = { height: number };
		const publishedHeights = new Map<TestElement, number>();
		const delegate: IListVirtualDelegate<TestElement> = {
			getHeight() { return 100; },
			getTemplateId() { return 'template'; },
			getDynamicHeight(element) { return element.height; },
			setDynamicHeight(element, height) { publishedHeights.set(element, height); }
		};
		const renderer: IListRenderer<TestElement, void> = {
			templateId: 'template',
			renderTemplate() { },
			renderElement() { },
			disposeTemplate() { }
		};

		const elements: TestElement[] = [{ height: 0 }, { height: 40 }, { height: 100 }, { height: 160 }];
		const listView = store.add(new ListView<TestElement>(document.createElement('div'), delegate, [renderer], { supportDynamicHeights: true }));
		listView.layout(400, 200);
		listView.splice(0, 0, elements);
		assert.deepStrictEqual(elements.map(element => publishedHeights.get(element)), [undefined, 40, 100, 160]);
	});

	for (const { name, mouseDown } of [
		{ name: 'extending user selection with shift click', mouseDown: { shiftKey: true } },
		{ name: 'right-clicking to open a context menu', mouseDown: { button: 2 } },
	]) {
		test(`preserves offscreen rows when ${name}`, function () {
			const element = document.createElement('div');
			document.body.appendChild(element);

			const delegate: IListVirtualDelegate<number> = {
				getHeight() { return 20; },
				getTemplateId() { return 'template'; }
			};
			const renderer: IListRenderer<number, HTMLElement> = {
				templateId: 'template',
				renderTemplate(container) { return container; },
				renderElement(element, _index, container) { container.textContent = String(element); },
				disposeTemplate() { }
			};

			const listView = store.add(new ListView<number>(element, delegate, [renderer], { userSelection: true }));
			const selection = document.getSelection()!;
			store.add(toDisposable(() => {
				selection.removeAllRanges();
				document.dispatchEvent(new Event('selectionchange'));
				element.remove();
			}));
			listView.layout(60, 200);
			listView.splice(0, 0, range(10));

			const firstRow = listView.domElement(0)!;
			const lastSelectedRow = listView.domElement(2)!;
			firstRow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
			firstRow.dispatchEvent(new Event('selectstart', { bubbles: true }));

			const selectionRange = document.createRange();
			selectionRange.setStart(firstRow.firstChild!, 0);
			selectionRange.setEnd(lastSelectedRow.firstChild!, lastSelectedRow.textContent!.length);
			selection.removeAllRanges();
			selection.addRange(selectionRange);
			document.dispatchEvent(new Event('selectionchange'));
			document.dispatchEvent(new MouseEvent('mouseup'));

			listView.setScrollTop(100);
			const extensionRow = listView.domElement(7)!;
			extensionRow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, ...mouseDown }));
			extensionRow.dispatchEvent(new Event('selectstart', { bubbles: true }));
			document.dispatchEvent(new MouseEvent('mousemove', { clientY: 30 }));
			document.dispatchEvent(new MouseEvent('mouseup'));

			assert.strictEqual(listView.domElement(0), firstRow);
		});
	}

	suite('user selection virtualization', () => {
		const rowHeight = 20;

		function createSelectableList(rowCount: number, onRender?: (value: number) => void) {
			const element = document.createElement('div');
			document.body.appendChild(element);
			const delegate: IListVirtualDelegate<number> = {
				getHeight() { return rowHeight; },
				getTemplateId() { return 'template'; }
			};
			const renderer: IListRenderer<number, HTMLElement> = {
				templateId: 'template',
				renderTemplate(container) {
					// Rows are unselectable by default, and `Selection.toString()` skips unselectable text.
					container.style.userSelect = 'text';
					container.style.setProperty('-webkit-user-select', 'text');
					return container;
				},
				renderElement(value, _index, container) {
					onRender?.(value);
					container.textContent = String(value);
				},
				disposeTemplate() { }
			};
			const listView = store.add(new ListView<number>(element, delegate, [renderer], { userSelection: true }));
			const selection = document.getSelection()!;
			store.add(toDisposable(() => {
				selection.removeAllRanges();
				document.dispatchEvent(new Event('selectionchange'));
				element.remove();
			}));
			listView.layout(60, 200);
			listView.splice(0, 0, range(rowCount));

			const selectRows = async (anchor: number, focus: number, waitForClipboard = true, onSelectionEnd?: () => void) => {
				listView.setScrollTop(anchor * rowHeight);
				const anchorRow = listView.domElement(anchor)!;
				const getTextNode = (node: Node): Node => {
					while (node.firstChild) {
						node = node.firstChild;
					}
					return node;
				};
				const anchorText = getTextNode(anchorRow);
				const forward = anchor <= focus;
				const anchorTextLength = anchorText.textContent!.length;
				anchorRow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
				selection.setBaseAndExtent(anchorText, forward ? 0 : anchorTextLength, anchorText, forward ? anchorTextLength : 0);
				document.dispatchEvent(new Event('selectionchange'));

				listView.setScrollTop(focus * rowHeight);
				const focusRow = listView.domElement(focus)!;
				const focusText = getTextNode(focusRow);
				selection.extend(focusText, forward ? focusText.textContent!.length : 0);
				document.dispatchEvent(new Event('selectionchange'));
				document.dispatchEvent(new MouseEvent('mouseup'));
				onSelectionEnd?.();
				if (waitForClipboard) {
					await timeout(0);
				}
			};
			const renderedIndexes = () => [...element.querySelectorAll<HTMLElement>('.monaco-list-row')].map(row => Number(row.dataset.index));

			return { listView, selection, selectRows, renderedIndexes };
		}

		test('renders only the selection edges and viewport when scrolled away', async () => {
			const { listView, selectRows, renderedIndexes } = createSelectableList(1000);
			await selectRows(0, 1);

			listView.setScrollTop(500 * rowHeight);

			assert.deepStrictEqual(renderedIndexes(), [0, 1, 500, 501, 502]);
		});

		test('inserts viewport rows between the selection edges in DOM order', async () => {
			const { listView, selection, selectRows, renderedIndexes } = createSelectableList(1000);
			await selectRows(0, 900);

			listView.setScrollTop(500 * rowHeight);

			assert.deepStrictEqual({
				rendered: renderedIndexes(),
				viewportRowSelected: selection.containsNode(listView.domElement(501)!)
			}, {
				rendered: [0, 500, 501, 502, 900],
				viewportRowSelected: true
			});
		});

		test('renders the whole selection for a copy, then virtualizes again', async () => {
			const { listView, selection, selectRows, renderedIndexes } = createSelectableList(30);
			await selectRows(0, 26);
			listView.setScrollTop(10 * rowHeight);

			listView.domElement(10)!.dispatchEvent(new ClipboardEvent('copy', { bubbles: true }));
			const copiedText = selection.toString().replace(/\s/g, '');
			await timeout(0);

			assert.deepStrictEqual({ copiedText, rendered: renderedIndexes() }, {
				copiedText: range(27).join(''),
				rendered: [0, 10, 11, 12, 26]
			});
		});

		test('copies a selection when every selected row is offscreen', async () => {
			const { listView, selection, selectRows, renderedIndexes } = createSelectableList(1000);
			await selectRows(0, 26);
			listView.setScrollTop(500 * rowHeight);

			listView.domElement(500)!.dispatchEvent(new ClipboardEvent('copy', { bubbles: true }));
			const copiedText = selection.toString().replace(/\s/g, '');
			const renderedDuringCopy = renderedIndexes();
			await timeout(0);

			assert.deepStrictEqual({ copiedText, renderedDuringCopy, renderedAfterCopy: renderedIndexes() }, {
				copiedText: range(27).join(''),
				renderedDuringCopy: [...range(27), 500, 501, 502],
				renderedAfterCopy: [0, 26, 500, 501, 502]
			});
		});

		test('copies a reversed selection through the last row', async () => {
			const { listView, selectRows, renderedIndexes } = createSelectableList(1000);
			await selectRows(999, 970);
			listView.setScrollTop(500 * rowHeight);

			const selectedText = listView.getUserSelectionText().replace(/\s/g, '');
			let renderedDuringCopy: number[] = [];
			listView.domNode.addEventListener('copy', () => renderedDuringCopy = renderedIndexes(), { once: true });
			listView.domElement(500)!.dispatchEvent(new ClipboardEvent('copy', { bubbles: true }));
			await timeout(0);

			assert.deepStrictEqual({ selectedText, renderedDuringCopy, renderedAfterCopy: renderedIndexes() }, {
				selectedText: Array.from({ length: 30 }, (_, index) => String(index + 970)).join(''),
				renderedDuringCopy: [500, 501, 502, ...range(970, 1000)],
				renderedAfterCopy: [500, 501, 502, 970, 999]
			});
		});

		test('copies a single offscreen row selection', async () => {
			const { listView, selection, selectRows, renderedIndexes } = createSelectableList(100);
			await selectRows(25, 25);
			listView.setScrollTop(50 * rowHeight);

			listView.domElement(50)!.dispatchEvent(new ClipboardEvent('copy', { bubbles: true }));
			const copiedText = selection.toString();
			await timeout(0);

			assert.deepStrictEqual({ copiedText, rendered: renderedIndexes() }, {
				copiedText: '25',
				rendered: [25, 50, 51, 52]
			});
		});

		test('does not render unselected rows for a copy', async () => {
			const { listView, selectRows, renderedIndexes } = createSelectableList(1000);
			await selectRows(0, 3);
			listView.setScrollTop(500 * rowHeight);

			listView.domElement(500)!.dispatchEvent(new ClipboardEvent('copy', { bubbles: true }));
			const duringCopy = renderedIndexes();
			await timeout(0);

			assert.deepStrictEqual({ duringCopy, afterCopy: renderedIndexes() }, {
				duringCopy: [0, 1, 2, 3, 500, 501, 502],
				afterCopy: [0, 3, 500, 501, 502]
			});
		});

		test('reads the whole selection without leaving its rows rendered', async () => {
			const { listView, selectRows, renderedIndexes } = createSelectableList(30);
			await selectRows(0, 26);
			listView.setScrollTop(10 * rowHeight);

			const selectedText = listView.getUserSelectionText().replace(/\s/g, '');

			assert.deepStrictEqual({ selectedText, rendered: renderedIndexes() }, {
				selectedText: range(27).join(''),
				rendered: [0, 10, 11, 12, 26]
			});
		});

		test('releases selected rows when rendering them throws', async () => {
			let failingValue: number | undefined;
			const { listView, selectRows, renderedIndexes } = createSelectableList(30, value => {
				if (value === failingValue) {
					throw new Error('render failed');
				}
			});
			await selectRows(0, 26);
			listView.setScrollTop(10 * rowHeight);

			failingValue = 5;
			assert.throws(() => listView.getUserSelectionText(), /render failed/);
			failingValue = undefined;

			assert.deepStrictEqual(renderedIndexes(), [0, 10, 11, 12, 26]);
		});

		test('tracks the selection edges across splices', async () => {
			const { listView, selectRows, renderedIndexes } = createSelectableList(100);
			await selectRows(10, 11);
			listView.setScrollTop(50 * rowHeight);

			listView.splice(0, 5);
			const afterShift = {
				rendered: renderedIndexes(),
				edgeText: listView.domElement(5)!.textContent,
				selectedText: listView.getUserSelectionText().replace(/\s/g, '')
			};
			listView.splice(5, 1);

			assert.deepStrictEqual({ afterShift, afterEdgeDeleted: renderedIndexes() }, {
				afterShift: { rendered: [5, 6, 50, 51, 52], edgeText: '10', selectedText: '1011' },
				afterEdgeDeleted: [50, 51, 52]
			});
		});

		test('renders the full Linux selection for the primary clipboard when selection ends', async () => {
			const { listView, selection, selectRows, renderedIndexes } = createSelectableList(1000);
			let primaryClipboardText = '';
			let copyEvents = 0;
			listView.domNode.addEventListener('copy', () => copyEvents++);
			await selectRows(0, 26, false, () => primaryClipboardText = selection.toString().replace(/\s/g, ''));
			listView.setScrollTop(500 * rowHeight);
			const stateAtSelectionEnd = {
				text: primaryClipboardText,
				copyEvents,
				rendered: renderedIndexes()
			};
			await timeout(0);

			assert.deepStrictEqual({ stateAtSelectionEnd, renderedAfterSelection: renderedIndexes() }, {
				stateAtSelectionEnd: {
					text: isLinux ? range(27).join('') : '026',
					copyEvents: 0,
					rendered: isLinux ? [...range(27), 500, 501, 502] : [0, 26, 500, 501, 502]
				},
				renderedAfterSelection: [0, 26, 500, 501, 502]
			});
		});
	});

	test('does not throw when laid out with a collapsed viewport and zero-height dynamic items', function () {
		type TestElement = { height: number };
		const delegate: IListVirtualDelegate<TestElement> = {
			getHeight() { return 0; },
			getTemplateId() { return 'template'; },
			getDynamicHeight(element) { return element.height; }
		};
		const renderer: IListRenderer<TestElement, void> = {
			templateId: 'template',
			renderTemplate() { },
			renderElement() { },
			disposeTemplate() { }
		};

		const elements: TestElement[] = [{ height: 0 }, { height: 0 }, { height: 0 }];
		const listView = store.add(new ListView<TestElement>(document.createElement('div'), delegate, [renderer], { supportDynamicHeights: true }));
		// Collapsing the viewport before splicing zero-height items previously yielded an inverted range that crashed probeDynamicHeights.
		listView.layout(0, 200);
		assert.doesNotThrow(() => listView.splice(0, 0, elements));
	});
});
