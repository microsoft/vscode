/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IIdentityProvider, IListVirtualDelegate } from '../../../../browser/ui/list/list.js';
import { TreeFindMatchType, TreeFindMode } from '../../../../browser/ui/tree/abstractTree.js';
import { AsyncDataTree, CompressibleAsyncDataTree, IAsyncFindProvider, IAsyncFindResult, ITreeCompressionDelegate } from '../../../../browser/ui/tree/asyncDataTree.js';
import { ICompressedTreeNode } from '../../../../browser/ui/tree/compressedObjectTreeModel.js';
import { ICompressibleTreeRenderer } from '../../../../browser/ui/tree/objectTree.js';
import { IAsyncDataSource, ITreeNode } from '../../../../browser/ui/tree/tree.js';
import { DeferredPromise, timeout } from '../../../../common/async.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../common/errors.js';
import { Iterable } from '../../../../common/iterator.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';
import { runWithFakedTimers } from '../../../common/timeTravelScheduler.js';
import { describeRenderedRows, clickElement, dispatchKeydown } from './treeTestUtils.js';

interface Element {
	id: string;
	suffix?: string;
	children?: Element[];
}

function find(element: Element, id: string): Element | undefined {
	if (element.id === id) {
		return element;
	}

	if (!element.children) {
		return undefined;
	}

	for (const child of element.children) {
		const result = find(child, id);

		if (result) {
			return result;
		}
	}

	return undefined;
}

class Renderer implements ICompressibleTreeRenderer<Element, void, HTMLElement> {
	readonly templateId = 'default';
	renderTemplate(container: HTMLElement): HTMLElement {
		return container;
	}
	renderElement(element: ITreeNode<Element, void>, index: number, templateData: HTMLElement): void {
		templateData.textContent = element.element.id + (element.element.suffix || '');
	}
	disposeTemplate(templateData: HTMLElement): void {
		// noop
	}
	renderCompressedElements(node: ITreeNode<ICompressedTreeNode<Element>, void>, index: number, templateData: HTMLElement): void {
		const result: string[] = [];

		for (const element of node.element.elements) {
			result.push(element.id + (element.suffix || ''));
		}

		templateData.textContent = result.join('/');
	}
}

class IdentityProvider implements IIdentityProvider<Element> {
	getId(element: Element) {
		return element.id;
	}
}

class VirtualDelegate implements IListVirtualDelegate<Element> {
	getHeight() { return 20; }
	getTemplateId(element: Element): string { return 'default'; }
}

class DataSource implements IAsyncDataSource<Element, Element> {
	hasChildren(element: Element): boolean {
		return !!element.children && element.children.length > 0;
	}
	getChildren(element: Element): Promise<Element[]> {
		return Promise.resolve(element.children || []);
	}
}

class Model {

	constructor(readonly root: Element) { }

	get(id: string): Element {
		const result = find(this.root, id);

		if (!result) {
			throw new Error('element not found');
		}

		return result;
	}
}

