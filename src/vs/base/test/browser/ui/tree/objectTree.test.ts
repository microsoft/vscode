/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { addDisposableListener } from '../../../../browser/dom.js';
import { IContextViewProvider } from '../../../../browser/ui/contextview/contextview.js';
import { IIdentityProvider, IListVirtualDelegate } from '../../../../browser/ui/list/list.js';
import { RenderIndentGuides, TreeRenderer } from '../../../../browser/ui/tree/abstractTree.js';
import { ICompressedTreeNode } from '../../../../browser/ui/tree/compressedObjectTreeModel.js';
import { CompressibleObjectTree, ICompressibleTreeRenderer, IObjectTreeOptions, ObjectTree } from '../../../../browser/ui/tree/objectTree.js';
import { ObjectTreeModel } from '../../../../browser/ui/tree/objectTreeModel.js';
import { IObjectTreeElement, ITreeNode, ITreeRenderer, TreeVisibility } from '../../../../browser/ui/tree/tree.js';
import { mainWindow } from '../../../../browser/window.js';
import { timeout } from '../../../../common/async.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../common/errors.js';
import { Emitter, Event } from '../../../../common/event.js';
import { SetMap } from '../../../../common/map.js';
import { runWithFakedTimers } from '../../../common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';
import { describeRenderedRows, clickElement, dispatchKeydown } from './treeTestUtils.js';

function getRowsTextContent(container: HTMLElement): string[] {
	const rows = [...container.querySelectorAll('.monaco-list-row')];
	rows.sort((a, b) => parseInt(a.getAttribute('data-index')!) - parseInt(b.getAttribute('data-index')!));
	return rows.map(row => row.querySelector('.monaco-tl-contents')!.textContent!);
}

