/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IIndexTreeModelSpliceOptions, IIndexTreeNode, IndexTreeModel } from '../../../../browser/ui/tree/indexTreeModel.js';
import { ITreeElement, ITreeFilter, ITreeNode, TreeVisibility } from '../../../../browser/ui/tree/tree.js';
import { timeout } from '../../../../common/async.js';
import { Iterable } from '../../../../common/iterator.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';
import { DisposableStore, IDisposable } from '../../../../common/lifecycle.js';

function bindListToModel<T>(list: ITreeNode<T>[], model: IndexTreeModel<T>): IDisposable {
	return model.onDidSpliceRenderedNodes(({ start, deleteCount, elements }) => {
		list.splice(start, deleteCount, ...elements);
	});
}

function toArray<T>(list: ITreeNode<T>[]): T[] {
	return list.map(i => i.element);
}


function toElements<T>(node: ITreeNode<T>): any {
	return node.children?.length ? { e: node.element, children: node.children.map(toElements) } : node.element;
}

const diffIdentityProvider = { getId: (n: number) => String(n) };

/**
 * Calls that test function twice, once with an empty options and
 * once with `diffIdentityProvider`.
 */
function withSmartSplice(fn: (options: IIndexTreeModelSpliceOptions<number, any>) => void) {
	fn({});
	fn({ diffIdentityProvider });
}