suite('AsyncDataTree', function () {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function openFind(findProvider: IAsyncFindProvider<Element>) {
		const container = document.createElement('div');
		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], new DataSource(), {
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: element => element.id },
			contextViewProvider: { showContextView() { }, hideContextView() { }, layout() { } },
			findProvider
		}));
		tree.layout(200);
		await tree.setInput({ id: 'root', children: [{ id: 'folder' }] });
		tree.openFind();

		const input = container.querySelector<HTMLInputElement>('.monaco-tree-type-filter input')!;
		const setQuery = (value: string) => {
			input.value = value;
			input.dispatchEvent(new Event('input'));
		};
		const status = () => {
			const element = container.querySelector('.monaco-tree-type-filter-status')!;
			return element.querySelector('[role="status"]') ? 'searching' : element.textContent;
		};
		const hasWarning = () => !!container.querySelector('.monaco-inputbox.warning');
		return { tree, container, setQuery, status, hasWarning };
	}

	test('Find keeps progress for a replacement query and shows its count including unloaded matches', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			const first = new DeferredPromise<IAsyncFindResult<Element>>();
			const second = new DeferredPromise<IAsyncFindResult<Element>>();
			const { tree, setQuery, status } = await openFind({ find: pattern => pattern === 'a' ? first.p : second.p });

			const states = [status()];
			setQuery('a');
			await timeout(300);
			states.push(status());
			setQuery('ab');
			await first.complete({ matchCount: 10, isMatch: () => false });
			states.push(status());
			await timeout(300);
			states.push(status());
			await second.complete({ matchCount: 3, isMatch: () => false });
			states.push(status());
			tree.closeFind();
			await timeout(300);

			assert.deepStrictEqual(states, ['', 'searching', 'searching', 'searching', '3']);
		});
	});

	test('Find replaces the count when toggling fuzzy match and clears progress on empty input or no response', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			const late = new DeferredPromise<IAsyncFindResult<Element>>();
			const { tree, setQuery, status } = await openFind({
				async find(pattern, { matchType }) {
					if (pattern === 'late') {
						return late.p;
					}
					return pattern === 'fc' ? { matchCount: matchType === TreeFindMatchType.Fuzzy ? 2 : 0, isMatch: () => false } : undefined;
				}
			});

			setQuery('fc');
			await timeout(300);
			const states = [status()];
			tree.findMatchType = TreeFindMatchType.Contiguous;
			states.push(status());
			await timeout(300);
			states.push(status());
			setQuery('unavailable');
			await timeout(300);
			states.push(status());
			setQuery('late');
			await timeout(300);
			setQuery('');
			states.push(status());
			await late.complete({ matchCount: 1, isMatch: () => false });
			await timeout(300);
			states.push(status());
			tree.closeFind();
			await timeout(300);

			assert.deepStrictEqual(states, ['2', 'searching', '0', '', '', '']);
		});
	});

	test('Find reruns on a filter click and keeps limited results and their warning across model changes', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { tree, container, setQuery, status, hasWarning } = await openFind({
				async find(pattern, { findMode }) {
					const limitHit = findMode === TreeFindMode.Filter;
					return { matchCount: 3, limitHit, warningMessage: limitHit ? 'Partial results' : undefined, isMatch: () => false };
				}
			});
			const modes: TreeFindMode[] = [];
			store.add(tree.onDidChangeFindMode(mode => modes.push(mode)));
			setQuery('f');
			await timeout(300);
			const states = [status()];
			container.querySelector<HTMLElement>('.codicon-list-filter')!.click();
			states.push(status());
			await timeout(300);
			states.push(status());
			await tree.updateChildren();
			const warning = hasWarning();
			tree.closeFind();
			await timeout(300);

			assert.deepStrictEqual({ modes, states, warning }, { modes: [TreeFindMode.Filter], states: ['3', 'searching', '3+'], warning: true });
		});
	});

	test('Find reports only the current failure once and recovers on the next query', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			const first = new DeferredPromise<IAsyncFindResult<Element>>();
			const failure = new Error('Search failed');
			const { tree, setQuery, status, hasWarning } = await openFind({
				async find(pattern) {
					if (pattern === 'a') {
						return first.p;
					}
					if (pattern === 'abc') {
						throw failure;
					}
					return { matchCount: 1, isMatch: () => false };
				}
			});
			const errors: Error[] = [];
			const previousHandler = errorHandler.getUnexpectedErrorHandler();
			setUnexpectedErrorHandler(error => errors.push(error));
			try {
				setQuery('a');
				await timeout(300);
				setQuery('ab');
				setQuery('abc');
				await first.error(new Error('Superseded search'));
				await timeout(300);
				const failed = { status: status(), warning: hasWarning() };
				setQuery('abcd');
				await timeout(300);
				const recovered = { status: status(), warning: hasWarning() };
				tree.closeFind();
				await timeout(300);

				assert.deepStrictEqual({ errors, failed, recovered }, {
					errors: [failure],
					failed: { status: '', warning: true },
					recovered: { status: '1', warning: false }
				});
			} finally {
				setUnexpectedErrorHandler(previousHandler);
			}
		});
	});

	test('Collapse state should be preserved across refresh calls', async () => {
		const container = document.createElement('div');

		const model = new Model({
			id: 'root',
			children: [{
				id: 'a'
			}]
		});

		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], new DataSource(), { identityProvider: new IdentityProvider() }));
		tree.layout(200);
		assert.strictEqual(container.querySelectorAll('.monaco-list-row').length, 0);

		await tree.setInput(model.root);
		assert.strictEqual(container.querySelectorAll('.monaco-list-row').length, 1);
		const twistie = container.querySelector('.monaco-list-row:first-child .monaco-tl-twistie') as HTMLElement;
		assert(!twistie.classList.contains('collapsible'));
		assert(!twistie.classList.contains('collapsed'));

		model.get('a').children = [
			{ id: 'aa' },
			{ id: 'ab' },
			{ id: 'ac' }
		];

		await tree.updateChildren(model.root);
		assert.strictEqual(container.querySelectorAll('.monaco-list-row').length, 1);

		await tree.expand(model.get('a'));
		assert.strictEqual(container.querySelectorAll('.monaco-list-row').length, 4);

		model.get('a').children = [];
		await tree.updateChildren(model.root);
		assert.strictEqual(container.querySelectorAll('.monaco-list-row').length, 1);
	});

	test('copies a virtualized user selection through the tree API', async () => {
		const container = document.body.appendChild(document.createElement('div'));
		const root: Element = { id: 'root', children: Array.from({ length: 1000 }, (_, index) => ({ id: String(index) })) };
		const renderer = new class extends Renderer {
			override renderTemplate(container: HTMLElement): HTMLElement {
				container.style.userSelect = 'text';
				container.style.setProperty('-webkit-user-select', 'text');
				return container;
			}
		};
		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [renderer], new DataSource(), { identityProvider: new IdentityProvider(), userSelection: true }));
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
			await tree.setInput(root);
			row(0).dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
			selection.setBaseAndExtent(text(0), 0, text(0), text(0).textContent!.length);
			document.dispatchEvent(new Event('selectionchange'));

			tree.scrollTop = 900 * 20;
			selection.extend(text(900), text(900).textContent!.length);
			document.dispatchEvent(new Event('selectionchange'));
			document.dispatchEvent(new MouseEvent('mouseup'));
			tree.scrollTop = 500 * 20;

			const selectedText = tree.getUserSelectionText().replace(/\s/g, '');
			const renderedIndexes = () => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].map(element => Number(element.dataset.index));
			let renderedDuringCopy: number[] = [];
			container.addEventListener('copy', () => renderedDuringCopy = renderedIndexes(), { once: true });
			row(500).dispatchEvent(new ClipboardEvent('copy', { bubbles: true }));
			await timeout(0);

			assert.deepStrictEqual({ selectedText, renderedDuringCopy, renderedAfterCopy: renderedIndexes() }, {
				selectedText: Array.from({ length: 901 }, (_, index) => String(index)).join(''),
				renderedDuringCopy: Array.from({ length: 901 }, (_, index) => index),
				renderedAfterCopy: [0, 500, 501, 502, 900]
			});
		} finally {
			selection.removeAllRanges();
			document.dispatchEvent(new Event('selectionchange'));
			container.remove();
		}
	});

	test('issue #68648', async () => {
		const container = document.createElement('div');

		const getChildrenCalls: string[] = [];
		const dataSource = new class implements IAsyncDataSource<Element, Element> {
			hasChildren(element: Element): boolean {
				return !!element.children && element.children.length > 0;
			}
			getChildren(element: Element): Promise<Element[]> {
				getChildrenCalls.push(element.id);
				return Promise.resolve(element.children || []);
			}
		};

		const model = new Model({
			id: 'root',
			children: [{
				id: 'a'
			}]
		});

		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], dataSource, { identityProvider: new IdentityProvider() }));
		tree.layout(200);

		await tree.setInput(model.root);
		assert.deepStrictEqual(getChildrenCalls, ['root']);

		let twistie = container.querySelector('.monaco-list-row:first-child .monaco-tl-twistie') as HTMLElement;
		assert(!twistie.classList.contains('collapsible'));
		assert(!twistie.classList.contains('collapsed'));
		assert(tree.getNode().children[0].collapsed);

		model.get('a').children = [{ id: 'aa' }, { id: 'ab' }, { id: 'ac' }];
		await tree.updateChildren(model.root);

		assert.deepStrictEqual(getChildrenCalls, ['root', 'root']);
		twistie = container.querySelector('.monaco-list-row:first-child .monaco-tl-twistie') as HTMLElement;
		assert(twistie.classList.contains('collapsible'));
		assert(twistie.classList.contains('collapsed'));
		assert(tree.getNode().children[0].collapsed);

		model.get('a').children = [];
		await tree.updateChildren(model.root);

		assert.deepStrictEqual(getChildrenCalls, ['root', 'root', 'root']);
		twistie = container.querySelector('.monaco-list-row:first-child .monaco-tl-twistie') as HTMLElement;
		assert(!twistie.classList.contains('collapsible'));
		assert(!twistie.classList.contains('collapsed'));
		assert(tree.getNode().children[0].collapsed);

		model.get('a').children = [{ id: 'aa' }, { id: 'ab' }, { id: 'ac' }];
		await tree.updateChildren(model.root);

		assert.deepStrictEqual(getChildrenCalls, ['root', 'root', 'root', 'root']);
		twistie = container.querySelector('.monaco-list-row:first-child .monaco-tl-twistie') as HTMLElement;
		assert(twistie.classList.contains('collapsible'));
		assert(twistie.classList.contains('collapsed'));
		assert(tree.getNode().children[0].collapsed);
	});

	test('issue #67722 - once resolved, refreshed collapsed nodes should only get children when expanded', async () => {
		const container = document.createElement('div');

		const getChildrenCalls: string[] = [];
		const dataSource = new class implements IAsyncDataSource<Element, Element> {
			hasChildren(element: Element): boolean {
				return !!element.children && element.children.length > 0;
			}
			getChildren(element: Element): Promise<Element[]> {
				getChildrenCalls.push(element.id);
				return Promise.resolve(element.children || []);
			}
		};

		const model = new Model({
			id: 'root',
			children: [{
				id: 'a', children: [{ id: 'aa' }, { id: 'ab' }, { id: 'ac' }]
			}]
		});

		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], dataSource, { identityProvider: new IdentityProvider() }));
		tree.layout(200);

		await tree.setInput(model.root);
		assert(tree.getNode(model.get('a')).collapsed);
		assert.deepStrictEqual(getChildrenCalls, ['root']);

		await tree.expand(model.get('a'));
		assert(!tree.getNode(model.get('a')).collapsed);
		assert.deepStrictEqual(getChildrenCalls, ['root', 'a']);

		tree.collapse(model.get('a'));
		assert(tree.getNode(model.get('a')).collapsed);
		assert.deepStrictEqual(getChildrenCalls, ['root', 'a']);

		await tree.updateChildren();
		assert(tree.getNode(model.get('a')).collapsed);
		assert.deepStrictEqual(getChildrenCalls, ['root', 'a', 'root'], 'a should not be refreshed, since it\' collapsed');
	});

	test('resolved collapsed nodes which lose children should lose twistie as well', async () => {
		const container = document.createElement('div');

		const model = new Model({
			id: 'root',
			children: [{
				id: 'a', children: [{ id: 'aa' }, { id: 'ab' }, { id: 'ac' }]
			}]
		});

		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], new DataSource(), { identityProvider: new IdentityProvider() }));
		tree.layout(200);

		await tree.setInput(model.root);
		await tree.expand(model.get('a'));

		let twistie = container.querySelector('.monaco-list-row:first-child .monaco-tl-twistie') as HTMLElement;
		assert(twistie.classList.contains('collapsible'));
		assert(!twistie.classList.contains('collapsed'));
		assert(!tree.getNode(model.get('a')).collapsed);

		tree.collapse(model.get('a'));
		model.get('a').children = [];
		await tree.updateChildren(model.root);

		twistie = container.querySelector('.monaco-list-row:first-child .monaco-tl-twistie') as HTMLElement;
		assert(!twistie.classList.contains('collapsible'));
		assert(!twistie.classList.contains('collapsed'));
		assert(tree.getNode(model.get('a')).collapsed);
	});

	test('issue #192422 - resolved collapsed nodes with changed children don\'t show old children', async () => {
		const container = document.createElement('div');
		let hasGottenAChildren = false;
		const dataSource = new class implements IAsyncDataSource<Element, Element> {
			hasChildren(element: Element): boolean {
				return !!element.children && element.children.length > 0;
			}
			async getChildren(element: Element): Promise<Element[]> {
				if (element.id === 'a') {
					if (!hasGottenAChildren) {
						hasGottenAChildren = true;
					} else {
						return [{ id: 'c' }];
					}
				}
				return element.children || [];
			}
		};

		const model = new Model({
			id: 'root',
			children: [{
				id: 'a', children: [{ id: 'b' }]
			}]
		});

		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], dataSource, { identityProvider: new IdentityProvider() }));
		tree.layout(200);

		await tree.setInput(model.root);
		const a = model.get('a');
		const aNode = tree.getNode(a);
		assert(aNode.collapsed);
		await tree.expand(a);
		assert(!aNode.collapsed);
		assert.equal(aNode.children.length, 1);
		assert.equal(aNode.children[0].element.id, 'b');
		const bChild = container.querySelector('.monaco-list-row:nth-child(2)');
		assert.equal(bChild?.textContent, 'b');
		tree.collapse(a);
		assert(aNode.collapsed);

		await tree.updateChildren(a);
		const aUpdated1 = model.get('a');
		const aNodeUpdated1 = tree.getNode(a);
		assert(aNodeUpdated1.collapsed);
		assert.equal(aNodeUpdated1.children.length, 0);
		let didCheckNoChildren = false;
		const event = tree.onDidChangeCollapseState(e => {
			const child = container.querySelector('.monaco-list-row:nth-child(2)');
			assert.equal(child, null);
			didCheckNoChildren = true;
		});
		await tree.expand(aUpdated1);
		event.dispose();
		assert(didCheckNoChildren);

		const aNodeUpdated2 = tree.getNode(a);
		assert(!aNodeUpdated2.collapsed);
		assert.equal(aNodeUpdated2.children.length, 1);
		assert.equal(aNodeUpdated2.children[0].element.id, 'c');
		const child = container.querySelector('.monaco-list-row:nth-child(2)');
		assert.equal(child?.textContent, 'c');
	});

	test('issue #192422 - resolved collapsed nodes with unchanged children immediately show children', async () => {
		const container = document.createElement('div');
		const dataSource = new class implements IAsyncDataSource<Element, Element> {
			hasChildren(element: Element): boolean {
				return !!element.children && element.children.length > 0;
			}
			async getChildren(element: Element): Promise<Element[]> {
				return element.children || [];
			}
		};

		const model = new Model({
			id: 'root',
			children: [{
				id: 'a', children: [{ id: 'b' }]
			}]
		});

		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], dataSource, { identityProvider: new IdentityProvider() }));
		tree.layout(200);

		await tree.setInput(model.root);
		const a = model.get('a');
		const aNode = tree.getNode(a);
		assert(aNode.collapsed);
		await tree.expand(a);
		assert(!aNode.collapsed);
		assert.equal(aNode.children.length, 1);
		assert.equal(aNode.children[0].element.id, 'b');
		const bChild = container.querySelector('.monaco-list-row:nth-child(2)');
		assert.equal(bChild?.textContent, 'b');
		tree.collapse(a);
		assert(aNode.collapsed);

		const aUpdated1 = model.get('a');
		const aNodeUpdated1 = tree.getNode(a);
		assert(aNodeUpdated1.collapsed);
		assert.equal(aNodeUpdated1.children.length, 1);
		let didCheckSameChildren = false;
		const event = tree.onDidChangeCollapseState(e => {
			const child = container.querySelector('.monaco-list-row:nth-child(2)');
			assert.equal(child?.textContent, 'b');
			didCheckSameChildren = true;
		});
		await tree.expand(aUpdated1);
		event.dispose();
		assert(didCheckSameChildren);

		const aNodeUpdated2 = tree.getNode(a);
		assert(!aNodeUpdated2.collapsed);
		assert.equal(aNodeUpdated2.children.length, 1);
		assert.equal(aNodeUpdated2.children[0].element.id, 'b');
		const child = container.querySelector('.monaco-list-row:nth-child(2)');
		assert.equal(child?.textContent, 'b');
	});

	test('support default collapse state per element', async () => {
		const container = document.createElement('div');

		const getChildrenCalls: string[] = [];
		const dataSource = new class implements IAsyncDataSource<Element, Element> {
			hasChildren(element: Element): boolean {
				return !!element.children && element.children.length > 0;
			}
			getChildren(element: Element): Promise<Element[]> {
				getChildrenCalls.push(element.id);
				return Promise.resolve(element.children || []);
			}
		};

		const model = new Model({
			id: 'root',
			children: [{
				id: 'a', children: [{ id: 'aa' }, { id: 'ab' }, { id: 'ac' }]
			}]
		});

		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], dataSource, {
			collapseByDefault: el => el.id !== 'a'
		}));
		tree.layout(200);

		await tree.setInput(model.root);
		assert(!tree.getNode(model.get('a')).collapsed);
		assert.deepStrictEqual(getChildrenCalls, ['root', 'a']);
	});

	test('issue #80098 - concurrent refresh and expand', async () => {
		const container = document.createElement('div');

		const calls: Function[] = [];
		const dataSource = new class implements IAsyncDataSource<Element, Element> {
			hasChildren(element: Element): boolean {
				return !!element.children && element.children.length > 0;
			}
			getChildren(element: Element): Promise<Element[]> {
				return new Promise(c => calls.push(() => c(element.children || [])));
			}
		};

		const model = new Model({
			id: 'root',
			children: [{
				id: 'a', children: [{
					id: 'aa'
				}]
			}]
		});

		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], dataSource, { identityProvider: new IdentityProvider() }));
		tree.layout(200);

		const pSetInput = tree.setInput(model.root);
		calls.pop()!(); // resolve getChildren(root)
		await pSetInput;

		const pUpdateChildrenA = tree.updateChildren(model.get('a'));
		const pExpandA = tree.expand(model.get('a'));
		assert.strictEqual(calls.length, 1, 'expand(a) still hasn\'t called getChildren(a)');

		calls.pop()!();
		assert.strictEqual(calls.length, 0, 'no pending getChildren calls');

		await pUpdateChildrenA;
		assert.strictEqual(calls.length, 0, 'expand(a) should not have forced a second refresh');

		const result = await pExpandA;
		assert.strictEqual(result, true, 'expand(a) should be done');
	});

	test('issue #80098 - first expand should call getChildren', async () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			const container = document.createElement('div');

			const calls: Function[] = [];
			const dataSource = new class implements IAsyncDataSource<Element, Element> {
				hasChildren(element: Element): boolean {
					return !!element.children && element.children.length > 0;
				}
				getChildren(element: Element): Promise<Element[]> {
					return new Promise(c => calls.push(() => c(element.children || [])));
				}
			};

			const model = new Model({
				id: 'root',
				children: [{
					id: 'a', children: [{
						id: 'aa'
					}]
				}]
			});

			const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], dataSource, { identityProvider: new IdentityProvider() }));
			tree.layout(200);

			const pSetInput = tree.setInput(model.root);
			calls.pop()!(); // resolve getChildren(root)
			await pSetInput;

			const pExpandA = tree.expand(model.get('a'));
			assert.strictEqual(calls.length, 1, 'expand(a) should\'ve called getChildren(a)');

			let race = await Promise.race([pExpandA.then(() => 'expand'), timeout(1).then(() => 'timeout')]);
			assert.strictEqual(race, 'timeout', 'expand(a) should not be yet done');

			calls.pop()!();
			assert.strictEqual(calls.length, 0, 'no pending getChildren calls');

			race = await Promise.race([pExpandA.then(() => 'expand'), timeout(1).then(() => 'timeout')]);
			assert.strictEqual(race, 'expand', 'expand(a) should now be done');
		});
	});

	suite('issue #347997 - expanding a stale node while an ancestor refresh is in flight', () => {

		function createTree() {
			const container = document.createElement('div');
			const pending = new Map<string, () => void>();
			const requests: string[] = [];
			const dataSource = new class implements IAsyncDataSource<Element, Element> {
				hasChildren(element: Element): boolean {
					return !!element.children && element.children.length > 0;
				}
				getChildren(element: Element): Promise<Element[]> {
					requests.push(element.id);
					return new Promise(c => pending.set(element.id, () => c(element.children || [])));
				}
			};
			const model = new Model({
				id: 'root',
				children: [
					{ id: 'a', children: [{ id: 'aa' }] },
					{ id: 'b', children: [{ id: 'ba' }] }
				]
			});
			const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], dataSource, { identityProvider: new IdentityProvider() }));
			tree.layout(200);
			const resolve = async (id: string) => {
				const complete = pending.get(id);
				assert.ok(complete, `getChildren(${id}) should be pending`);
				pending.delete(id);
				complete();
				await timeout(0);
			};
			const state = () => ({
				rows: [...container.querySelectorAll('.monaco-list-row')].map(row => row.textContent),
				requests: requests.splice(0),
				pending: [...pending.keys()]
			});
			return { tree, model, resolve, state };
		}

		test('expanding it before the refresh reaches it fetches its children once', async () => {
			const { tree, model, resolve, state } = createTree();
			const pSetInput = tree.setInput(model.root);
			await resolve('root');
			await pSetInput;
			state();

			const pRefresh = tree.updateChildren(model.root);
			tree.toggleCollapsed(model.get('a')); // the user expands `a` before the refresh fetched the children of the root
			await resolve('root');
			await resolve('a');
			await pRefresh;

			assert.deepStrictEqual(state(), { rows: ['a', 'aa', 'b'], requests: ['root', 'a'], pending: [] });
		});

		test('expanding it after the refresh sampled it as collapsed keeps it expanded', async () => {
			const { tree, model, resolve, state } = createTree();
			const pSetInput = tree.setInput(model.root);
			await resolve('root');
			await pSetInput;
			const pExpandB = tree.expand(model.get('b'));
			await resolve('b');
			await pExpandB;
			state();

			const pRefresh = tree.updateChildren(model.root);
			await resolve('root'); // the refresh samples `a` as collapsed and waits for the children of `b`
			tree.toggleCollapsed(model.get('a'));
			await resolve('b');
			await pRefresh;
			await resolve('a');

			assert.deepStrictEqual(state(), { rows: ['a', 'aa', 'b', 'ba'], requests: ['root', 'b', 'a'], pending: [] });
		});
	});

	suite('issue #349459 - siblings with the same id', () => {

		const rows = (container: HTMLElement) => [...container.querySelectorAll('.monaco-list-row')].map(row => row.textContent);
		const duplicateB = (): Element[] => [{ id: 'a' }, { id: 'b', suffix: '1', children: [{ id: 'b1' }] }, { id: 'b', suffix: '2', children: [{ id: 'b1' }] }];
		const singleB = (): Element[] => [{ id: 'a' }, { id: 'b', children: [{ id: 'b1' }] }];

		test('a refresh with them doesn\'t break later refreshes', async () => {
			const container = document.createElement('div');
			const model = new Model({ id: 'root', children: [{ id: 'group', children: singleB() }] });

			const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], new DataSource(), { identityProvider: new IdentityProvider() }));
			tree.layout(200);

			await tree.setInput(model.root);
			await tree.expand(model.get('group'));

			model.get('group').children = duplicateB();
			await tree.updateChildren(model.root);
			const withDuplicate = rows(container);

			model.get('group').children = singleB();
			await tree.updateChildren(model.root);
			const withoutDuplicate = rows(container);

			await tree.expand(model.get('b'));

			assert.deepStrictEqual({ withDuplicate, withoutDuplicate, expanded: rows(container) }, {
				withDuplicate: ['group', 'a', 'b2'],
				withoutDuplicate: ['group', 'a', 'b'],
				expanded: ['group', 'a', 'b', 'b1']
			});
		});

		test('they can be in the initial children', async () => {
			const container = document.createElement('div');
			const model = new Model({ id: 'root', children: duplicateB() });

			const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], new DataSource(), { identityProvider: new IdentityProvider() }));
			tree.layout(200);

			await tree.setInput(model.root);
			const initial = rows(container);

			model.root.children = singleB();
			await tree.updateChildren(model.root);
			const refreshed = rows(container);

			await tree.expand(model.get('b'));

			assert.deepStrictEqual({ initial, refreshed, expanded: rows(container) }, {
				initial: ['a', 'b2'],
				refreshed: ['a', 'b'],
				expanded: ['a', 'b', 'b1']
			});
		});

		test('an expanded one keeps its children and loads them once', async () => {
			const container = document.createElement('div');
			const requests: string[] = [];
			const dataSource = new class extends DataSource {
				override getChildren(element: Element): Promise<Element[]> {
					requests.push(element.id + (element.suffix || ''));
					return super.getChildren(element);
				}
			};
			const model = new Model({ id: 'root', children: [{ id: 'group', children: singleB() }] });

			const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], dataSource, { identityProvider: new IdentityProvider() }));
			tree.layout(200);

			await tree.setInput(model.root);
			await tree.expand(model.get('group'));
			await tree.expand(model.get('b'));
			requests.splice(0);

			model.get('group').children = duplicateB();
			await tree.updateChildren(model.root);

			assert.deepStrictEqual({ rows: rows(container), requests }, {
				rows: ['group', 'a', 'b2', 'b1'],
				requests: ['root', 'group', 'b2']
			});
		});

		test('CompressibleAsyncDataTree', async () => {
			const container = document.createElement('div');
			const dataSource = new DataSource();
			const compressionDelegate = new class implements ITreeCompressionDelegate<Element> {
				isIncompressible(element: Element): boolean {
					return !dataSource.hasChildren(element);
				}
			};
			const model = new Model({ id: 'root', children: [{ id: 'group', children: singleB() }] });

			const tree = store.add(new CompressibleAsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), compressionDelegate, [new Renderer()], dataSource, { identityProvider: new IdentityProvider() }));
			tree.layout(200);

			await tree.setInput(model.root);
			await tree.expand(model.get('group'));

			model.get('group').children = duplicateB();
			await tree.updateChildren(model.root);
			const withDuplicate = rows(container);

			model.get('group').children = singleB();
			await tree.updateChildren(model.root);
			const withoutDuplicate = rows(container);

			await tree.expand(model.get('b'));

			assert.deepStrictEqual({ withDuplicate, withoutDuplicate, expanded: rows(container) }, {
				withDuplicate: ['group', 'a', 'b2'],
				withoutDuplicate: ['group', 'a', 'b'],
				expanded: ['group', 'a', 'b', 'b1']
			});
		});
	});

	test('issue #78388 - tree should react to hasChildren toggles', async () => {
		const container = document.createElement('div');
		const model = new Model({
			id: 'root',
			children: [{
				id: 'a'
			}]
		});

		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], new DataSource(), { identityProvider: new IdentityProvider() }));
		tree.layout(200);

		await tree.setInput(model.root);
		assert.strictEqual(container.querySelectorAll('.monaco-list-row').length, 1);

		let twistie = container.querySelector('.monaco-list-row:first-child .monaco-tl-twistie') as HTMLElement;
		assert(!twistie.classList.contains('collapsible'));
		assert(!twistie.classList.contains('collapsed'));

		model.get('a').children = [{ id: 'aa' }];
		await tree.updateChildren(model.get('a'), false);
		assert.strictEqual(container.querySelectorAll('.monaco-list-row').length, 1);
		twistie = container.querySelector('.monaco-list-row:first-child .monaco-tl-twistie') as HTMLElement;
		assert(twistie.classList.contains('collapsible'));
		assert(twistie.classList.contains('collapsed'));

		model.get('a').children = [];
		await tree.updateChildren(model.get('a'), false);
		assert.strictEqual(container.querySelectorAll('.monaco-list-row').length, 1);
		twistie = container.querySelector('.monaco-list-row:first-child .monaco-tl-twistie') as HTMLElement;
		assert(!twistie.classList.contains('collapsible'));
		assert(!twistie.classList.contains('collapsed'));
	});

	test('issues #84569, #82629 - rerender', async () => {
		const container = document.createElement('div');
		const model = new Model({
			id: 'root',
			children: [{
				id: 'a',
				children: [{
					id: 'b',
					suffix: '1'
				}]
			}]
		});

		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], new DataSource(), { identityProvider: new IdentityProvider() }));
		tree.layout(200);

		await tree.setInput(model.root);
		await tree.expand(model.get('a'));
		assert.deepStrictEqual(Array.from(container.querySelectorAll('.monaco-list-row')).map(e => e.textContent), ['a', 'b1']);

		const a = model.get('a');
		const b = model.get('b');
		a.children?.splice(0, 1, { id: 'b', suffix: '2' });

		await Promise.all([
			tree.updateChildren(a, true, true),
			tree.updateChildren(b, true, true)
		]);

		assert.deepStrictEqual(Array.from(container.querySelectorAll('.monaco-list-row')).map(e => e.textContent), ['a', 'b2']);
	});

	test('issue #199264 - dispose during render', async () => {
		const container = document.createElement('div');
		const model1 = new Model({
			id: 'root',
			children: [{
				id: 'a', children: [{ id: 'aa' }, { id: 'ab' }, { id: 'ac' }]
			}]
		});
		const model2 = new Model({
			id: 'root',
			children: [{
				id: 'a', children: [{ id: 'aa' }, { id: 'ab' }, { id: 'ac' }]
			}]
		});

		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], new DataSource(), { identityProvider: new IdentityProvider() }));
		tree.layout(200);

		await tree.setInput(model1.root);
		const input = tree.setInput(model2.root);
		tree.dispose();
		await input;
		assert.strictEqual(container.innerHTML, '');
	});

	test('issue #121567', async () => {
		const container = document.createElement('div');

		const calls: Element[] = [];
		const dataSource = new class implements IAsyncDataSource<Element, Element> {
			hasChildren(element: Element): boolean {
				return !!element.children && element.children.length > 0;
			}
			async getChildren(element: Element) {
				calls.push(element);
				return element.children ?? Iterable.empty();
			}
		};

		const model = new Model({
			id: 'root',
			children: [{
				id: 'a', children: [{
					id: 'aa'
				}]
			}]
		});
		const a = model.get('a');

		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], dataSource, { identityProvider: new IdentityProvider() }));
		tree.layout(200);

		await tree.setInput(model.root);
		assert.strictEqual(calls.length, 1, 'There should be a single getChildren call for the root');
		assert(tree.isCollapsible(a), 'a is collapsible');
		assert(tree.isCollapsed(a), 'a is collapsed');

		await tree.updateChildren(a, false);
		assert.strictEqual(calls.length, 1, 'There should be no changes to the calls list, since a was collapsed');
		assert(tree.isCollapsible(a), 'a is collapsible');
		assert(tree.isCollapsed(a), 'a is collapsed');

		const children = a.children;
		a.children = [];
		await tree.updateChildren(a, false);
		assert.strictEqual(calls.length, 1, 'There should still be no changes to the calls list, since a was collapsed');
		assert(!tree.isCollapsible(a), 'a is no longer collapsible');
		assert(tree.isCollapsed(a), 'a is collapsed');

		a.children = children;
		await tree.updateChildren(a, false);
		assert.strictEqual(calls.length, 1, 'There should still be no changes to the calls list, since a was collapsed');
		assert(tree.isCollapsible(a), 'a is collapsible again');
		assert(tree.isCollapsed(a), 'a is collapsed');

		await tree.expand(a);
		assert.strictEqual(calls.length, 2, 'Finally, there should be a getChildren call for a');
		assert(tree.isCollapsible(a), 'a is still collapsible');
		assert(!tree.isCollapsed(a), 'a is expanded');
	});

	test('issue #199441', async () => {
		const container = document.createElement('div');

		const dataSource = new class implements IAsyncDataSource<Element, Element> {
			hasChildren(element: Element): boolean {
				return !!element.children && element.children.length > 0;
			}
			async getChildren(element: Element) {
				return element.children ?? Iterable.empty();
			}
		};

		const compressionDelegate = new class implements ITreeCompressionDelegate<Element> {
			isIncompressible(element: Element): boolean {
				return !dataSource.hasChildren(element);
			}
		};

		const model = new Model({
			id: 'root',
			children: [{
				id: 'a', children: [{
					id: 'b',
					children: [{ id: 'b.txt' }]
				}]
			}]
		});

		const collapseByDefault = (element: Element) => false;

		const tree = store.add(new CompressibleAsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), compressionDelegate, [new Renderer()], dataSource, { identityProvider: new IdentityProvider(), collapseByDefault }));
		tree.layout(200);

		await tree.setInput(model.root);
		assert.deepStrictEqual(Array.from(container.querySelectorAll('.monaco-list-row')).map(e => e.textContent), ['a/b', 'b.txt']);

		model.get('a').children!.push({
			id: 'c',
			children: [{ id: 'c.txt' }]
		});

		await tree.updateChildren(model.root, true);
		assert.deepStrictEqual(Array.from(container.querySelectorAll('.monaco-list-row')).map(e => e.textContent), ['a', 'b', 'b.txt', 'c', 'c.txt']);
	});

	test('issues #145510, #149084 - autoExpandCompressedChildren only expands single children compressed with their parent', async () => {
		const dataSource = new DataSource();
		const compressionDelegate = new class implements ITreeCompressionDelegate<Element> {
			isIncompressible(element: Element): boolean {
				return !dataSource.hasChildren(element) || element.id === 'nest';
			}
		};

		const model = new Model({
			id: 'root',
			children: [{
				id: 'a', children: [{ id: 'b', children: [{ id: 'b.txt' }] }]
			}, {
				id: 'n', children: [{ id: 'nest', children: [{ id: 'nest.txt' }] }]
			}]
		});

		const expandAndRefresh = async (compressionEnabled: boolean) => {
			const container = document.createElement('div');
			const tree = store.add(new CompressibleAsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), compressionDelegate, [new Renderer()], dataSource, { identityProvider: new IdentityProvider(), compressionEnabled, autoExpandCompressedChildren: true }));
			tree.layout(200);

			await tree.setInput(model.root);
			await tree.expand(model.get('a'));
			await tree.expand(model.get('n'));
			await tree.updateChildren(model.root);
			return Array.from(container.querySelectorAll('.monaco-list-row')).map(e => e.textContent);
		};

		assert.deepStrictEqual({
			compressed: await expandAndRefresh(true),
			uncompressed: await expandAndRefresh(false),
		}, {
			compressed: ['a/b', 'b.txt', 'n', 'nest'],
			uncompressed: ['a', 'b', 'n', 'nest'],
		});
	});

	test('autoExpandSingleChildren loads a deep chain on expansion (#233056)', async () => {
		const depth = 10000;
		const leaf: Element = { id: 'leaf' };
		let branch = leaf;
		for (let i = depth - 1; i > 0; i--) {
			branch = { id: String(i), children: [branch] };
		}

		const tree = store.add(new AsyncDataTree<Element, Element>('test', document.createElement('div'), new VirtualDelegate(), [new Renderer()], new DataSource(), {
			identityProvider: new IdentityProvider(),
			autoExpandSingleChildren: true
		}));
		tree.layout(200);
		await tree.setInput({ id: 'root', children: [branch] });
		await tree.expand(branch);
		assert.strictEqual(tree.getNode(leaf).depth, depth);
	});

	test('autoExpandSingleChildren expands single children that are not compressed', async () => {
		const container = document.createElement('div');

		const dataSource = new DataSource();
		const compressionDelegate = new class implements ITreeCompressionDelegate<Element> {
			isIncompressible(element: Element): boolean {
				return true;
			}
		};

		const model = new Model({
			id: 'root',
			children: [{
				id: 'a', children: [{ id: 'b', children: [{ id: 'b.txt' }] }]
			}]
		});

		const tree = store.add(new CompressibleAsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), compressionDelegate, [new Renderer()], dataSource, { identityProvider: new IdentityProvider(), autoExpandSingleChildren: true }));
		tree.layout(200);

		await tree.setInput(model.root);
		await tree.expand(model.get('a'));
		assert.deepStrictEqual(Array.from(container.querySelectorAll('.monaco-list-row')).map(e => e.textContent), ['a', 'b', 'b.txt']);
	});

	test('renders the rows, levels and positions of the tree as it is expanded, refreshed and collapsed', async () => {
		const container = document.createElement('div');
		const model = new Model({
			id: 'root',
			children: [
				{ id: 'a', children: [{ id: 'aa' }, { id: 'ab', children: [{ id: 'aba' }] }] },
				{ id: 'b', children: [{ id: 'ba', children: [{ id: 'baa' }] }] },
				{ id: 'c' },
			]
		});
		const [a, ab, b] = [model.get('a'), model.get('ab'), model.get('b')];

		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], new DataSource(), {
			identityProvider: new IdentityProvider(),
			accessibilityProvider: { getAriaLabel: element => element.id, getWidgetAriaLabel: () => 'test' },
		}));
		const press = (key: string, keyCode: number) => dispatchKeydown(tree.getHTMLElement(), key, key, keyCode);
		tree.layout(400);

		await tree.setInput(model.root);
		const initial = describeRenderedRows(container);

		await tree.expand(a);
		await tree.expand(ab);
		tree.setFocus([ab]);
		tree.setSelection([model.get('aba')]);
		const expanded = describeRenderedRows(container);

		// The data changes under the tree: `aa` goes, `ac` comes, and `ab` gets another child
		a.children = [ab, { id: 'ac' }];
		ab.children!.push({ id: 'abb' });
		await tree.updateChildren(a);
		const refreshed = describeRenderedRows(container);

		press('ArrowLeft', 37);
		press('ArrowLeft', 37);
		press('ArrowLeft', 37);
		const leftArrowCollapsedFocusedAndItsParent = describeRenderedRows(container);

		press('ArrowRight', 39);
		await tree.expand(b);
		tree.collapseAll();
		const allCollapsed = describeRenderedRows(container);

		// Expanding recursively expands the loaded descendants, but leaves those whose children aren't loaded collapsed
		clickElement(container.querySelector<HTMLElement>('.monaco-list-row[aria-label="b"] .monaco-tl-twistie')!, false, true);
		const altClickExpandedRecursively = describeRenderedRows(container);

		await tree.expand(a);
		tree.setSelection([model.get('aba'), model.get('ac')]);
		model.root.children = [b, model.get('c')];
		await tree.updateChildren(model.root);
		const selectionRemoved = { rows: describeRenderedRows(container), selection: tree.getSelection().map(e => e.id), focus: tree.getFocus().map(e => e.id) };

		assert.deepStrictEqual({ initial, expanded, refreshed, leftArrowCollapsedFocusedAndItsParent, allCollapsed, altClickExpandedRecursively, selectionRemoved }, {
			initial: [
				'a 1/3 collapsed',
				'b 2/3 collapsed',
				'c 3/3',
			],
			expanded: [
				'a 1/3 expanded',
				'  aa 1/2',
				'  ab 2/2 expanded focused',
				'    aba 1/1 selected',
				'b 2/3 collapsed',
				'c 3/3',
			],
			refreshed: [
				'a 1/3 expanded',
				'  ab 1/2 expanded focused',
				'    aba 1/2 selected',
				'    abb 2/2',
				'  ac 2/2',
				'b 2/3 collapsed',
				'c 3/3',
			],
			leftArrowCollapsedFocusedAndItsParent: [
				'a 1/3 collapsed focused',
				'b 2/3 collapsed',
				'c 3/3',
			],
			allCollapsed: [
				'a 1/3 collapsed focused',
				'b 2/3 collapsed',
				'c 3/3',
			],
			altClickExpandedRecursively: [
				'a 1/3 collapsed',
				'b 2/3 expanded focused',
				'  ba 1/1 collapsed',
				'c 3/3',
			],
			selectionRemoved: {
				rows: [
					'b 1/2 expanded focused',
					'  ba 1/1 collapsed',
					'c 2/2',
				],
				selection: [],
				focus: ['b'],
			},
		});
	});

	test('deeply nested elements do not overflow the call stack (#233056)', async () => {
		const container = document.createElement('div');
		const depth = 20000;
		const other: Element = { id: 'other' };
		const root: Element = { id: 'root', children: [other] };
		const chain: Element[] = [];

		for (let i = 0, parent = root; i < depth; i++) {
			const child: Element = { id: `${i}`, children: [] };
			parent.children!.unshift(child);
			chain.push(child);
			parent = child;
		}

		const deepest = chain[depth - 1];
		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], new DataSource(), {
			identityProvider: new IdentityProvider(),
			accessibilityProvider: { getAriaLabel: element => element.id, getWidgetAriaLabel: () => 'test' },
			collapseByDefault: () => false,
		}));
		const describeRow = (element: Element) => {
			const row = container.querySelector<HTMLElement>(`.monaco-list-row[aria-label="${element.id}"]`);
			return row && { level: row.getAttribute('aria-level'), position: `${row.getAttribute('aria-posinset')}/${row.getAttribute('aria-setsize')}`, focused: row.classList.contains('focused') };
		};
		tree.layout(200);

		await tree.setInput(root);
		tree.setFocus([deepest]);
		tree.reveal(deepest);
		const loaded = { deepestDepth: tree.getNode(deepest).depth, focus: tree.getFocus().map(e => e.id), deepestRow: describeRow(deepest) };

		dispatchKeydown(tree.getHTMLElement(), 'ArrowLeft', 'ArrowLeft', 37);
		const leftArrowFocusedParent = { focus: tree.getFocus().map(e => e.id), parentRow: describeRow(chain[depth - 2]) };
		tree.setFocus([deepest]);

		// Refreshing `other` while the parent of `deepest` refreshes walks all the ancestors of that parent, to check whether the two refreshes overlap
		await Promise.all([tree.updateChildren(chain[depth - 2]), tree.updateChildren(other)]);
		const refreshed = { deepestDepth: tree.getNode(deepest).depth, focus: tree.getFocus().map(e => e.id) };

		root.children = [other];
		await tree.updateChildren(root);
		const removed = { hasDeepest: tree.hasNode(deepest), focus: tree.getFocus().map(e => e.id) };

		assert.deepStrictEqual({ loaded, leftArrowFocusedParent, refreshed, removed }, {
			loaded: { deepestDepth: depth, focus: [`${depth - 1}`], deepestRow: { level: `${depth}`, position: '1/1', focused: true } },
			leftArrowFocusedParent: { focus: [`${depth - 2}`], parentRow: { level: `${depth - 1}`, position: '1/1', focused: true } },
			refreshed: { deepestDepth: depth, focus: [`${depth - 1}`] },
			removed: { hasDeepest: false, focus: [] },
		});
	});

	test('Tree Navigation: AsyncDataTree', async () => {
		const container = document.createElement('div');

		const model = new Model({
			id: 'root',
			children: [{
				id: 'a', children: [{
					id: 'aa', children: [{ id: 'aa.txt' }]
				}, {
					id: 'ab', children: [{ id: 'ab.txt' }]
				}]
			}, {
				id: 'b', children: [{
					id: 'ba', children: [{ id: 'ba.txt' }]
				}, {
					id: 'bb', children: [{ id: 'bb.txt' }]
				}]
			}, {
				id: 'c', children: [{
					id: 'ca', children: [{ id: 'ca.txt' }]
				}, {
					id: 'cb', children: [{ id: 'cb.txt' }]
				}]
			}]
		});

		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], new DataSource(), { identityProvider: new IdentityProvider() }));
		tree.layout(200);

		await tree.setInput(model.root);
		assert.deepStrictEqual(Array.from(container.querySelectorAll('.monaco-list-row')).map(e => e.textContent), ['a', 'b', 'c']);

		assert.strictEqual(tree.navigate().current(), null);
		assert.strictEqual(tree.navigate().first()?.id, 'a');
		assert.strictEqual(tree.navigate().last()?.id, 'c');

		assert.strictEqual(tree.navigate(model.get('b')).previous()?.id, 'a');
		assert.strictEqual(tree.navigate(model.get('b')).next()?.id, 'c');

		await tree.expand(model.get('a'));
		await tree.expand(model.get('aa'));
		await tree.expand(model.get('ab'));

		await tree.expand(model.get('b'));
		await tree.expand(model.get('ba'));
		await tree.expand(model.get('bb'));

		await tree.expand(model.get('c'));
		await tree.expand(model.get('ca'));
		await tree.expand(model.get('cb'));

		// Only the first 10 elements are rendered (total height is 200px, each element is 20px)
		assert.deepStrictEqual(Array.from(container.querySelectorAll('.monaco-list-row')).map(e => e.textContent), ['a', 'aa', 'aa.txt', 'ab', 'ab.txt', 'b', 'ba', 'ba.txt', 'bb', 'bb.txt']);

		assert.strictEqual(tree.navigate().first()?.id, 'a');
		assert.strictEqual(tree.navigate().last()?.id, 'cb.txt');

		assert.strictEqual(tree.navigate(model.get('b')).previous()?.id, 'ab.txt');
		assert.strictEqual(tree.navigate(model.get('b')).next()?.id, 'ba');

		assert.strictEqual(tree.navigate(model.get('ab.txt')).previous()?.id, 'ab');
		assert.strictEqual(tree.navigate(model.get('ab.txt')).next()?.id, 'b');

		assert.strictEqual(tree.navigate(model.get('bb.txt')).next()?.id, 'c');

		tree.collapse(model.get('b'), false);
		assert.deepStrictEqual(Array.from(container.querySelectorAll('.monaco-list-row')).map(e => e.textContent), ['a', 'aa', 'aa.txt', 'ab', 'ab.txt', 'b', 'c', 'ca', 'ca.txt', 'cb']);

		assert.strictEqual(tree.navigate(model.get('b')).next()?.id, 'c');
	});

	test('Test Navigation: CompressibleAsyncDataTree', async () => {
		const container = document.createElement('div');

		const dataSource = new class implements IAsyncDataSource<Element, Element> {
			hasChildren(element: Element): boolean {
				return !!element.children && element.children.length > 0;
			}
			async getChildren(element: Element) {
				return element.children ?? Iterable.empty();
			}
		};

		const compressionDelegate = new class implements ITreeCompressionDelegate<Element> {
			isIncompressible(element: Element): boolean {
				return !dataSource.hasChildren(element);
			}
		};

		const model = new Model({
			id: 'root',
			children: [
				{
					id: 'a', children: [{ id: 'aa', children: [{ id: 'aa.txt' }] }]
				}, {
					id: 'b', children: [{ id: 'ba', children: [{ id: 'ba.txt' }] }]
				}, {
					id: 'c', children: [{
						id: 'ca', children: [{ id: 'ca.txt' }]
					}, {
						id: 'cb', children: [{ id: 'cb.txt' }]
					}]
				}
			]
		});

		const tree = store.add(new CompressibleAsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), compressionDelegate, [new Renderer()], dataSource, { identityProvider: new IdentityProvider() }));
		tree.layout(200);

		await tree.setInput(model.root);
		assert.deepStrictEqual(Array.from(container.querySelectorAll('.monaco-list-row')).map(e => e.textContent), ['a', 'b', 'c']);

		assert.strictEqual(tree.navigate().current(), null);
		assert.strictEqual(tree.navigate().first()?.id, 'a');
		assert.strictEqual(tree.navigate().last()?.id, 'c');

		assert.strictEqual(tree.navigate(model.get('b')).previous()?.id, 'a');
		assert.strictEqual(tree.navigate(model.get('b')).next()?.id, 'c');

		await tree.expand(model.get('a'));
		await tree.expand(model.get('aa'));

		await tree.expand(model.get('b'));
		await tree.expand(model.get('ba'));

		await tree.expand(model.get('c'));
		await tree.expand(model.get('ca'));
		await tree.expand(model.get('cb'));

		// Only the first 10 elements are rendered (total height is 200px, each element is 20px)
		assert.deepStrictEqual(Array.from(container.querySelectorAll('.monaco-list-row')).map(e => e.textContent), ['a/aa', 'aa.txt', 'b/ba', 'ba.txt', 'c', 'ca', 'ca.txt', 'cb', 'cb.txt']);

		assert.strictEqual(tree.navigate().first()?.id, 'aa');
		assert.strictEqual(tree.navigate().last()?.id, 'cb.txt');

		assert.strictEqual(tree.navigate(model.get('b')).previous()?.id, 'aa.txt');
		assert.strictEqual(tree.navigate(model.get('ba')).previous()?.id, 'aa.txt');

		assert.strictEqual(tree.navigate(model.get('b')).next()?.id, 'ba.txt');
		assert.strictEqual(tree.navigate(model.get('ba')).next()?.id, 'ba.txt');

		assert.strictEqual(tree.navigate(model.get('aa.txt')).previous()?.id, 'aa');
		assert.strictEqual(tree.navigate(model.get('aa.txt')).next()?.id, 'ba');
	});

	test('forgets the loaded descendants of removed elements, and of collapsed elements that it refreshes', async () => {
		const container = document.createElement('div');
		const model = new Model({
			id: 'root',
			children: [
				{ id: 'a', children: [{ id: 'aa', children: [{ id: 'aaa' }] }] },
				{ id: 'b', children: [{ id: 'ba', children: [{ id: 'baa' }] }] },
			]
		});
		const elements = ['a', 'aa', 'aaa', 'b', 'ba', 'baa'].map(id => model.get(id));
		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], new DataSource(), { identityProvider: new IdentityProvider(), collapseByDefault: () => false }));
		tree.layout(200);
		const lookUp = (element: Element) => {
			try {
				return tree.getNode(element).element.id;
			} catch (error) {
				return error instanceof Error ? error.message : String(error);
			}
		};
		const state = () => ({ rows: Array.from(container.querySelectorAll('.monaco-list-row')).map(row => row.textContent), nodes: elements.map(lookUp) });

		await tree.setInput(model.root);
		const loaded = state();

		tree.collapse(model.get('a'));
		model.root.children = [model.get('a')];
		await tree.updateChildren(model.root);
		const refreshed = state();

		assert.deepStrictEqual({ loaded, refreshed }, {
			loaded: { rows: ['a', 'aa', 'aaa', 'b', 'ba', 'baa'], nodes: ['a', 'aa', 'aaa', 'b', 'ba', 'baa'] },
			refreshed: {
				rows: ['a'],
				nodes: ['a', ...['aa', 'aaa', 'b', 'ba', 'baa'].map(id => `TreeError [test] Data tree node not found: ${id}`)],
			},
		});
	});

	test('refreshes an element only after the refresh of an ancestor or descendant that is in progress', async () => {
		const container = document.createElement('div');
		const requests: string[] = [];
		const held = new Map<string, (() => void)[]>();
		const dataSource: IAsyncDataSource<Element, Element> = {
			hasChildren: element => !!element.children?.length,
			getChildren: element => {
				requests.push(element.id);
				const resolvers = held.get(element.id);
				return resolvers ? new Promise(resolve => resolvers.push(() => resolve(element.children ?? []))) : Promise.resolve(element.children ?? []);
			}
		};
		const model = new Model({ id: 'root', children: [{ id: 'a', children: [{ id: 'aa', children: [{ id: 'aaa', children: [{ id: 'aaaa' }] }] }] }] });
		const tree = store.add(new AsyncDataTree<Element, Element>('test', container, new VirtualDelegate(), [new Renderer()], dataSource, { identityProvider: new IdentityProvider(), collapseByDefault: () => false }));
		tree.layout(200);
		await tree.setInput(model.root);

		// Refreshes `first`, whose children load only once `second` is refreshing too
		const refreshOverlapping = async (first: string, second: string) => {
			requests.length = 0;
			held.set(first, []);
			const refreshes = [tree.updateChildren(model.get(first)), tree.updateChildren(model.get(second))];
			await timeout(0);
			const whileFirstRefreshes = [...requests];

			const resolvers = held.get(first)!;
			held.delete(first);
			resolvers.forEach(resolve => resolve());
			await Promise.all(refreshes);
			return { whileFirstRefreshes, all: [...requests] };
		};

		// Two levels apart, so that the refreshes overlap only through an element that isn't refreshing
		const descendantAfterAncestor = await refreshOverlapping('a', 'aaa');
		const ancestorAfterDescendant = await refreshOverlapping('aaa', 'a');
		const rows = Array.from(container.querySelectorAll('.monaco-list-row')).map(row => row.textContent);

		assert.deepStrictEqual({ descendantAfterAncestor, ancestorAfterDescendant, rows }, {
			descendantAfterAncestor: { whileFirstRefreshes: ['a'], all: ['a', 'aa', 'aaa', 'aaa'] },
			ancestorAfterDescendant: { whileFirstRefreshes: ['aaa'], all: ['aaa', 'a', 'aa', 'aaa'] },
			rows: ['a', 'aa', 'aaa', 'aaaa'],
		});
	});
});