suite('ObjectTree', function () {

	suite('TreeNavigator', function () {
		let tree: ObjectTree<number>;
		let filter = (_: number) => true;

		teardown(() => {
			tree.dispose();
			filter = (_: number) => true;
		});

		ensureNoDisposablesAreLeakedInTestSuite();

		setup(() => {
			const container = document.createElement('div');
			container.style.width = '200px';
			container.style.height = '200px';

			const delegate = new class implements IListVirtualDelegate<number> {
				getHeight() { return 20; }
				getTemplateId(): string { return 'default'; }
			};

			const renderer = new class implements ITreeRenderer<number, void, HTMLElement> {
				readonly templateId = 'default';
				renderTemplate(container: HTMLElement): HTMLElement {
					return container;
				}
				renderElement(element: ITreeNode<number, void>, index: number, templateData: HTMLElement): void {
					templateData.textContent = `${element.element}`;
				}
				disposeTemplate(): void { }
			};

			tree = new ObjectTree<number>('test', container, delegate, [renderer], { filter: { filter: (el) => filter(el) } });
			tree.layout(200);
		});

		test('should be able to navigate', () => {
			tree.setChildren(null, [
				{
					element: 0, children: [
						{ element: 10 },
						{ element: 11 },
						{ element: 12 },
					]
				},
				{ element: 1 },
				{ element: 2 }
			]);

			const navigator = tree.navigate();

			assert.strictEqual(navigator.current(), null);
			assert.strictEqual(navigator.next(), 0);
			assert.strictEqual(navigator.current(), 0);
			assert.strictEqual(navigator.next(), 10);
			assert.strictEqual(navigator.current(), 10);
			assert.strictEqual(navigator.next(), 11);
			assert.strictEqual(navigator.current(), 11);
			assert.strictEqual(navigator.next(), 12);
			assert.strictEqual(navigator.current(), 12);
			assert.strictEqual(navigator.next(), 1);
			assert.strictEqual(navigator.current(), 1);
			assert.strictEqual(navigator.next(), 2);
			assert.strictEqual(navigator.current(), 2);
			assert.strictEqual(navigator.previous(), 1);
			assert.strictEqual(navigator.current(), 1);
			assert.strictEqual(navigator.previous(), 12);
			assert.strictEqual(navigator.previous(), 11);
			assert.strictEqual(navigator.previous(), 10);
			assert.strictEqual(navigator.previous(), 0);
			assert.strictEqual(navigator.previous(), null);
			assert.strictEqual(navigator.next(), 0);
			assert.strictEqual(navigator.next(), 10);
			assert.strictEqual(navigator.first(), 0);
			assert.strictEqual(navigator.last(), 2);
		});

		test('should skip collapsed nodes', () => {
			tree.setChildren(null, [
				{
					element: 0, collapsed: true, children: [
						{ element: 10 },
						{ element: 11 },
						{ element: 12 },
					]
				},
				{ element: 1 },
				{ element: 2 }
			]);

			const navigator = tree.navigate();

			assert.strictEqual(navigator.current(), null);
			assert.strictEqual(navigator.next(), 0);
			assert.strictEqual(navigator.next(), 1);
			assert.strictEqual(navigator.next(), 2);
			assert.strictEqual(navigator.next(), null);
			assert.strictEqual(navigator.previous(), 2);
			assert.strictEqual(navigator.previous(), 1);
			assert.strictEqual(navigator.previous(), 0);
			assert.strictEqual(navigator.previous(), null);
			assert.strictEqual(navigator.next(), 0);
			assert.strictEqual(navigator.first(), 0);
			assert.strictEqual(navigator.last(), 2);
		});

		test('reports the flattened visible render count', () => {
			tree.setChildren(null, [
				{
					element: 0,
					collapsible: true,
					collapsed: false,
					children: [
						{ element: 10 },
						{ element: 11 },
					]
				},
				{
					element: 1,
					collapsible: true,
					collapsed: true,
					children: [
						{ element: 20 },
					]
				},
				{ element: 2 }
			]);

			const expandedRoot = tree.getListRenderCount(null);
			const expandedSubtree = tree.getListRenderCount(0);
			tree.collapse(0);

			assert.deepStrictEqual({
				expandedRoot,
				expandedSubtree,
				collapsedRoot: tree.getListRenderCount(null),
				collapsedSubtree: tree.getListRenderCount(0),
			}, {
				expandedRoot: 5,
				expandedSubtree: 3,
				collapsedRoot: 3,
				collapsedSubtree: 1,
			});
		});

		test('Alt+Left preserves expanded descendants when recursive collapse is enabled', () => {
			tree.updateOptions({ collapseRecursive: true });
			tree.setChildren(null, [{ element: 1, children: [{ element: 2, children: [{ element: 3 }] }] }]);
			tree.setFocus([1]);

			dispatchKeydown(tree.getHTMLElement(), 'ArrowLeft', 'ArrowLeft', 37, true);
			const collapsed = tree.getListRenderCount(null);
			tree.expand(1);
			const reopened = tree.getListRenderCount(null);
			dispatchKeydown(tree.getHTMLElement(), 'ArrowLeft', 'ArrowLeft', 37);
			tree.expand(1);

			assert.deepStrictEqual({ collapsed, reopened, reopenedWithoutAlt: tree.getListRenderCount(null) }, {
				collapsed: 1, reopened: 3, reopenedWithoutAlt: 2,
			});
		});

		test('should skip filtered elements', () => {
			filter = el => el % 2 === 0;

			tree.setChildren(null, [
				{
					element: 0, children: [
						{ element: 10 },
						{ element: 11 },
						{ element: 12 },
					]
				},
				{ element: 1 },
				{ element: 2 }
			]);

			const navigator = tree.navigate();

			assert.strictEqual(navigator.current(), null);
			assert.strictEqual(navigator.next(), 0);
			assert.strictEqual(navigator.next(), 10);
			assert.strictEqual(navigator.next(), 12);
			assert.strictEqual(navigator.next(), 2);
			assert.strictEqual(navigator.next(), null);
			assert.strictEqual(navigator.previous(), 2);
			assert.strictEqual(navigator.previous(), 12);
			assert.strictEqual(navigator.previous(), 10);
			assert.strictEqual(navigator.previous(), 0);
			assert.strictEqual(navigator.previous(), null);
			assert.strictEqual(navigator.next(), 0);
			assert.strictEqual(navigator.next(), 10);
			assert.strictEqual(navigator.first(), 0);
			assert.strictEqual(navigator.last(), 2);
		});

		test('should be able to start from node', () => {
			tree.setChildren(null, [
				{
					element: 0, children: [
						{ element: 10 },
						{ element: 11 },
						{ element: 12 },
					]
				},
				{ element: 1 },
				{ element: 2 }
			]);

			const navigator = tree.navigate(1);

			assert.strictEqual(navigator.current(), 1);
			assert.strictEqual(navigator.next(), 2);
			assert.strictEqual(navigator.current(), 2);
			assert.strictEqual(navigator.previous(), 1);
			assert.strictEqual(navigator.current(), 1);
			assert.strictEqual(navigator.previous(), 12);
			assert.strictEqual(navigator.previous(), 11);
			assert.strictEqual(navigator.previous(), 10);
			assert.strictEqual(navigator.previous(), 0);
			assert.strictEqual(navigator.previous(), null);
			assert.strictEqual(navigator.next(), 0);
			assert.strictEqual(navigator.next(), 10);
			assert.strictEqual(navigator.first(), 0);
			assert.strictEqual(navigator.last(), 2);
		});
	});

	class Delegate implements IListVirtualDelegate<number> {
		getHeight() { return 20; }
		getTemplateId(): string { return 'default'; }
	}

	class Renderer implements ITreeRenderer<number, void, HTMLElement> {
		readonly templateId = 'default';
		renderTemplate(container: HTMLElement): HTMLElement {
			return container;
		}
		renderElement(element: ITreeNode<number, void>, index: number, templateData: HTMLElement): void {
			templateData.textContent = `${element.element}`;
		}
		disposeTemplate(): void { }
	}

	suite('collapseRecursive', function () {
		const store = ensureNoDisposablesAreLeakedInTestSuite();

		function createTree(options: IObjectTreeOptions<number> = {}): ObjectTree<number> {
			const container = document.createElement('div');
			container.style.width = '200px';
			container.style.height = '200px';

			const tree = store.add(new ObjectTree<number>('test', container, new Delegate(), [new Renderer()], options));
			tree.layout(200);
			tree.setChildren(null, [
				{
					element: 1, collapsed: false, children: [{
						element: 11, collapsed: false, children: [{
							element: 111, collapsed: false, children: [{ element: 1111 }]
						}]
					}]
				},
				{ element: 2, collapsed: false, children: [{ element: 21 }] }
			]);
			return tree;
		}

		function getCollapsedState(tree: ObjectTree<number>): boolean[] {
			return [1, 11, 111, 2].map(element => tree.isCollapsed(element));
		}

		test('preserves descendant state by default', () => {
			const tree = createTree();
			const collapseChanged = tree.collapse(1);
			const afterCollapse = getCollapsedState(tree);
			tree.expand(1);
			const toggleChanged = tree.toggleCollapsed(1);
			const afterToggle = getCollapsedState(tree);
			tree.expand(1);

			assert.deepStrictEqual({
				collapseChanged,
				afterCollapse,
				toggleChanged,
				afterToggle,
				rowsAfterExpand: getRowsTextContent(tree.getHTMLElement()),
			}, {
				collapseChanged: true,
				afterCollapse: [true, false, false, false],
				toggleChanged: true,
				afterToggle: [true, false, false, false],
				rowsAfterExpand: ['1', '11', '111', '1111', '2', '21'],
			});
		});

		test('collapses descendants through public methods, clicks and keyboard events', () => {
			const tree = createTree({ collapseRecursive: true });
			const actions = [
				{ input: 'collapse', run: () => tree.collapse(1) },
				{ input: 'toggleCollapsed', run: () => tree.toggleCollapsed(1) },
				{ input: 'twistie click', run: () => clickElement(tree.getHTMLElement().querySelector<HTMLElement>('.monaco-list-row[data-index="0"] .monaco-tl-twistie')!) },
				{ input: 'LeftArrow', run: () => dispatchKeydown(tree.getHTMLElement(), 'ArrowLeft', 'ArrowLeft', 37) },
				{ input: 'Space', run: () => dispatchKeydown(tree.getHTMLElement(), ' ', 'Space', 32) },
			];
			const states = actions.map(({ input, run }) => {
				tree.expandAll();
				tree.setFocus([1]);
				run();
				return { input, collapsed: getCollapsedState(tree) };
			});

			assert.deepStrictEqual(states, [
				{ input: 'collapse', collapsed: [true, true, true, false] },
				{ input: 'toggleCollapsed', collapsed: [true, true, true, false] },
				{ input: 'twistie click', collapsed: [true, true, true, false] },
				{ input: 'LeftArrow', collapsed: [true, true, true, false] },
				{ input: 'Space', collapsed: [true, true, true, false] },
			]);
		});

		test('expands only the target node', () => {
			const tree = createTree({ collapseRecursive: true });
			const actions = [
				{ input: 'expand', run: () => tree.expand(1) },
				{ input: 'toggleCollapsed', run: () => tree.toggleCollapsed(1) },
				{ input: 'RightArrow', run: () => dispatchKeydown(tree.getHTMLElement(), 'ArrowRight', 'ArrowRight', 39) },
				{ input: 'Space', run: () => dispatchKeydown(tree.getHTMLElement(), ' ', 'Space', 32) },
			];
			const states = actions.map(({ input, run }) => {
				tree.collapse(1);
				tree.setFocus([1]);
				run();
				return { input, collapsed: getCollapsedState(tree) };
			});

			assert.deepStrictEqual(states, [
				{ input: 'expand', collapsed: [false, true, true, false] },
				{ input: 'toggleCollapsed', collapsed: [false, true, true, false] },
				{ input: 'RightArrow', collapsed: [false, true, true, false] },
				{ input: 'Space', collapsed: [false, true, true, false] },
			]);
		});

		test('Alt-click reverses recursive collapse and always expands recursively', () => {
			const states = [undefined, true].map(collapseRecursive => {
				const tree = createTree({ collapseRecursive });
				const twistie = tree.getHTMLElement().querySelector<HTMLElement>('.monaco-list-row[data-index="0"] .monaco-tl-twistie')!;
				clickElement(twistie, false, true);
				const afterCollapse = getCollapsedState(tree);
				clickElement(twistie, false, true);
				return { afterCollapse, afterExpand: getCollapsedState(tree) };
			});

			assert.deepStrictEqual(states, [
				{ afterCollapse: [true, true, true, false], afterExpand: [false, false, false, false] },
				{ afterCollapse: [true, false, false, false], afterExpand: [false, false, false, false] },
			]);
		});

		test('Alt+Space and explicit false preserve expanded descendants', () => {
			const tree = createTree({ collapseRecursive: true });
			tree.setFocus([1]);
			dispatchKeydown(tree.getHTMLElement(), ' ', 'Space', 32, true);
			const afterSpace = getCollapsedState(tree);
			tree.expand(1);
			tree.toggleCollapsed(1, false);

			assert.deepStrictEqual({ afterSpace, afterToggle: getCollapsedState(tree) }, {
				afterSpace: [true, false, false, false],
				afterToggle: [true, false, false, false],
			});
		});

		test('supports enabling and disabling the option at runtime', () => {
			const tree = createTree();
			tree.updateOptions({ collapseRecursive: true });
			tree.updateOptions({ indent: 12 });
			tree.collapse(1);
			const enabled = getCollapsedState(tree);
			tree.expandAll();
			tree.updateOptions({ collapseRecursive: false });
			tree.toggleCollapsed(1);

			assert.deepStrictEqual({ enabled, disabled: getCollapsedState(tree) }, {
				enabled: [true, true, true, false],
				disabled: [true, false, false, false],
			});
		});

		test('keeps explicit recursion and collapseAll recursive without duplicate events', () => {
			const states = [false, true].map(collapseRecursive => {
				const tree = createTree({ collapseRecursive });
				const events: (number | null)[] = [];
				store.add(tree.onDidChangeCollapseState(event => events.push(event.node.element)));
				tree.collapse(1, true);
				const afterRecursiveCollapse = events.splice(0);
				tree.expandAll();
				events.length = 0;
				tree.collapseAll();
				const afterCollapseAll = events.splice(0);
				tree.collapseAll();
				return { afterRecursiveCollapse, afterCollapseAll, repeatedEvents: events, collapsed: getCollapsedState(tree) };
			});

			assert.deepStrictEqual(states, [
				{ afterRecursiveCollapse: [1, 11, 111], afterCollapseAll: [1, 11, 111, 2], repeatedEvents: [], collapsed: [true, true, true, true] },
				{ afterRecursiveCollapse: [1, 11, 111], afterCollapseAll: [1, 11, 111, 2], repeatedEvents: [], collapsed: [true, true, true, true] },
			]);
		});

		test('preserves hidden descendants and LeftArrow parent navigation when already collapsed', () => {
			const tree = createTree();
			tree.collapse(11);
			tree.updateOptions({ collapseRecursive: true });
			tree.setFocus([11]);
			const events: (number | null)[] = [];
			store.add(tree.onDidChangeCollapseState(event => events.push(event.node.element)));
			const changed = tree.collapse(11);
			dispatchKeydown(tree.getHTMLElement(), 'ArrowLeft', 'ArrowLeft', 37);

			assert.deepStrictEqual({ changed, collapsed: getCollapsedState(tree), focus: tree.getFocus(), events }, {
				changed: false,
				collapsed: [false, true, false, false],
				focus: [1],
				events: [],
			});
		});

		test('keeps noncollapsible parents unchanged unless recursion is explicit', () => {
			const tree = createTree({ collapseRecursive: true, allowNonCollapsibleParents: true });
			tree.setCollapsible(1, false);
			const collapseChanged = tree.collapse(1);
			const toggleChanged = tree.toggleCollapsed(1);
			const afterNormalCollapse = getCollapsedState(tree);
			const recursiveChanged = tree.collapse(1, true);

			assert.deepStrictEqual({ collapseChanged, toggleChanged, afterNormalCollapse, recursiveChanged, afterRecursiveCollapse: getCollapsedState(tree) }, {
				collapseChanged: false,
				toggleChanged: false,
				afterNormalCollapse: [false, false, false, false],
				recursiveChanged: true,
				afterRecursiveCollapse: [false, true, true, false],
			});
		});
	});

	suite('Lifecycle', () => {
		const store = ensureNoDisposablesAreLeakedInTestSuite();

		test('disposing with a pending active-node update does not reject', async () => {
			const unhandledRejections: string[] = [];
			store.add(addDisposableListener(mainWindow, 'unhandledrejection', event => unhandledRejections.push(String(event.reason))));
			const tree = store.add(new ObjectTree<number>('test', document.createElement('div'), new Delegate(), [new Renderer()]));

			tree.setChildren(null, [{ element: 1 }, { element: 2 }]);
			tree.setFocus([1]);
			tree.setSelection([2]);
			tree.dispose();
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => mainWindow.setTimeout(resolve, 0)));

			assert.deepStrictEqual(unhandledRejections, []);
		});
	});

	suite('Find widget', () => {
		ensureNoDisposablesAreLeakedInTestSuite();

		test('relayouts the not found message when the tree lays out (#275261)', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			let messageLayouts = 0;
			const contextViewProvider: IContextViewProvider = {
				showContextView: delegate => delegate.render(document.createElement('div')),
				hideContextView: () => { },
				layout: () => messageLayouts++,
			};
			// The message only shows while the input has focus, which requires the tree to be in the document.
			const container = mainWindow.document.body.appendChild(document.createElement('div'));
			const tree = new ObjectTree<number>('test', container, new Delegate(), [new Renderer()], {
				contextViewProvider,
				keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: element => `${element}` },
			});

			try {
				tree.layout(200, 200);
				tree.setChildren(null, [{ element: 1 }, { element: 2 }]);
				tree.openFind();

				const input = tree.getHTMLElement().querySelector<HTMLInputElement>('.monaco-tree-type-filter-input input')!;
				input.value = 'zzz';
				input.dispatchEvent(new InputEvent('input'));

				messageLayouts = 0;
				tree.layout(200, 400);

				assert.strictEqual(messageLayouts, 1);
			} finally {
				tree.dispose();
				container.remove();
				await timeout(300);
			}
		}));
	});

	test('applies renderer row class names', function () {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '200px';

		const renderer = new class extends Renderer {
			readonly rowClassName = 'test-tree-row';
		};
		const tree = new ObjectTree<number>('test', container, new Delegate(), [renderer]);
		try {
			tree.layout(200);
			tree.setChildren(null, [{ element: 0 }, { element: 1 }]);

			assert.strictEqual(container.querySelectorAll('.monaco-list-row.test-tree-row').length, 2);
		} finally {
			tree.dispose();
		}
	});

	test('remeasures a wrapped sticky parent when the tree width changes', () => {
		const container = mainWindow.document.body.appendChild(document.createElement('div'));
		const delegate = new class extends Delegate {
			hasDynamicHeight(element: number) { return element === 1; }
		};
		const renderer = new class extends Renderer {
			override renderElement(node: ITreeNode<number, void>, index: number, template: HTMLElement): void {
				template.style.whiteSpace = 'normal';
				template.style.lineHeight = '20px';
				template.textContent = node.element === 1 ? 'wrapped parent' : `${node.element}`;
				template.style.fontFamily = 'monospace';
				template.style.fontSize = '16px';
			}
		};
		const tree = new ObjectTree<number>('test', container, delegate, [renderer], {
			enableStickyScroll: true,
			supportDynamicHeights: true,
			setRowLineHeight: false,
		});
		const resize = (width: number, height = 200) => {
			container.style.width = `${width}px`;
			container.style.height = `${height}px`;
			tree.layout(height, width);
			return tree.stickyScrollDomNode?.querySelector<HTMLElement>('.monaco-tree-sticky-row')?.style.height;
		};
		try {
			resize(130);
			tree.setChildren(null, [{ element: 1, children: Array.from({ length: 30 }, (_, i) => ({ element: i + 2 })) }]);
			tree.scrollTop = 180;
			const tall = [resize(400), resize(130), resize(400)];
			// In an 80px tree the 40% limit allows one line, but not two.
			const short = [resize(400, 80), resize(130, 80), resize(400, 80)];
			assert.deepStrictEqual({ tall, short }, {
				tall: ['20px', '40px', '20px'],
				short: ['20px', undefined, '20px']
			});
		} finally {
			tree.dispose();
			container.remove();
		}
	});

	test('releases off-screen rows after measuring their dynamic height', () => {
		const container = mainWindow.document.body.appendChild(document.createElement('div'));
		const delegate = new class extends Delegate {
			hasDynamicHeight() { return true; }
		};
		const rendered: number[] = [];
		const renderer = new class extends Renderer {
			renderTwistie(element: number) {
				rendered.push(element);
				return false;
			}
		};
		const tree = new ObjectTree<number>('test', container, delegate, [renderer], { supportDynamicHeights: true });
		try {
			tree.layout(20, 200);
			tree.setChildren(null, [{ element: 1 }, { element: 2 }, { element: 3 }]);
			rendered.length = 0;
			tree.updateElementHeight(3, undefined);
			const measured = rendered.slice();
			tree.setChildren(null, []);
			rendered.length = 0;
			tree.updateOptions({ indent: 20 });
			assert.deepStrictEqual({ measured, afterClear: rendered }, { measured: [3], afterClear: [] });
		} finally {
			tree.dispose();
			container.remove();
		}
	});

	test('tracks the sticky scroll DOM node across runtime toggles', function () {
		const disabledContainer = document.createElement('div');
		disabledContainer.style.width = '200px';
		disabledContainer.style.height = '100px';
		const enabledContainer = document.createElement('div');
		enabledContainer.style.width = '200px';
		enabledContainer.style.height = '100px';

		const disabledTree = new ObjectTree<number>('disabled', disabledContainer, new Delegate(), [new Renderer()]);
		const enabledTree = new ObjectTree<number>('enabled', enabledContainer, new Delegate(), [new Renderer()], {
			enableStickyScroll: true,
			stickyScrollMaxItemCount: 1,
		});
		const stickyScrollDomNodeChanges: Array<HTMLElement | undefined> = [];
		const stickyScrollDomNodeListener = enabledTree.onDidChangeStickyScrollDomNode(node => stickyScrollDomNodeChanges.push(node));
		try {
			disabledTree.layout(100);
			enabledTree.layout(100);
			enabledTree.setChildren(null, [{
				element: 0,
				children: [
					{ element: 1 },
					{ element: 2 },
					{ element: 3 },
					{ element: 4 },
					{ element: 5 },
					{ element: 6 },
				]
			}]);

			const stickyScrollDomNode = enabledTree.stickyScrollDomNode;
			const stickyRowsBeforeScroll = stickyScrollDomNode?.querySelectorAll('.monaco-tree-sticky-row').length;
			enabledTree.scrollTop = 1;
			const stickyRowsAfterScroll = stickyScrollDomNode?.querySelectorAll('.monaco-tree-sticky-row').length;
			const isRealContainer = enabledContainer.querySelector('.monaco-tree-sticky-container') === stickyScrollDomNode;
			const stableBeforeToggle = enabledTree.stickyScrollDomNode === stickyScrollDomNode;
			enabledTree.updateOptions({ enableStickyScroll: false });
			const stickyScrollDomNodeWhenDisabled = enabledTree.stickyScrollDomNode;
			const oldDomNodeRemoved = stickyScrollDomNode ? !enabledContainer.contains(stickyScrollDomNode) : false;
			enabledTree.updateOptions({ enableStickyScroll: true });
			const replacementStickyScrollDomNode = enabledTree.stickyScrollDomNode;

			assert.deepStrictEqual({
				disabled: disabledTree.stickyScrollDomNode,
				isRealContainer,
				stableBeforeToggle,
				stickyRowsBeforeScroll,
				stickyRowsAfterScroll,
				stickyScrollDomNodeWhenDisabled,
				oldDomNodeRemoved,
				replacementIsRealContainer: enabledContainer.querySelector('.monaco-tree-sticky-container') === replacementStickyScrollDomNode,
				replacementIsNew: replacementStickyScrollDomNode !== stickyScrollDomNode,
				replacementStickyRows: replacementStickyScrollDomNode?.querySelectorAll('.monaco-tree-sticky-row').length,
				changeKinds: stickyScrollDomNodeChanges.map(node => node ? 'enabled' : 'disabled'),
			}, {
				disabled: undefined,
				isRealContainer: true,
				stableBeforeToggle: true,
				stickyRowsBeforeScroll: 0,
				stickyRowsAfterScroll: 1,
				stickyScrollDomNodeWhenDisabled: undefined,
				oldDomNodeRemoved: true,
				replacementIsRealContainer: true,
				replacementIsNew: true,
				replacementStickyRows: 1,
				changeKinds: ['disabled', 'enabled'],
			});
		} finally {
			stickyScrollDomNodeListener.dispose();
			disabledTree.dispose();
			enabledTree.dispose();
		}
	});

	test('shows the default sticky node after its source row starts scrolling out', function () {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '100px';

		const tree = new ObjectTree<number>('test', container, new Delegate(), [new Renderer()], {
			enableStickyScroll: true,
			stickyScrollMaxItemCount: 1,
		});
		try {
			tree.layout(100);
			tree.setChildren(null, [{
				element: 0,
				children: [
					{ element: 1 },
					{ element: 2 },
					{ element: 3 },
					{ element: 4 },
					{ element: 5 },
					{ element: 6 },
				]
			}]);

			const stickyText = () => container.querySelector<HTMLElement>('.monaco-tree-sticky-row')?.textContent;
			const states = [stickyText()];
			tree.scrollTop = 1;
			states.push(stickyText());

			assert.deepStrictEqual(states, [undefined, '0']);
		} finally {
			tree.dispose();
		}
	});

	test('evaluates a custom sticky source range once per scroll update', function () {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '100px';
		const providerCalls: { element: number; defaultRange: { start: number; end: number } }[] = [];

		const tree = new ObjectTree<number>('test', container, new Delegate(), [new Renderer()], {
			enableStickyScroll: true,
			stickyScrollMaxItemCount: 1,
			stickyScrollNodeSourceRangeProvider: (element, defaultRange) => {
				providerCalls.push({ element, defaultRange });
				return { start: 5, end: 15 };
			},
		});
		try {
			tree.layout(100);
			tree.setChildren(null, [{
				element: 0,
				children: [
					{ element: 1 },
					{ element: 2 },
					{ element: 3 },
					{ element: 4 },
					{ element: 5 },
					{ element: 6 },
				]
			}]);

			tree.scrollTop = 5;
			const stickyAtRangeStart = container.querySelector('.monaco-tree-sticky-row')?.textContent;
			tree.scrollTop = 6;
			const stickyAfterRangeStart = container.querySelector('.monaco-tree-sticky-row')?.textContent;

			assert.deepStrictEqual({
				stickyAtRangeStart,
				stickyAfterRangeStart,
				providerCalls,
			}, {
				stickyAtRangeStart: undefined,
				stickyAfterRangeStart: '0',
				providerCalls: [
					{ element: 0, defaultRange: { start: 0, end: 20 } },
					{ element: 0, defaultRange: { start: 0, end: 20 } },
				],
			});
		} finally {
			tree.dispose();
		}
	});

	test('shrinks a sticky node to its final pixel before the next root', async function () {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '100px';

		const tree = new ObjectTree<number>('test', container, new Delegate(), [new Renderer()], {
			enableStickyScroll: true,
			stickyScrollMaxItemCount: 1,
		});
		try {
			tree.layout(100);
			tree.setChildren(null, [
				{ element: 100, children: [{ element: 1 }, { element: 10 }] },
				{ element: 2 },
				{ element: 3 },
				{ element: 4 },
				{ element: 5 },
				{ element: 6 },
			]);

			tree.scrollTop = 1;
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
			tree.scrollTop = 59;
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
			const stickyBeforeBoundary = container.querySelector<HTMLElement>('.monaco-tree-sticky-row');
			const positionBeforeBoundary = stickyBeforeBoundary?.style.top;
			const visibleHeightBeforeBoundary = stickyBeforeBoundary ? Number.parseFloat(stickyBeforeBoundary.style.top) + Number.parseFloat(stickyBeforeBoundary.style.height) : undefined;
			tree.scrollTop = 60;
			const positionAtBoundary = container.querySelector<HTMLElement>('.monaco-tree-sticky-row')?.style.top;
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
			const stickyAfterBoundary = container.querySelector('.monaco-tree-sticky-row');

			assert.deepStrictEqual({
				positionBeforeBoundary,
				visibleHeightBeforeBoundary,
				positionAtBoundary,
				stickyAfterBoundary: !!stickyAfterBoundary,
			}, {
				positionBeforeBoundary: '-19px',
				visibleHeightBeforeBoundary: 1,
				positionAtBoundary: undefined,
				stickyAfterBoundary: false,
			});
		} finally {
			tree.dispose();
		}
	});

	test('disposing an older render preserves the current node mapping', function () {
		const onDidChangeTwistieState = new Emitter<number>();
		const renderer: ITreeRenderer<number, void, void> = {
			templateId: 'default',
			onDidChangeTwistieState: onDidChangeTwistieState.event,
			renderTemplate() { },
			renderElement() { },
			renderTwistie(_element, twistieElement) {
				twistieElement.dataset.renderCount = String(Number(twistieElement.dataset.renderCount ?? 0) + 1);
				return true;
			},
			disposeTemplate() { }
		};
		const model = new ObjectTreeModel<number>('test');
		model.setChildren(null, [{ element: 1 }]);
		const treeRenderer = new TreeRenderer(
			renderer,
			model,
			model.onDidChangeCollapseState,
			{ elements: [], onDidChange: Event.None },
			new SetMap<ITreeNode<number, void>, HTMLDivElement>()
		);

		try {
			const node = model.getNode(1);
			const firstTemplate = treeRenderer.renderTemplate(document.createElement('div'));
			const secondTemplate = treeRenderer.renderTemplate(document.createElement('div'));
			treeRenderer.renderElement(node, 0, firstTemplate, { height: 100 });
			treeRenderer.renderElement(node, 0, secondTemplate, { height: 100 });

			treeRenderer.disposeElement(node, 0, firstTemplate, { height: 100 });
			onDidChangeTwistieState.fire(1);

			assert.deepStrictEqual({
				firstRenderCount: firstTemplate.twistie.dataset.renderCount,
				secondRenderCount: secondTemplate.twistie.dataset.renderCount
			}, {
				firstRenderCount: '1',
				secondRenderCount: '2'
			});
		} finally {
			treeRenderer.dispose();
			onDidChangeTwistieState.dispose();
		}
	});

	class IdentityProvider implements IIdentityProvider<number> {
		getId(element: number): { toString(): string } {
			return `${element % 100}`;
		}
	}

	test('traits are preserved according to string identity', function () {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '200px';

		const delegate = new Delegate();
		const renderer = new Renderer();
		const identityProvider = new IdentityProvider();

		const tree = new ObjectTree<number>('test', container, delegate, [renderer], { identityProvider });
		tree.layout(200);

		tree.setChildren(null, [{ element: 0 }, { element: 1 }, { element: 2 }, { element: 3 }]);
		tree.setFocus([1]);
		assert.deepStrictEqual(tree.getFocus(), [1]);

		tree.setChildren(null, [{ element: 100 }, { element: 101 }, { element: 102 }, { element: 103 }]);
		assert.deepStrictEqual(tree.getFocus(), [101]);
	});

	test('rendered selection stays in sync with the tree selection when selected rows are spliced', function () {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '400px';

		const tree = new ObjectTree<number>('test', container, new Delegate(), [new Renderer()], { identityProvider: new IdentityProvider(), multipleSelectionSupport: true });
		const getState = () => ({
			selection: tree.getSelection(),
			renderedSelection: [...container.querySelectorAll('.monaco-list-row.selected')]
				.sort((a, b) => parseInt(a.getAttribute('data-index')!) - parseInt(b.getAttribute('data-index')!))
				.map(row => Number(row.querySelector('.monaco-tl-contents')!.textContent))
		});

		try {
			tree.layout(400);
			tree.setChildren(null, [
				{ element: 1, children: [{ element: 11 }, { element: 12 }] },
				{ element: 2, children: [{ element: 21 }, { element: 22 }] },
				{ element: 3, children: [{ element: 31 }, { element: 32 }] },
			]);
			tree.setSelection([11, 21, 31]);

			tree.setChildren(1, [{ element: 11 }, { element: 12 }, { element: 13 }]);
			const afterSetChildren = getState();

			tree.rerender(31);
			tree.rerender(21);
			tree.rerender(11);
			const afterRerender = getState();

			clickElement(container.querySelector('.monaco-list-row[data-index="0"]') as HTMLElement);
			const afterClick = getState();

			assert.deepStrictEqual({ afterSetChildren, afterRerender, afterClick }, {
				afterSetChildren: { selection: [11, 21, 31], renderedSelection: [11, 21, 31] },
				afterRerender: { selection: [11, 21, 31], renderedSelection: [11, 21, 31] },
				afterClick: { selection: [1], renderedSelection: [1] }
			});
		} finally {
			tree.dispose();
		}
	});

	test('active indent guides stay active while setChildren replaces their parent nodes', async function () {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '400px';

		const tree = new ObjectTree<number>('test', container, new Delegate(), [new Renderer()], { identityProvider: new IdentityProvider(), renderIndentGuides: RenderIndentGuides.OnHover });
		const getRowsWithActiveGuide = () => [...container.querySelectorAll('.monaco-list-row')]
			.filter(row => row.querySelector('.indent-guide.active'))
			.sort((a, b) => parseInt(a.getAttribute('data-index')!) - parseInt(b.getAttribute('data-index')!))
			.map(row => Number(row.querySelector('.monaco-tl-contents')!.textContent));

		try {
			tree.layout(400);
			tree.setChildren(null, [{ element: 1, children: [{ element: 11 }, { element: 12 }] }, { element: 2, children: [{ element: 21 }] }]);
			tree.setSelection([11]);
			await timeout(0);
			const selected = getRowsWithActiveGuide();

			tree.setChildren(null, [{ element: 101, children: [{ element: 111 }, { element: 112 }] }, { element: 102, children: [{ element: 121 }] }]);
			const replaced = getRowsWithActiveGuide();
			await timeout(0);
			const replacedSettled = getRowsWithActiveGuide();

			tree.setChildren(null, [{ element: 201, children: [{ element: 212 }] }, { element: 202, children: [{ element: 221 }] }]);
			await timeout(0);
			const selectionRemovedSettled = getRowsWithActiveGuide();

			assert.deepStrictEqual({ selected, replaced, replacedSettled, selectionRemovedSettled }, {
				selected: [11, 12],
				replaced: [111, 112],
				replacedSettled: [111, 112],
				selectionRemovedSettled: [],
			});
		} finally {
			tree.dispose();
		}
	});

	test('updateOptions preserves wrapped identity provider in view options', function () {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '200px';

		const delegate = new Delegate();
		const renderer = new Renderer();
		const identityProvider = {
			getId(element: number): { toString(): string } {
				return `${element}`;
			},
			getGroupId(element: number): number {
				return element % 2;
			}
		};

		const tree = new ObjectTree<number>('test', container, delegate, [renderer], { identityProvider });

		try {
			tree.layout(200);
			tree.setChildren(null, [{ element: 0 }, { element: 1 }, { element: 2 }, { element: 3 }]);

			const firstRow = container.querySelector('.monaco-list-row[data-index="0"]') as HTMLElement;
			const secondRow = container.querySelector('.monaco-list-row[data-index="1"]') as HTMLElement;
			clickElement(firstRow);
			assert.deepStrictEqual(tree.getSelection(), [0]);

			tree.updateOptions({ indent: 12 });

			clickElement(secondRow, true);

			assert.deepStrictEqual(tree.getSelection(), [1]);
		} finally {
			tree.dispose();
		}
	});

	test('updateOptions preserves wrapped accessibility provider for type navigation re-announce', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '200px';

		const delegate = new Delegate();
		const renderer = new Renderer();
		const accessibilityProvider = {
			getAriaLabel(element: number): string {
				assert.strictEqual(typeof element, 'number');
				return `aria ${element}`;
			},
			getWidgetAriaLabel(): string {
				return 'tree';
			}
		};

		const tree = new ObjectTree<number>('test', container, delegate, [renderer], {
			accessibilityProvider,
			keyboardNavigationLabelProvider: {
				getKeyboardNavigationLabel: () => 'a'
			}
		});

		try {
			tree.layout(200);
			tree.setChildren(null, [{ element: 0 }]);
			tree.setFocus([0]);
			tree.domFocus();

			tree.updateOptions({ indent: 12 });

			dispatchKeydown(tree.getHTMLElement(), 'a', 'KeyA', 65);
			// Let the type navigation clear debounce re-announce the focused element before disposing
			await timeout(800);
		} finally {
			tree.dispose();
		}
	}));

	test('renders the rows, levels and positions of the tree as it is expanded, collapsed and filtered', function () {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '400px';

		const renderer: ITreeRenderer<string, void, HTMLElement> = {
			templateId: 'default',
			renderTemplate: container => container,
			renderElement: (node, _index, templateData) => { templateData.textContent = node.element; },
			disposeTemplate: () => { },
		};
		let query = '';
		const tree = new ObjectTree<string>('test', container, new Delegate(), [renderer], {
			identityProvider: { getId: element => element },
			accessibilityProvider: { getAriaLabel: element => element, getWidgetAriaLabel: () => 'test' },
			// Like the filters of views, a folder shows while one of its descendants matches
			filter: { filter: element => !query || element.includes(query) ? TreeVisibility.Visible : TreeVisibility.Recurse },
		});
		const twistie = (element: string) => container.querySelector<HTMLElement>(`.monaco-list-row[aria-label="${element}"] .monaco-tl-twistie`)!;
		const press = (key: string, code: string, keyCode: number) => dispatchKeydown(tree.getHTMLElement(), key, code, keyCode);

		try {
			tree.layout(400);
			tree.setChildren(null, [
				{
					element: 'src', children: [
						{ element: 'app', collapsed: true, children: [{ element: 'main.ts' }, { element: 'util.ts' }] },
						{ element: 'test', children: [{ element: 'main.test.ts' }] },
					]
				},
				{ element: 'README.md' },
				{ element: 'package.json' },
			]);
			const initial = describeRenderedRows(container);

			clickElement(twistie('app'));
			const twistieClicked = describeRenderedRows(container);

			tree.setFocus(['test']);
			press('ArrowLeft', 'ArrowLeft', 37);
			const leftArrowCollapsed = describeRenderedRows(container);

			press('ArrowLeft', 'ArrowLeft', 37);
			press(' ', 'Space', 32);
			const leftArrowFocusedParentAndSpaceCollapsed = describeRenderedRows(container);

			press('ArrowRight', 'ArrowRight', 39);
			const rightArrowExpanded = describeRenderedRows(container);

			tree.expandAll();
			const allExpanded = describeRenderedRows(container);

			query = 'main';
			tree.refilter();
			const filtered = describeRenderedRows(container);

			// Like files created while a view is filtered
			tree.setChildren('test', [{ element: 'main.test.ts' }, { element: 'fixtures', children: [{ element: 'data.json' }] }, { element: 'main.e2e.ts' }]);
			const childrenAddedWhileFiltered = describeRenderedRows(container);

			tree.collapseAll();
			const filteredAndAllCollapsed = describeRenderedRows(container);

			query = '';
			tree.refilter();
			const unfilteredWhileCollapsed = describeRenderedRows(container);

			tree.expandAll();
			const unfilteredAndAllExpanded = describeRenderedRows(container);

			tree.setSelection(['main.ts', 'util.ts']);
			tree.setFocus(['util.ts']);
			tree.setChildren('app', [{ element: 'main.ts' }, { element: 'index.ts' }]);
			const selectedChildrenReplaced = describeRenderedRows(container);

			assert.deepStrictEqual({ initial, twistieClicked, leftArrowCollapsed, leftArrowFocusedParentAndSpaceCollapsed, rightArrowExpanded, allExpanded, filtered, childrenAddedWhileFiltered, filteredAndAllCollapsed, unfilteredWhileCollapsed, unfilteredAndAllExpanded, selectedChildrenReplaced }, {
				initial: [
					'src 1/3 expanded',
					'  app 1/2 collapsed',
					'  test 2/2 expanded',
					'    main.test.ts 1/1',
					'README.md 2/3',
					'package.json 3/3',
				],
				twistieClicked: [
					'src 1/3 expanded',
					'  app 1/2 expanded focused',
					'    main.ts 1/2',
					'    util.ts 2/2',
					'  test 2/2 expanded',
					'    main.test.ts 1/1',
					'README.md 2/3',
					'package.json 3/3',
				],
				leftArrowCollapsed: [
					'src 1/3 expanded',
					'  app 1/2 expanded',
					'    main.ts 1/2',
					'    util.ts 2/2',
					'  test 2/2 collapsed focused',
					'README.md 2/3',
					'package.json 3/3',
				],
				leftArrowFocusedParentAndSpaceCollapsed: [
					'src 1/3 collapsed focused',
					'README.md 2/3',
					'package.json 3/3',
				],
				rightArrowExpanded: [
					'src 1/3 expanded focused',
					'  app 1/2 expanded',
					'    main.ts 1/2',
					'    util.ts 2/2',
					'  test 2/2 collapsed',
					'README.md 2/3',
					'package.json 3/3',
				],
				allExpanded: [
					'src 1/3 expanded focused',
					'  app 1/2 expanded',
					'    main.ts 1/2',
					'    util.ts 2/2',
					'  test 2/2 expanded',
					'    main.test.ts 1/1',
					'README.md 2/3',
					'package.json 3/3',
				],
				filtered: [
					'src 1/1 expanded focused',
					'  app 1/2 expanded',
					'    main.ts 1/1',
					'  test 2/2 expanded',
					'    main.test.ts 1/1',
				],
				childrenAddedWhileFiltered: [
					'src 1/1 expanded focused',
					'  app 1/2 expanded',
					'    main.ts 1/1',
					'  test 2/2 expanded',
					'    main.test.ts 1/2',
					'    main.e2e.ts 2/2',
				],
				filteredAndAllCollapsed: [
					'src 1/1 collapsed focused',
				],
				unfilteredWhileCollapsed: [
					'src 1/3 collapsed focused',
					'README.md 2/3',
					'package.json 3/3',
				],
				unfilteredAndAllExpanded: [
					'src 1/3 expanded focused',
					'  app 1/2 expanded',
					'    main.ts 1/2',
					'    util.ts 2/2',
					'  test 2/2 expanded',
					'    main.test.ts 1/3',
					'    fixtures 2/3 expanded',
					'      data.json 1/1',
					'    main.e2e.ts 3/3',
					'README.md 2/3',
					'package.json 3/3',
				],
				selectedChildrenReplaced: [
					'src 1/3 expanded',
					'  app 1/2 expanded',
					'    main.ts 1/2 selected',
					'    index.ts 2/2',
					'  test 2/2 expanded',
					'    main.test.ts 1/3',
					'    fixtures 2/3 expanded',
					'      data.json 1/1',
					'    main.e2e.ts 3/3',
					'README.md 2/3',
					'package.json 3/3',
				],
			});
		} finally {
			tree.dispose();
		}
	});

	test('drops the focus and selection of removed descendants, and keeps those of descendants that move to a new parent', function () {
		const renderer: ITreeRenderer<string, void, HTMLElement> = {
			templateId: 'default',
			renderTemplate: container => container,
			renderElement: (node, _index, templateData) => { templateData.textContent = node.element; },
			disposeTemplate: () => { },
		};
		const replaceChildren = (identityProvider: IIdentityProvider<string> | undefined, children: IObjectTreeElement<string>[]) => {
			const container = document.createElement('div');
			container.style.width = '200px';
			container.style.height = '400px';
			const tree = new ObjectTree<string>('test', container, new Delegate(), [renderer], {
				identityProvider,
				accessibilityProvider: { getAriaLabel: element => element, getWidgetAriaLabel: () => 'test' },
			});

			try {
				tree.layout(400);
				tree.setChildren(null, [{ element: 'a', children: [{ element: 'x' }, { element: 'y' }] }, { element: 'b' }]);
				tree.setSelection(['x', 'y']);
				tree.setFocus(['y']);
				tree.setChildren(null, children);
				return { rows: describeRenderedRows(container), selection: tree.getSelection(), focus: tree.getFocus() };
			} finally {
				tree.dispose();
			}
		};

		// Like deleting a folder with selected files
		const removed = replaceChildren(undefined, [{ element: 'b' }]);
		// Like regrouping selected elements under a new parent, where they keep their identity
		const moved = replaceChildren({ getId: element => element }, [{ element: 'c', children: [{ element: 'x' }, { element: 'y' }] }, { element: 'b' }]);

		assert.deepStrictEqual({ removed, moved }, {
			removed: { rows: ['b 1/1'], selection: [], focus: [] },
			moved: {
				rows: ['c 1/2 expanded', '  x 1/2 selected', '  y 2/2 focused selected', 'b 2/2'],
				selection: ['x', 'y'],
				focus: ['y'],
			},
		});
	});

	test('reads a virtualized user selection', function () {
		const container = document.body.appendChild(document.createElement('div'));
		const delegate: IListVirtualDelegate<number> = {
			getHeight: () => 20,
			getTemplateId: () => 'default'
		};
		const renderer: ITreeRenderer<number, void, HTMLElement> = {
			templateId: 'default',
			renderTemplate: container => {
				container.style.userSelect = 'text';
				container.style.setProperty('-webkit-user-select', 'text');
				return container;
			},
			renderElement: (node, _index, templateData) => { templateData.textContent = String(node.element); },
			disposeTemplate: () => { }
		};
		const tree = new ObjectTree<number>('test', container, delegate, [renderer], { userSelection: true });
		const selection = document.getSelection()!;
		const row = (index: number) => container.querySelector<HTMLElement>(`.monaco-list-row[data-index="${index}"]`)!;
		const contents = (index: number) => row(index).querySelector<HTMLElement>('.monaco-tl-contents')!;
		const text = (index: number) => {
			let node: Node = contents(index);
			while (node.firstChild) {
				node = node.firstChild;
			}
			return node;
		};

		try {
			tree.layout(60);
			tree.setChildren(null, Array.from({ length: 1000 }, (_, element) => ({ element })));
			row(0).dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
			selection.setBaseAndExtent(text(0), 0, text(0), text(0).textContent!.length);
			document.dispatchEvent(new globalThis.Event('selectionchange'));

			tree.scrollTop = 900 * 20;
			selection.extend(text(900), text(900).textContent!.length);
			document.dispatchEvent(new globalThis.Event('selectionchange'));
			document.dispatchEvent(new MouseEvent('mouseup'));
			tree.scrollTop = 500 * 20;

			assert.strictEqual(tree.getUserSelectionText().replace(/\s/g, ''), Array.from({ length: 901 }, (_, index) => String(index)).join(''));
		} finally {
			selection.removeAllRanges();
			document.dispatchEvent(new globalThis.Event('selectionchange'));
			tree.dispose();
			container.remove();
		}
	});
});