suite('IndexTreeModel', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('ctor', () => {
		const list: ITreeNode<number>[] = [];
		const model = new IndexTreeModel<number>('test', -1);
		assert(model);
		assert.strictEqual(list.length, 0);
	});

	test('insert', () => withSmartSplice(options => {
		const list: ITreeNode<number>[] = [];
		const model = new IndexTreeModel<number>('test', -1);
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{ element: 0 },
			{ element: 1 },
			{ element: 2 }
		], options);

		assert.deepStrictEqual(list.length, 3);
		assert.deepStrictEqual(list[0].element, 0);
		assert.deepStrictEqual(list[0].collapsed, false);
		assert.deepStrictEqual(list[0].depth, 1);
		assert.deepStrictEqual(list[1].element, 1);
		assert.deepStrictEqual(list[1].collapsed, false);
		assert.deepStrictEqual(list[1].depth, 1);
		assert.deepStrictEqual(list[2].element, 2);
		assert.deepStrictEqual(list[2].collapsed, false);
		assert.deepStrictEqual(list[2].depth, 1);

		disposable.dispose();
	}));

	test('deep insert', () => withSmartSplice(options => {
		const list: ITreeNode<number>[] = [];
		const model = new IndexTreeModel<number>('test', -1);
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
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

		assert.deepStrictEqual(list.length, 6);
		assert.deepStrictEqual(list[0].element, 0);
		assert.deepStrictEqual(list[0].collapsed, false);
		assert.deepStrictEqual(list[0].depth, 1);
		assert.deepStrictEqual(list[1].element, 10);
		assert.deepStrictEqual(list[1].collapsed, false);
		assert.deepStrictEqual(list[1].depth, 2);
		assert.deepStrictEqual(list[2].element, 11);
		assert.deepStrictEqual(list[2].collapsed, false);
		assert.deepStrictEqual(list[2].depth, 2);
		assert.deepStrictEqual(list[3].element, 12);
		assert.deepStrictEqual(list[3].collapsed, false);
		assert.deepStrictEqual(list[3].depth, 2);
		assert.deepStrictEqual(list[4].element, 1);
		assert.deepStrictEqual(list[4].collapsed, false);
		assert.deepStrictEqual(list[4].depth, 1);
		assert.deepStrictEqual(list[5].element, 2);
		assert.deepStrictEqual(list[5].collapsed, false);
		assert.deepStrictEqual(list[5].depth, 1);

		disposable.dispose();
	}));

	test('deep insert collapsed', () => withSmartSplice(options => {
		const list: ITreeNode<number>[] = [];
		const model = new IndexTreeModel<number>('test', -1);
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 0, collapsed: true, children: [
					{ element: 10 },
					{ element: 11 },
					{ element: 12 },
				]
			},
			{ element: 1 },
			{ element: 2 }
		], options);

		assert.deepStrictEqual(list.length, 3);
		assert.deepStrictEqual(list[0].element, 0);
		assert.deepStrictEqual(list[0].collapsed, true);
		assert.deepStrictEqual(list[0].depth, 1);
		assert.deepStrictEqual(list[1].element, 1);
		assert.deepStrictEqual(list[1].collapsed, false);
		assert.deepStrictEqual(list[1].depth, 1);
		assert.deepStrictEqual(list[2].element, 2);
		assert.deepStrictEqual(list[2].collapsed, false);
		assert.deepStrictEqual(list[2].depth, 1);

		disposable.dispose();
	}));

	test('delete', () => withSmartSplice(options => {
		const list: ITreeNode<number>[] = [];
		const model = new IndexTreeModel<number>('test', -1);
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{ element: 0 },
			{ element: 1 },
			{ element: 2 }
		], options);

		assert.deepStrictEqual(list.length, 3);

		model.splice([1], 1, undefined, options);
		assert.deepStrictEqual(list.length, 2);
		assert.deepStrictEqual(list[0].element, 0);
		assert.deepStrictEqual(list[0].collapsed, false);
		assert.deepStrictEqual(list[0].depth, 1);
		assert.deepStrictEqual(list[1].element, 2);
		assert.deepStrictEqual(list[1].collapsed, false);
		assert.deepStrictEqual(list[1].depth, 1);

		model.splice([0], 2, undefined, options);
		assert.deepStrictEqual(list.length, 0);

		disposable.dispose();
	}));

	test('nested delete', () => withSmartSplice(options => {
		const list: ITreeNode<number>[] = [];
		const model = new IndexTreeModel<number>('test', -1);
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 0, children: [
					{ element: 10 },
					{ element: 11 },
					{ element: 12 },
				]
			},
			{ element: 1 },
			{ element: 2 }
		], options);

		assert.deepStrictEqual(list.length, 6);

		model.splice([1], 2, undefined, options);
		assert.deepStrictEqual(list.length, 4);
		assert.deepStrictEqual(list[0].element, 0);
		assert.deepStrictEqual(list[0].collapsed, false);
		assert.deepStrictEqual(list[0].depth, 1);
		assert.deepStrictEqual(list[1].element, 10);
		assert.deepStrictEqual(list[1].collapsed, false);
		assert.deepStrictEqual(list[1].depth, 2);
		assert.deepStrictEqual(list[2].element, 11);
		assert.deepStrictEqual(list[2].collapsed, false);
		assert.deepStrictEqual(list[2].depth, 2);
		assert.deepStrictEqual(list[3].element, 12);
		assert.deepStrictEqual(list[3].collapsed, false);
		assert.deepStrictEqual(list[3].depth, 2);

		disposable.dispose();
	}));

	test('deep delete', () => withSmartSplice(options => {
		const list: ITreeNode<number>[] = [];
		const model = new IndexTreeModel<number>('test', -1);
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 0, children: [
					{ element: 10 },
					{ element: 11 },
					{ element: 12 },
				]
			},
			{ element: 1 },
			{ element: 2 }
		], options);

		assert.deepStrictEqual(list.length, 6);

		model.splice([0], 1, undefined, options);
		assert.deepStrictEqual(list.length, 2);
		assert.deepStrictEqual(list[0].element, 1);
		assert.deepStrictEqual(list[0].collapsed, false);
		assert.deepStrictEqual(list[0].depth, 1);
		assert.deepStrictEqual(list[1].element, 2);
		assert.deepStrictEqual(list[1].collapsed, false);
		assert.deepStrictEqual(list[1].depth, 1);

		disposable.dispose();
	}));

	test('smart splice deep', () => {
		const list: ITreeNode<number>[] = [];
		const model = new IndexTreeModel<number>('test', -1);
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{ element: 0 },
			{ element: 1 },
			{ element: 2 },
			{ element: 3 },
		], { diffIdentityProvider });

		assert.deepStrictEqual(list.filter(l => l.depth === 1).map(toElements), [
			0,
			1,
			2,
			3,
		]);

		model.splice([0], 3, [
			{ element: -0.5 },
			{ element: 0, children: [{ element: 0.1 }] },
			{ element: 1 },
			{ element: 2, children: [{ element: 2.1 }, { element: 2.2, children: [{ element: 2.21 }] }] },
		], { diffIdentityProvider, diffDepth: Infinity });

		assert.deepStrictEqual(list.filter(l => l.depth === 1).map(toElements), [
			-0.5,
			{ e: 0, children: [0.1] },
			1,
			{ e: 2, children: [2.1, { e: 2.2, children: [2.21] }] },
			3,
		]);

		disposable.dispose();
	});

	test('hidden delete', () => withSmartSplice(options => {
		const list: ITreeNode<number>[] = [];
		const model = new IndexTreeModel<number>('test', -1);
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 0, collapsed: true, children: [
					{ element: 10 },
					{ element: 11 },
					{ element: 12 },
				]
			},
			{ element: 1 },
			{ element: 2 }
		], options);

		assert.deepStrictEqual(list.length, 3);

		model.splice([0, 1], 1, undefined, options);
		assert.deepStrictEqual(list.length, 3);

		model.splice([0, 0], 2, undefined, options);
		assert.deepStrictEqual(list.length, 3);

		disposable.dispose();
	}));

	test('collapse', () => withSmartSplice(options => {
		const list: ITreeNode<number>[] = [];
		const model = new IndexTreeModel<number>('test', -1);
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 0, children: [
					{ element: 10 },
					{ element: 11 },
					{ element: 12 },
				]
			},
			{ element: 1 },
			{ element: 2 }
		], options);

		assert.deepStrictEqual(list.length, 6);

		model.setCollapsed([0], true);
		assert.deepStrictEqual(list.length, 3);
		assert.deepStrictEqual(list[0].element, 0);
		assert.deepStrictEqual(list[0].collapsed, true);
		assert.deepStrictEqual(list[0].depth, 1);
		assert.deepStrictEqual(list[1].element, 1);
		assert.deepStrictEqual(list[1].collapsed, false);
		assert.deepStrictEqual(list[1].depth, 1);
		assert.deepStrictEqual(list[2].element, 2);
		assert.deepStrictEqual(list[2].collapsed, false);
		assert.deepStrictEqual(list[2].depth, 1);

		disposable.dispose();
	}));

	test('expand', () => withSmartSplice(options => {
		const list: ITreeNode<number>[] = [];
		const model = new IndexTreeModel<number>('test', -1);
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 0, collapsed: true, children: [
					{ element: 10 },
					{ element: 11 },
					{ element: 12 },
				]
			},
			{ element: 1 },
			{ element: 2 }
		], options);

		assert.deepStrictEqual(list.length, 3);

		model.expandTo([0, 1]);
		assert.deepStrictEqual(list.length, 6);
		assert.deepStrictEqual(list[0].element, 0);
		assert.deepStrictEqual(list[0].collapsed, false);
		assert.deepStrictEqual(list[0].depth, 1);
		assert.deepStrictEqual(list[1].element, 10);
		assert.deepStrictEqual(list[1].collapsed, false);
		assert.deepStrictEqual(list[1].depth, 2);
		assert.deepStrictEqual(list[2].element, 11);
		assert.deepStrictEqual(list[2].collapsed, false);
		assert.deepStrictEqual(list[2].depth, 2);
		assert.deepStrictEqual(list[3].element, 12);
		assert.deepStrictEqual(list[3].collapsed, false);
		assert.deepStrictEqual(list[3].depth, 2);
		assert.deepStrictEqual(list[4].element, 1);
		assert.deepStrictEqual(list[4].collapsed, false);
		assert.deepStrictEqual(list[4].depth, 1);
		assert.deepStrictEqual(list[5].element, 2);
		assert.deepStrictEqual(list[5].collapsed, false);
		assert.deepStrictEqual(list[5].depth, 1);

		disposable.dispose();
	}));

	test('smart diff consistency', () => {
		const times = 500;
		const minEdits = 1;
		const maxEdits = 10;
		const maxInserts = 5;

		for (let i = 0; i < times; i++) {
			const list: ITreeNode<number>[] = [];
			const options = { diffIdentityProvider: { getId: (n: number) => String(n) } };
			const model = new IndexTreeModel<number>('test', -1);
			const disposable = bindListToModel(list, model);

			const changes = [];
			const expected: number[] = [];
			let elementCounter = 0;

			for (let edits = Math.random() * (maxEdits - minEdits) + minEdits; edits > 0; edits--) {
				const spliceIndex = Math.floor(Math.random() * list.length);
				const deleteCount = Math.ceil(Math.random() * (list.length - spliceIndex));
				const insertCount = Math.floor(Math.random() * maxInserts + 1);

				const inserts: ITreeElement<number>[] = [];
				for (let i = 0; i < insertCount; i++) {
					const element = elementCounter++;
					inserts.push({ element, children: [] });
				}

				// move existing items
				if (Math.random() < 0.5) {
					const elements = list.slice(spliceIndex, spliceIndex + Math.floor(deleteCount / 2));
					inserts.push(...elements.map(({ element }) => ({ element, children: [] })));
				}

				model.splice([spliceIndex], deleteCount, inserts, options);
				expected.splice(spliceIndex, deleteCount, ...inserts.map(i => i.element));

				const listElements = list.map(l => l.element);
				changes.push(`splice(${spliceIndex}, ${deleteCount}, [${inserts.map(e => e.element).join(', ')}]) -> ${listElements.join(', ')}`);

				assert.deepStrictEqual(expected, listElements, `Expected ${listElements.join(', ')} to equal ${expected.join(', ')}. Steps:\n\n${changes.join('\n')}`);
			}

			disposable.dispose();
		}
	});

	test('collapse should recursively adjust visible count', () => {
		const list: ITreeNode<number>[] = [];
		const model = new IndexTreeModel<number>('test', -1);
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 1, children: [
					{
						element: 11, children: [
							{ element: 111 }
						]
					}
				]
			},
			{
				element: 2, children: [
					{ element: 21 }
				]
			}
		]);

		assert.deepStrictEqual(list.length, 5);
		assert.deepStrictEqual(toArray(list), [1, 11, 111, 2, 21]);

		model.setCollapsed([0, 0], true);
		assert.deepStrictEqual(list.length, 4);
		assert.deepStrictEqual(toArray(list), [1, 11, 2, 21]);

		model.setCollapsed([1], true);
		assert.deepStrictEqual(list.length, 3);
		assert.deepStrictEqual(toArray(list), [1, 11, 2]);

		disposable.dispose();
	});

	test('auto-expands a deep chain of single visible children up to the first branch (#233056)', () => {
		const depth = 10000;
		const model = new IndexTreeModel<number>('test', -1, { autoExpandSingleChildren: true, filter: { filter: element => element !== -2 } });
		let chain: ITreeElement<number> = {
			element: depth,
			collapsed: true,
			children: [{ element: depth + 1, collapsed: true }, { element: depth + 2, collapsed: true }]
		};
		for (let level = depth - 1; level > 0; level--) {
			chain = { element: level, collapsed: true, children: [chain] };
		}

		const list: ITreeNode<number>[] = [];
		disposables.add(bindListToModel(list, model));
		model.splice([0], 0, [{ element: 0, collapsed: true, children: [{ element: -2 }, chain] }, { element: depth + 3 }]);
		const changed = model.setCollapsed([0], false);

		assert.deepStrictEqual({ changed, count: list.length, last: list.slice(-4).map(node => [node.element, node.collapsed]) }, {
			changed: true,
			count: depth + 4,
			last: [[depth, false], [depth + 1, true], [depth + 2, true], [depth + 3, false]]
		});

		model.setCollapsed([0], true, true);
		model.setCollapsed([0, 1], false);
		assert.deepStrictEqual({ visible: toArray(list), grandchildCollapsed: model.isCollapsed([0, 1, 0]) }, {
			visible: [0, depth + 3], grandchildCollapsed: false
		});
	});

	test('setCollapsible', () => {
		const list: ITreeNode<number>[] = [];
		const model = new IndexTreeModel<number>('test', -1);
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 0, children: [
					{ element: 10 }
				]
			}
		]);

		assert.deepStrictEqual(list.length, 2);

		model.setCollapsible([0], false);
		assert.deepStrictEqual(list.length, 2);
		assert.deepStrictEqual(list[0].element, 0);
		assert.deepStrictEqual(list[0].collapsible, false);
		assert.deepStrictEqual(list[0].collapsed, false);
		assert.deepStrictEqual(list[1].element, 10);
		assert.deepStrictEqual(list[1].collapsible, false);
		assert.deepStrictEqual(list[1].collapsed, false);

		assert.deepStrictEqual(model.setCollapsed([0], true), false);
		assert.deepStrictEqual(list[0].element, 0);
		assert.deepStrictEqual(list[0].collapsible, false);
		assert.deepStrictEqual(list[0].collapsed, false);
		assert.deepStrictEqual(list[1].element, 10);
		assert.deepStrictEqual(list[1].collapsible, false);
		assert.deepStrictEqual(list[1].collapsed, false);

		assert.deepStrictEqual(model.setCollapsed([0], false), false);
		assert.deepStrictEqual(list[0].element, 0);
		assert.deepStrictEqual(list[0].collapsible, false);
		assert.deepStrictEqual(list[0].collapsed, false);
		assert.deepStrictEqual(list[1].element, 10);
		assert.deepStrictEqual(list[1].collapsible, false);
		assert.deepStrictEqual(list[1].collapsed, false);

		model.setCollapsible([0], true);
		assert.deepStrictEqual(list.length, 2);
		assert.deepStrictEqual(list[0].element, 0);
		assert.deepStrictEqual(list[0].collapsible, true);
		assert.deepStrictEqual(list[0].collapsed, false);
		assert.deepStrictEqual(list[1].element, 10);
		assert.deepStrictEqual(list[1].collapsible, false);
		assert.deepStrictEqual(list[1].collapsed, false);

		assert.deepStrictEqual(model.setCollapsed([0], true), true);
		assert.deepStrictEqual(list.length, 1);
		assert.deepStrictEqual(list[0].element, 0);
		assert.deepStrictEqual(list[0].collapsible, true);
		assert.deepStrictEqual(list[0].collapsed, true);

		assert.deepStrictEqual(model.setCollapsed([0], false), true);
		assert.deepStrictEqual(list[0].element, 0);
		assert.deepStrictEqual(list[0].collapsible, true);
		assert.deepStrictEqual(list[0].collapsed, false);
		assert.deepStrictEqual(list[1].element, 10);
		assert.deepStrictEqual(list[1].collapsible, false);
		assert.deepStrictEqual(list[1].collapsed, false);

		disposable.dispose();
	});

	test('simple filter', () => {
		const list: ITreeNode<number>[] = [];
		const filter = new class implements ITreeFilter<number> {
			filter(element: number): TreeVisibility {
				return element % 2 === 0 ? TreeVisibility.Visible : TreeVisibility.Hidden;
			}
		};

		const model = new IndexTreeModel<number>('test', -1, { filter });
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 0, children: [
					{ element: 1 },
					{ element: 2 },
					{ element: 3 },
					{ element: 4 },
					{ element: 5 },
					{ element: 6 },
					{ element: 7 }
				]
			}
		]);

		assert.deepStrictEqual(list.length, 4);
		assert.deepStrictEqual(toArray(list), [0, 2, 4, 6]);

		model.setCollapsed([0], true);
		assert.deepStrictEqual(toArray(list), [0]);

		model.setCollapsed([0], false);
		assert.deepStrictEqual(toArray(list), [0, 2, 4, 6]);

		disposable.dispose();
	});

	test('recursive filter on initial model', () => {
		const list: ITreeNode<number>[] = [];
		const filter = new class implements ITreeFilter<number> {
			filter(element: number): TreeVisibility {
				return element === 0 ? TreeVisibility.Recurse : TreeVisibility.Hidden;
			}
		};

		const model = new IndexTreeModel<number>('test', -1, { filter });
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 0, children: [
					{ element: 1 },
					{ element: 2 }
				]
			}
		]);

		assert.deepStrictEqual(toArray(list), []);

		disposable.dispose();
	});

	test('refilter', () => {
		const list: ITreeNode<number>[] = [];
		let shouldFilter = false;
		const filter = new class implements ITreeFilter<number> {
			filter(element: number): TreeVisibility {
				return (!shouldFilter || element % 2 === 0) ? TreeVisibility.Visible : TreeVisibility.Hidden;
			}
		};

		const model = new IndexTreeModel<number>('test', -1, { filter });
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 0, children: [
					{ element: 1 },
					{ element: 2 },
					{ element: 3 },
					{ element: 4 },
					{ element: 5 },
					{ element: 6 },
					{ element: 7 }
				]
			},
		]);

		assert.deepStrictEqual(toArray(list), [0, 1, 2, 3, 4, 5, 6, 7]);

		model.refilter();
		assert.deepStrictEqual(toArray(list), [0, 1, 2, 3, 4, 5, 6, 7]);

		shouldFilter = true;
		model.refilter();
		assert.deepStrictEqual(toArray(list), [0, 2, 4, 6]);

		shouldFilter = false;
		model.refilter();
		assert.deepStrictEqual(toArray(list), [0, 1, 2, 3, 4, 5, 6, 7]);

		disposable.dispose();
	});

	test('recursive filter', () => {
		const list: ITreeNode<string>[] = [];
		let query = new RegExp('');
		const filter = new class implements ITreeFilter<string> {
			filter(element: string): TreeVisibility {
				return query.test(element) ? TreeVisibility.Visible : TreeVisibility.Recurse;
			}
		};

		const model = new IndexTreeModel<string>('test', 'root', { filter });
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 'vscode', children: [
					{ element: '.build' },
					{ element: 'git' },
					{
						element: 'github', children: [
							{ element: 'calendar.yml' },
							{ element: 'endgame' },
							{ element: 'build.js' },
						]
					},
					{
						element: 'build', children: [
							{ element: 'lib' },
							{ element: 'gulpfile.js' }
						]
					}
				]
			},
		]);

		assert.deepStrictEqual(list.length, 10);

		query = /build/;
		model.refilter();
		assert.deepStrictEqual(toArray(list), ['vscode', '.build', 'github', 'build.js', 'build']);

		model.setCollapsed([0], true);
		assert.deepStrictEqual(toArray(list), ['vscode']);

		model.setCollapsed([0], false);
		assert.deepStrictEqual(toArray(list), ['vscode', '.build', 'github', 'build.js', 'build']);

		disposable.dispose();
	});

	test('recursive filter updates when children change (#133272)', async () => {
		const list: ITreeNode<string>[] = [];
		let query = '';
		const filter = new class implements ITreeFilter<string> {
			filter(element: string): TreeVisibility {
				return element.includes(query) ? TreeVisibility.Visible : TreeVisibility.Recurse;
			}
		};

		const model = new IndexTreeModel<string>('test', 'root', { filter });
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 'a',
				children: [
					{ element: 'b' },
				],
			},
		]);

		assert.deepStrictEqual(toArray(list), ['a', 'b']);
		query = 'visible';
		model.refilter();
		assert.deepStrictEqual(toArray(list), []);

		model.splice([0, 0, 0], 0, [
			{
				element: 'visible', children: []
			},
		]);

		await timeout(0); // wait for refilter microtask

		assert.deepStrictEqual(toArray(list), ['a', 'b', 'visible']);

		disposable.dispose();
	});

	test('recursive filter with collapse', () => {
		const list: ITreeNode<string>[] = [];
		let query = new RegExp('');
		const filter = new class implements ITreeFilter<string> {
			filter(element: string): TreeVisibility {
				return query.test(element) ? TreeVisibility.Visible : TreeVisibility.Recurse;
			}
		};

		const model = new IndexTreeModel<string>('test', 'root', { filter });
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 'vscode', children: [
					{ element: '.build' },
					{ element: 'git' },
					{
						element: 'github', children: [
							{ element: 'calendar.yml' },
							{ element: 'endgame' },
							{ element: 'build.js' },
						]
					},
					{
						element: 'build', children: [
							{ element: 'lib' },
							{ element: 'gulpfile.js' }
						]
					}
				]
			},
		]);

		assert.deepStrictEqual(list.length, 10);

		query = /gulp/;
		model.refilter();
		assert.deepStrictEqual(toArray(list), ['vscode', 'build', 'gulpfile.js']);

		model.setCollapsed([0, 3], true);
		assert.deepStrictEqual(toArray(list), ['vscode', 'build']);

		model.setCollapsed([0], true);
		assert.deepStrictEqual(toArray(list), ['vscode']);

		disposable.dispose();
	});

	test('recursive filter while collapsed', () => {
		const list: ITreeNode<string>[] = [];
		let query = new RegExp('');
		const filter = new class implements ITreeFilter<string> {
			filter(element: string): TreeVisibility {
				return query.test(element) ? TreeVisibility.Visible : TreeVisibility.Recurse;
			}
		};

		const model = new IndexTreeModel<string>('test', 'root', { filter });
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{
				element: 'vscode', collapsed: true, children: [
					{ element: '.build' },
					{ element: 'git' },
					{
						element: 'github', children: [
							{ element: 'calendar.yml' },
							{ element: 'endgame' },
							{ element: 'build.js' },
						]
					},
					{
						element: 'build', children: [
							{ element: 'lib' },
							{ element: 'gulpfile.js' }
						]
					}
				]
			},
		]);

		assert.deepStrictEqual(toArray(list), ['vscode']);

		query = /gulp/;
		model.refilter();
		assert.deepStrictEqual(toArray(list), ['vscode']);

		model.setCollapsed([0], false);
		assert.deepStrictEqual(toArray(list), ['vscode', 'build', 'gulpfile.js']);

		model.setCollapsed([0], true);
		assert.deepStrictEqual(toArray(list), ['vscode']);

		query = new RegExp('');
		model.refilter();
		assert.deepStrictEqual(toArray(list), ['vscode']);

		model.setCollapsed([0], false);
		assert.deepStrictEqual(list.length, 10);

		disposable.dispose();
	});

	suite('getNodeLocation', () => {

		test('simple', () => {
			const list: IIndexTreeNode<number>[] = [];
			const model = new IndexTreeModel<number>('test', -1);
			const disposable = bindListToModel(list, model);

			model.splice([0], 0, [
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

			assert.deepStrictEqual(model.getNodeLocation(list[0]), [0]);
			assert.deepStrictEqual(model.getNodeLocation(list[1]), [0, 0]);
			assert.deepStrictEqual(model.getNodeLocation(list[2]), [0, 1]);
			assert.deepStrictEqual(model.getNodeLocation(list[3]), [0, 2]);
			assert.deepStrictEqual(model.getNodeLocation(list[4]), [1]);
			assert.deepStrictEqual(model.getNodeLocation(list[5]), [2]);

			disposable.dispose();
		});

		test('with filter', () => {
			const list: IIndexTreeNode<number>[] = [];
			const filter = new class implements ITreeFilter<number> {
				filter(element: number): TreeVisibility {
					return element % 2 === 0 ? TreeVisibility.Visible : TreeVisibility.Hidden;
				}
			};

			const model = new IndexTreeModel<number>('test', -1, { filter });
			const disposable = bindListToModel(list, model);

			model.splice([0], 0, [
				{
					element: 0, children: [
						{ element: 1 },
						{ element: 2 },
						{ element: 3 },
						{ element: 4 },
						{ element: 5 },
						{ element: 6 },
						{ element: 7 }
					]
				}
			]);

			assert.deepStrictEqual(model.getNodeLocation(list[0]), [0]);
			assert.deepStrictEqual(model.getNodeLocation(list[1]), [0, 1]);
			assert.deepStrictEqual(model.getNodeLocation(list[2]), [0, 3]);
			assert.deepStrictEqual(model.getNodeLocation(list[3]), [0, 5]);

			disposable.dispose();
		});
	});

	test('refilter with filtered out nodes', () => {
		const list: ITreeNode<string>[] = [];
		let query = new RegExp('');
		const filter = new class implements ITreeFilter<string> {
			filter(element: string): boolean {
				return query.test(element);
			}
		};

		const model = new IndexTreeModel<string>('test', 'root', { filter });
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{ element: 'silver' },
			{ element: 'gold' },
			{ element: 'platinum' }
		]);

		assert.deepStrictEqual(toArray(list), ['silver', 'gold', 'platinum']);

		query = /platinum/;
		model.refilter();
		assert.deepStrictEqual(toArray(list), ['platinum']);

		model.splice([0], Number.POSITIVE_INFINITY, [
			{ element: 'silver' },
			{ element: 'gold' },
			{ element: 'platinum' }
		]);
		assert.deepStrictEqual(toArray(list), ['platinum']);

		model.refilter();
		assert.deepStrictEqual(toArray(list), ['platinum']);

		disposable.dispose();
	});

	test('explicit hidden nodes should have renderNodeCount == 0, issue #83211', () => {
		const list: ITreeNode<string>[] = [];
		let query = new RegExp('');
		const filter = new class implements ITreeFilter<string> {
			filter(element: string): boolean {
				return query.test(element);
			}
		};

		const model = new IndexTreeModel<string>('test', 'root', { filter });
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{ element: 'a', children: [{ element: 'aa' }] },
			{ element: 'b', children: [{ element: 'bb' }] }
		]);

		assert.deepStrictEqual(toArray(list), ['a', 'aa', 'b', 'bb']);
		assert.deepStrictEqual(model.getListIndex([0]), 0);
		assert.deepStrictEqual(model.getListIndex([0, 0]), 1);
		assert.deepStrictEqual(model.getListIndex([1]), 2);
		assert.deepStrictEqual(model.getListIndex([1, 0]), 3);

		query = /b/;
		model.refilter();
		assert.deepStrictEqual(toArray(list), ['b', 'bb']);
		assert.deepStrictEqual(model.getListIndex([0]), -1);
		assert.deepStrictEqual(model.getListIndex([0, 0]), -1);
		assert.deepStrictEqual(model.getListIndex([1]), 0);
		assert.deepStrictEqual(model.getListIndex([1, 0]), 1);

		disposable.dispose();
	});

	test('deeply nested elements do not overflow the call stack (#233056)', () => {
		const depth = 20000;
		const deepChain = (level: number): ITreeElement<number> => ({
			element: level,
			collapsed: false,
			children: level < depth - 1 ? Iterable.map([level + 1], deepChain) : []
		});

		const list: ITreeNode<number>[] = [];
		const model = new IndexTreeModel<number>('test', -1, { filter: { filter: () => TreeVisibility.Visible } });
		disposables.add(bindListToModel(list, model));
		const deepest = Array.from({ length: depth }, () => 0);
		const counts = () => ({ rendered: list.length, last: list.at(-1)?.element, lastDepth: list.at(-1)?.depth });
		const result: Record<string, unknown> = {};

		model.splice([0], 0, [deepChain(0)]);
		result.insert = counts();

		model.setCollapsed([0], true);
		result.collapse = counts();

		model.setCollapsed([0], false);
		result.expand = counts();

		model.refilter();
		result.refilter = counts();

		model.setCollapsed([0], true, true);
		result.collapseRecursively = { ...counts(), deepestCollapsed: model.isCollapsed(deepest) };

		model.setCollapsed([0], false, true);
		result.expandRecursively = { ...counts(), lastElementAncestor: model.getLastElementAncestor(), listIndex: model.getListIndex(deepest) };

		const deleted: number[] = [];
		model.splice([0], 1, [], { onDidDeleteNode: node => deleted.push(node.element) });
		result.delete = { ...counts(), deleted: deleted.length };

		assert.deepStrictEqual(result, {
			insert: { rendered: depth, last: depth - 1, lastDepth: depth },
			collapse: { rendered: 1, last: 0, lastDepth: 1 },
			expand: { rendered: depth, last: depth - 1, lastDepth: depth },
			refilter: { rendered: depth, last: depth - 1, lastDepth: depth },
			collapseRecursively: { rendered: 1, last: 0, lastDepth: 1, deepestCollapsed: true },
			expandRecursively: { rendered: depth, last: depth - 1, lastDepth: depth, lastElementAncestor: depth - 1, listIndex: depth - 1 },
			delete: { rendered: 0, last: undefined, lastDepth: undefined, deleted: depth },
		});
	});

	test('uses the original next method for the whole child iterator at every depth', () => {
		const children = (...elements: ITreeElement<number>[]): Iterable<ITreeElement<number>> => ({
			[Symbol.iterator]() {
				const items = elements.values();
				let read = false;
				return {
					get next() {
						if (read) {
							throw new Error('next was read twice');
						}
						read = true;
						return () => items.next();
					}
				};
			}
		});

		const model = new IndexTreeModel<number>('test', -1);
		model.splice([0], 0, [{
			element: 0, children: children(
				{ element: 1, children: children({ element: 2 }, { element: 3 }) },
				{ element: 4 }
			)
		}]);

		assert.deepStrictEqual(toElements(model.getNode([0])), { e: 0, children: [{ e: 1, children: [2, 3] }, 4] });
	});

	test('closes only the outer iterators when reading a child iterator result throws', () => {
		for (const property of ['done', 'value']) {
			for (const failAt of [0, 1]) {
				const closed: string[] = [];
				const failure = new Error(`${property} failed at ${failAt}`);
				const inner: Iterable<ITreeElement<number>> = {
					[Symbol.iterator]() {
						const items = [{ element: 2 }, { element: 3 }].values();
						let index = 0;
						return {
							next: () => {
								const result = items.next();
								if (index++ === failAt) {
									Object.defineProperty(result, property, { get: () => { throw failure; } });
								}
								return result;
							},
							return: () => {
								closed.push('inner');
								return { done: true, value: undefined };
							}
						};
					}
				};
				function* outer(): Iterable<ITreeElement<number>> {
					try {
						yield { element: 1, children: inner };
					} finally {
						closed.push('outer');
					}
				}

				const model = new IndexTreeModel<number>('test', -1);
				assert.throws(() => model.splice([0], 0, [{ element: 0, children: outer() }]), new RegExp(failure.message));
				assert.deepStrictEqual(closed, ['outer'], failure.message);
			}
		}
	});

	test('closes the child iterators in progress when creating a node throws', () => {
		const closed: number[] = [];
		const children = function* (level: number): Iterable<ITreeElement<number>> {
			try {
				yield { element: level + 1, children: level < 3 ? children(level + 1) : undefined };
				yield { element: level + 100 };
			} finally {
				closed.push(level);
			}
		};

		const model = new IndexTreeModel<number>('test', -1, {
			filter: {
				filter: element => {
					if (element === 4) {
						throw new Error('filter failed');
					}
					return TreeVisibility.Visible;
				}
			}
		});

		assert.throws(() => model.splice([0], 0, [{ element: 0, children: children(0) }]), /filter failed/);
		assert.deepStrictEqual(closed, [3, 2, 1, 0]);
	});

	test('keeps the original error, and closes the other child iterators in progress, when an iterator or closing one throws', () => {
		const closed: string[] = [];
		const children = (name: string, elements: ITreeElement<string>[], { throwOnNext, throwOnReturn }: { throwOnNext?: number; throwOnReturn?: boolean } = {}): Iterable<ITreeElement<string>> => ({
			[Symbol.iterator]: () => {
				let index = 0;
				return {
					next: () => {
						if (index === throwOnNext) {
							throw new Error(`${name} next failed`);
						}
						return index < elements.length ? { done: false, value: elements[index++] } : { done: true, value: undefined };
					},
					return: () => {
						closed.push(name);
						if (throwOnReturn) {
							throw new Error(`${name} return failed`);
						}
						return { done: true, value: undefined };
					},
				};
			},
		});
		const splice = (treeElement: ITreeElement<string>, failingElement?: string) => {
			closed.length = 0;
			const model = new IndexTreeModel<string>('test', 'root', {
				filter: {
					filter: element => {
						if (element === failingElement) {
							throw new Error(`${element} filter failed`);
						}
						return TreeVisibility.Visible;
					}
				}
			});

			try {
				model.splice([0], 0, [treeElement]);
				return { error: undefined, closed: [...closed] };
			} catch (error) {
				return { error: error instanceof Error ? error.message : String(error), closed: [...closed] };
			}
		};

		// Like `for...of`, which doesn't close an iterator whose `next()` threw
		const nextThrew = splice({ element: 'a', children: children('a', [{ element: 'b', children: children('b', [{ element: 'c' }, { element: 'd' }], { throwOnNext: 1 }) }]) });
		// Like `for...of`, which keeps the original error when closing an iterator throws too
		const returnThrew = splice({ element: 'a', children: children('a', [{ element: 'b', children: children('b', [{ element: 'c' }], { throwOnReturn: true }) }]) }, 'c');

		assert.deepStrictEqual({ nextThrew, returnThrew }, {
			nextThrew: { error: 'b next failed', closed: ['a'] },
			returnThrew: { error: 'c filter failed', closed: ['b', 'a'] },
		});
	});

	test('fires onDidChangeRenderNodeCount for each node whose rendered rows change', () => {
		const list: ITreeNode<string>[] = [];
		let query = '';
		const model = new IndexTreeModel<string>('test', 'root', {
			filter: { filter: element => element.includes(query) ? TreeVisibility.Visible : TreeVisibility.Recurse }
		});
		const store = new DisposableStore();
		const events: string[] = [];
		store.add(bindListToModel(list, model));
		store.add(model.onDidChangeRenderNodeCount(node => events.push(`${node.element}: ${model.getListRenderCount(model.getNodeLocation(node))}`)));
		const record = (change: () => void) => {
			events.length = 0;
			change();
			return { rows: toArray(list), events: [...events] };
		};

		model.splice([0], 0, [
			{ element: 'a', children: [{ element: 'aa', children: [{ element: 'aaa' }, { element: 'aab' }] }, { element: 'ab' }] },
			{ element: 'b' },
		]);

		const collapsed = record(() => model.setCollapsed([0], true));
		const expanded = record(() => model.setCollapsed([0], false));
		const filtered = record(() => {
			query = 'aab';
			model.refilter();
		});
		store.dispose();

		// Like the Problems view, which shows the count of each file on its row, these are the counts of rendered rows
		assert.deepStrictEqual({ collapsed, expanded, filtered }, {
			collapsed: { rows: ['a', 'b'], events: ['a: 1', 'root: 2'] },
			expanded: { rows: ['a', 'aa', 'aaa', 'aab', 'ab', 'b'], events: ['aaa: 1', 'aab: 1', 'aa: 3', 'ab: 1', 'a: 5', 'root: 6'] },
			filtered: { rows: ['a', 'aa', 'aab'], events: ['aaa: 0', 'aab: 1', 'aa: 2', 'ab: 0', 'a: 3', 'b: 0', 'root: 3'] },
		});
	});

	test('filters new nodes with the visibility of their parent, and does not render the children of hidden ones', () => {
		const list: ITreeNode<string>[] = [];
		const filtered: [string, TreeVisibility][] = [];
		const visibility = new Map([['hidden', TreeVisibility.Hidden], ['shown/hidden', TreeVisibility.Hidden], ['shown/recurse', TreeVisibility.Recurse]]);
		const model = new IndexTreeModel<string>('test', 'root', {
			filter: {
				// Like a filter that hides a folder, but not the files in it
				filter: (element, parentVisibility) => {
					filtered.push([element, parentVisibility]);
					return visibility.get(element) ?? TreeVisibility.Visible;
				}
			}
		});
		const disposable = bindListToModel(list, model);

		model.splice([0], 0, [
			{ element: 'hidden', children: [{ element: 'hidden/child' }] },
			{
				element: 'shown', children: [
					{ element: 'shown/hidden', children: [{ element: 'shown/hidden/child' }] },
					{ element: 'shown/recurse', children: [{ element: 'shown/recurse/child' }] },
				]
			},
		]);
		disposable.dispose();

		assert.deepStrictEqual({ rows: toArray(list), filtered }, {
			rows: ['shown', 'shown/recurse', 'shown/recurse/child'],
			filtered: [
				['hidden', TreeVisibility.Visible],
				['hidden/child', TreeVisibility.Hidden],
				['shown', TreeVisibility.Visible],
				['shown/hidden', TreeVisibility.Visible],
				['shown/hidden/child', TreeVisibility.Hidden],
				['shown/recurse', TreeVisibility.Visible],
				['shown/recurse/child', TreeVisibility.Recurse],
			],
		});
	});

	test('makes parents collapsible unless allowNonCollapsibleParents is set, and never makes the root collapsible', () => {
		const result = [false, true].map(allowNonCollapsibleParents => {
			const list: ITreeNode<string>[] = [];
			const model = new IndexTreeModel<string>('test', 'root', { allowNonCollapsibleParents });
			const disposable = bindListToModel(list, model);

			model.splice([0], 0, [
				{ element: 'a', collapsible: false, children: [{ element: 'aa' }] },
				{ element: 'b', collapsible: true, children: [{ element: 'ba' }] },
			]);
			const collapsible = [model.isCollapsible([0]), model.isCollapsible([1])];
			const collapsedA = model.setCollapsed([0], true);
			const rootMadeCollapsible = model.setCollapsible([], true);
			disposable.dispose();

			return { collapsible, collapsedA, rootMadeCollapsible, rows: toArray(list) };
		});

		assert.deepStrictEqual(result, [
			{ collapsible: [true, true], collapsedA: true, rootMadeCollapsible: false, rows: ['a', 'b', 'ba'] },
			{ collapsible: [false, true], collapsedA: false, rootMadeCollapsible: false, rows: ['a', 'aa', 'b', 'ba'] },
		]);
	});

	test('accepts the end of a child list only as a splice position', () => withSmartSplice(options => {
		const model = new IndexTreeModel<number>('test', -1);
		model.splice([0], 0, [{ element: 0, children: [{ element: 1 }] }], options);

		const end = [0, 1];
		assert.strictEqual(model.has(end), false);
		assert.throws(() => model.getNode(end), /Invalid tree location/);
		assert.throws(() => model.getListIndex(end), /Invalid tree location/);
		assert.throws(() => model.splice([...end, 0], 0, [{ element: 2 }], options), /Invalid tree location/);

		model.splice(end, 0, [{ element: 2 }], options);
		assert.deepStrictEqual({ exists: model.has(end), element: model.getNode(end).element, index: model.getListIndex(end) }, { exists: true, element: 2, index: 2 });
	}));

	test('looks up nodes by their location, and rejects invalid locations', () => {
		const model = new IndexTreeModel<string>('test', 'root');
		model.splice([0], 0, [
			{ element: 'a', children: [{ element: 'aa' }, { element: 'ab', children: [{ element: 'aba' }, { element: 'abb' }] }] },
			{ element: 'b', children: [{ element: 'ba' }, { element: 'bb' }] },
		]);
		const errorOf = (lookUp: () => void) => {
			try {
				lookUp();
				return undefined;
			} catch (error) {
				return error instanceof Error ? error.message : String(error);
			}
		};

		assert.deepStrictEqual({
			has: [[0], [0, 1, 1], [-1], [3], [0, 5], [0, 1, 4]].map(location => model.has(location)),
			lastElementAncestor: [[], [0], [0, 1], [1, 0]].map(location => model.getLastElementAncestor(location)),
			invalidLocations: [
				() => model.getNode([3]),
				() => model.getNode([0, 5]),
				() => model.getListIndex([3]),
				() => model.splice([0, 5], 0, [{ element: 'x' }]),
			].map(errorOf),
		}, {
			has: [true, true, false, false, false, false],
			lastElementAncestor: ['bb', 'abb', 'abb', undefined],
			invalidLocations: Array(4).fill('TreeError [test] Invalid tree location'),
		});
	});
});