suite('CompressibleObjectTree', function () {

	class Delegate implements IListVirtualDelegate<number> {
		getHeight() { return 20; }
		getTemplateId(): string { return 'default'; }
	}

	class Renderer implements ICompressibleTreeRenderer<number, void, HTMLElement> {
		readonly templateId = 'default';
		renderTemplate(container: HTMLElement): HTMLElement {
			return container;
		}
		renderElement(node: ITreeNode<number, void>, _: number, templateData: HTMLElement): void {
			templateData.textContent = `${node.element}`;
		}
		renderCompressedElements(node: ITreeNode<ICompressedTreeNode<number>, void>, _: number, templateData: HTMLElement): void {
			templateData.textContent = `${node.element.elements.join('/')}`;
		}
		disposeTemplate(): void { }
	}

	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	test('empty', function () {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '200px';

		const tree = ds.add(new CompressibleObjectTree<number>('test', container, new Delegate(), [new Renderer()]));
		tree.layout(200);

		assert.strictEqual(getRowsTextContent(container).length, 0);
	});

	test('simple', function () {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '200px';

		const tree = ds.add(new CompressibleObjectTree<number>('test', container, new Delegate(), [new Renderer()]));
		tree.layout(200);

		tree.setChildren(null, [
			{
				element: 0, children: [
					{ element: 10 },
					{ element: 11 },
					{ element: 12 },
				]
			},
			{ element: 1 },
			{ element: 2 }
		]);

		assert.deepStrictEqual(getRowsTextContent(container), ['0', '10', '11', '12', '1', '2']);
	});

	test('reads the children of a compressed folder once when preserving selection across a refresh', () => {
		const tree = ds.add(new CompressibleObjectTree<number>('test', document.createElement('div'), new Delegate(), [new Renderer()], {
			identityProvider: { getId: String }
		}));
		tree.layout(200);
		const files = Array.from({ length: 100 }, (_, i) => ({ element: i + 2 }));
		const folders = [{ element: 0, children: [{ element: 1, children: files }] }];
		tree.setChildren(null, folders);
		const selected = files.at(-1)!.element;
		tree.setSelection([selected]);

		const reads = sinon.spy(tree.getNode(1), 'children', ['get']).get;
		try {
			tree.setChildren(null, folders);
			assert.deepStrictEqual({ selection: tree.getSelection(), reads: reads.callCount }, { selection: [selected], reads: 1 });
		} finally {
			reads.restore();
		}
	});

	test('drops sticky nodes that do not fit in a short tree', function () {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '100px';

		const unexpectedErrors: unknown[] = [];
		const previousHandler = errorHandler.getUnexpectedErrorHandler();
		setUnexpectedErrorHandler(e => unexpectedErrors.push(e));

		const tree = ds.add(new CompressibleObjectTree<number>('test', container, new Delegate(), [new Renderer()], {
			enableStickyScroll: true,
		}));
		try {
			tree.layout(100);
			tree.setChildren(null, [{
				element: 0,
				children: [
					{ element: 1 },
					{ element: 2 },
					{ element: 3 },
					{ element: 4 },
					{ element: 5 },
					{ element: 6 },
				]
			}]);

			const stickyText = () => container.querySelector<HTMLElement>('.monaco-tree-sticky-row')?.textContent;
			tree.scrollTop = 1;
			const stickyInTallTree = stickyText();
			// The max sticky widget height (40% of 40px) is now smaller than a single row
			tree.layout(40);
			const stickyInShortTree = stickyText();

			assert.deepStrictEqual({ stickyInTallTree, stickyInShortTree, unexpectedErrors }, {
				stickyInTallTree: '0',
				stickyInShortTree: undefined,
				unexpectedErrors: [],
			});
		} finally {
			setUnexpectedErrorHandler(previousHandler);
		}
	});

	test('compressed', () => {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '200px';

		const tree = ds.add(new CompressibleObjectTree<number>('test', container, new Delegate(), [new Renderer()]));
		tree.layout(200);

		tree.setChildren(null, [
			{
				element: 1, children: [{
					element: 11, children: [{
						element: 111, children: [
							{ element: 1111 },
							{ element: 1112 },
							{ element: 1113 },
						]
					}]
				}]
			}
		]);

		assert.deepStrictEqual(getRowsTextContent(container), ['1/11/111', '1111', '1112', '1113']);

		tree.setChildren(11, [
			{ element: 111 },
			{ element: 112 },
			{ element: 113 },
		]);

		assert.deepStrictEqual(getRowsTextContent(container), ['1/11', '111', '112', '113']);

		tree.setChildren(113, [
			{ element: 1131 }
		]);

		assert.deepStrictEqual(getRowsTextContent(container), ['1/11', '111', '112', '113/1131']);

		tree.setChildren(1131, [
			{ element: 1132 }
		]);

		assert.deepStrictEqual(getRowsTextContent(container), ['1/11', '111', '112', '113/1131/1132']);

		tree.setChildren(1131, [
			{ element: 1132 },
			{ element: 1133 },
		]);

		assert.deepStrictEqual(getRowsTextContent(container), ['1/11', '111', '112', '113/1131', '1132', '1133']);
	});

	test('enableCompression', () => {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '200px';

		const tree = ds.add(new CompressibleObjectTree<number>('test', container, new Delegate(), [new Renderer()]));
		tree.layout(200);

		tree.setChildren(null, [
			{
				element: 1, children: [{
					element: 11, children: [{
						element: 111, children: [
							{ element: 1111 },
							{ element: 1112 },
							{ element: 1113 },
						]
					}]
				}]
			}
		]);

		assert.deepStrictEqual(getRowsTextContent(container), ['1/11/111', '1111', '1112', '1113']);

		tree.updateOptions({ compressionEnabled: false });
		assert.deepStrictEqual(getRowsTextContent(container), ['1', '11', '111', '1111', '1112', '1113']);

		tree.updateOptions({ compressionEnabled: true });
		assert.deepStrictEqual(getRowsTextContent(container), ['1/11/111', '1111', '1112', '1113']);
	});

	test('renders compressed folders, with their levels and positions, as they are collapsed, expanded and decompressed', function () {
		const container = document.createElement('div');
		container.style.width = '200px';
		container.style.height = '400px';

		const renderer: ICompressibleTreeRenderer<string, void, HTMLElement> = {
			templateId: 'default',
			renderTemplate: container => container,
			renderElement: (node, _index, templateData) => { templateData.textContent = node.element; },
			renderCompressedElements: (node, _index, templateData) => { templateData.textContent = node.element.elements.join('/'); },
			disposeTemplate: () => { },
		};
		// Without an identity provider, as identity based diffing gets the positions of later siblings wrong
		const tree = ds.add(new CompressibleObjectTree<string>('test', container, new Delegate(), [renderer], {
			accessibilityProvider: { getAriaLabel: element => element, getWidgetAriaLabel: () => 'test' },
		}));
		const row = (label: string) => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].find(row => row.querySelector('.monaco-tl-contents')!.textContent === label)!;
		const press = (key: string, keyCode: number) => dispatchKeydown(tree.getHTMLElement(), key, key, keyCode);

		tree.layout(400);
		// Like the explorer, which compresses folders, but not files
		tree.setChildren(null, [
			{
				element: 'src', children: [{
					element: 'vs', children: [
						{ element: 'base', children: [{ element: 'a.ts', incompressible: true }, { element: 'b.ts', incompressible: true }] },
						{ element: 'editor', children: [{ element: 'c.ts', incompressible: true }] },
					]
				}]
			},
			{ element: 'README.md', incompressible: true },
		]);
		const initial = describeRenderedRows(container);

		tree.setFocus(['vs']);
		press('ArrowLeft', 37);
		const leftArrowCollapsed = describeRenderedRows(container);

		press('ArrowRight', 39);
		tree.updateOptions({ compressionEnabled: false });
		const rightArrowExpandedAndDecompressed = describeRenderedRows(container);

		clickElement(row('base').querySelector<HTMLElement>('.monaco-tl-twistie')!);
		tree.updateOptions({ compressionEnabled: true });
		const twistieCollapsedAndRecompressed = describeRenderedRows(container);

		tree.setChildren('vs', [{ element: 'base', children: [{ element: 'a.ts', incompressible: true }, { element: 'b.ts', incompressible: true }] }]);
		const onlyChildCompressed = describeRenderedRows(container);

		assert.deepStrictEqual({ initial, leftArrowCollapsed, rightArrowExpandedAndDecompressed, twistieCollapsedAndRecompressed, onlyChildCompressed }, {
			initial: [
				'src/vs 1/2 expanded',
				'  base 1/2 expanded',
				'    a.ts 1/2',
				'    b.ts 2/2',
				'  editor 2/2 expanded',
				'    c.ts 1/1',
				'README.md 2/2',
			],
			leftArrowCollapsed: [
				'src/vs 1/2 collapsed focused',
				'README.md 2/2',
			],
			rightArrowExpandedAndDecompressed: [
				'src 1/2 expanded',
				'  vs 1/1 expanded',
				'    base 1/2 expanded',
				'      a.ts 1/2',
				'      b.ts 2/2',
				'    editor 2/2 expanded',
				'      c.ts 1/1',
				'README.md 2/2',
			],
			twistieCollapsedAndRecompressed: [
				'src/vs 1/2 expanded',
				'  base 1/2 collapsed',
				'  editor 2/2 expanded',
				'    c.ts 1/1',
				'README.md 2/2',
			],
			onlyChildCompressed: [
				'src/vs/base 1/2 expanded',
				'  a.ts 1/2',
				'  b.ts 2/2',
				'README.md 2/2',
			],
		});
	});
});
