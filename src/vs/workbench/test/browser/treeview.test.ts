/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../base/browser/dom.js';
import { mainWindow } from '../../../base/browser/window.js';
import { timeout } from '../../../base/common/async.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { TreeView } from '../../browser/parts/views/treeView.js';
import { workbenchInstantiationService } from './workbenchTestServices.js';
import { TestInstantiationService } from '../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ITreeItem, ITreeViewDataProvider, IViewDescriptorService, TreeItemCollapsibleState } from '../../common/views.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { ViewDescriptorService } from '../../services/views/browser/viewDescriptorService.js';

suite('TreeView', function () {

	let instantiationService: TestInstantiationService;
	let treeView: TreeView;
	let dataProvider: ITreeViewDataProvider;
	let largestBatchSize: number = 0;

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	setup(async () => {
		largestBatchSize = 0;
		instantiationService = workbenchInstantiationService(undefined, disposables);
		const viewDescriptorService = disposables.add(instantiationService.createInstance(ViewDescriptorService));
		instantiationService.stub(IViewDescriptorService, viewDescriptorService);
		treeView = disposables.add(instantiationService.createInstance(TreeView, 'testTree', 'Test Title'));
		const getChildrenOfItem = async (element?: ITreeItem): Promise<ITreeItem[] | undefined> => {
			if (element) {
				return undefined;
			} else {
				const rootChildren: ITreeItem[] = [];
				for (let i = 0; i < 100; i++) {
					rootChildren.push({ handle: `item_${i}`, collapsibleState: TreeItemCollapsibleState.Expanded });
				}
				return rootChildren;
			}
		};

		dataProvider = {
			getChildren: getChildrenOfItem,
			getChildrenBatch: async (elements?: ITreeItem[]): Promise<ITreeItem[][] | undefined> => {
				if (elements && elements.length > largestBatchSize) {
					largestBatchSize = elements.length;
				}
				if (elements) {
					return Array(elements.length).fill([]);
				} else {
					return [(await getChildrenOfItem()) ?? []];
				}
			}
		};
		treeView.dataProvider = dataProvider;
	});

	test('children are batched', async () => {
		assert.strictEqual(largestBatchSize, 0);
		treeView.setVisibility(true);
		await treeView.refresh();
		assert.strictEqual(largestBatchSize, 100);
	});

	test('tree created in a hidden tree container renders rows once its data loads', async () => {
		const container = mainWindow.document.createElement('div');
		// Scope the container like the workbench so that the view styles that hide an empty tree container apply
		container.classList.add('monaco-workbench');
		mainWindow.document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));

		// Mirror an extension view that starts collapsed: the view is created before its data provider is registered, so
		// it shows the "no data provider" message, which then keeps the still empty tree container hidden. When the view
		// is expanded, it is laid out before it becomes visible and creates its tree in that hidden tree container.
		const lateTreeView = disposables.add(instantiationService.createInstance(TreeView, 'lateDataProviderTree', 'Test Title'));
		lateTreeView.setVisibility(false);
		lateTreeView.dataProvider = dataProvider;
		lateTreeView.show(container);
		lateTreeView.layout(220, 300);
		lateTreeView.setVisibility(true);
		await lateTreeView.refresh();

		assert.strictEqual(container.querySelectorAll('.monaco-list-row').length, 10);
	});

	test('issue #347994 - a refresh served from the cache keeps the children of every expanded node', async () => {
		const childrenByHandle = new Map<string, ITreeItem[]>();
		const item = (handle: string, children: ITreeItem[] = []): ITreeItem => {
			childrenByHandle.set(handle, children);
			return { handle, accessibilityInformation: { label: handle }, collapsibleState: children.length ? TreeItemCollapsibleState.Expanded : TreeItemCollapsibleState.None };
		};
		// The first expanded node has an expanded child, so its children are refreshed while its siblings are still waiting for theirs
		const roots = [item('P1', [item('folder', [item('file1')])]), item('P2', [item('file2')]), item('P3', [item('file3')])];
		const cachedTreeView = disposables.add(instantiationService.createInstance(TreeView, 'cachedRefreshTree', 'Test Title'));
		cachedTreeView.dataProvider = {
			getChildren: async (element?: ITreeItem) => element ? childrenByHandle.get(element.handle) : roots
		};
		const container = mainWindow.document.body.appendChild($('.monaco-workbench'));
		disposables.add(toDisposable(() => container.remove()));

		cachedTreeView.setVisibility(true); // starts loading the tree
		cachedTreeView.show(container);
		cachedTreeView.layout(300, 300);
		await cachedTreeView.refresh(); // waits for the initial load, which caches every node's children, then refreshes from that cache

		assert.deepStrictEqual(
			[...container.querySelectorAll('.monaco-list-row')].map(row => row.getAttribute('aria-label')),
			['P1', 'folder', 'file1', 'P2', 'file2', 'P3', 'file3']
		);
	});

	test('issue #307350 - the indentation of leaves does not depend on whether a sibling or the parent has an icon', async () => {
		const renderAlignedRows = async (groupHasIcon: boolean) => {
			const childrenByHandle = new Map<string, ITreeItem[]>();
			const item = (handle: string, children?: ITreeItem[], withIcon = true): ITreeItem => {
				childrenByHandle.set(handle, children ?? []);
				return {
					handle,
					accessibilityInformation: { label: handle },
					themeIcon: withIcon ? { id: 'file' } : undefined,
					collapsibleState: children ? TreeItemCollapsibleState.Expanded : TreeItemCollapsibleState.None
				};
			};
			const roots = [item('project', [item('package.json'), item('group', [item('TODO.txt'), item('launch.json')], groupHasIcon), item('.gitignore')])];
			const iconTreeView = disposables.add(instantiationService.createInstance(TreeView, `iconTree${groupHasIcon}`, 'Test Title'));
			iconTreeView.dataProvider = {
				getChildren: async (element?: ITreeItem) => element ? childrenByHandle.get(element.handle) : roots
			};
			const container = mainWindow.document.body.appendChild($('.monaco-workbench'));
			disposables.add(toDisposable(() => container.remove()));
			iconTreeView.setVisibility(true);
			iconTreeView.show(container);
			iconTreeView.layout(300, 300);
			await iconTreeView.refresh();
			await timeout(0);
			return [...container.querySelectorAll('.monaco-list-row')]
				.filter(row => row.querySelector('.monaco-tl-row')?.classList.contains('align-icon-with-twisty'))
				.map(row => row.getAttribute('aria-label'));
		};

		assert.deepStrictEqual({
			groupWithIcon: await renderAlignedRows(true),
			groupWithoutIcon: await renderAlignedRows(false),
		}, {
			groupWithIcon: [],
			groupWithoutIcon: [],
		});
	});

	test('the leaves of a flat list give up the twistie space', async () => {
		const roots: ITreeItem[] = ['a', 'b'].map(handle => ({ handle, accessibilityInformation: { label: handle }, themeIcon: { id: 'file' }, collapsibleState: TreeItemCollapsibleState.None }));
		const flatTreeView = disposables.add(instantiationService.createInstance(TreeView, 'flatTree', 'Test Title'));
		flatTreeView.dataProvider = { getChildren: async (element?: ITreeItem) => element ? [] : roots };
		const container = mainWindow.document.body.appendChild($('.monaco-workbench'));
		disposables.add(toDisposable(() => container.remove()));
		flatTreeView.setVisibility(true);
		flatTreeView.show(container);
		flatTreeView.layout(300, 300);
		await flatTreeView.refresh();
		await timeout(0);

		assert.deepStrictEqual(
			[...container.querySelectorAll('.monaco-list-row')].map(row => row.querySelector('.monaco-tl-row')?.classList.contains('align-icon-with-twisty')),
			[true, true]
		);
	});


});

suite('TreeView checkboxes', function () {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('the whole checkbox of a collapsible item is clickable and does not toggle collapse', async () => {
		const instantiationService: TestInstantiationService = workbenchInstantiationService(undefined, disposables);
		const viewDescriptorService = disposables.add(instantiationService.createInstance(ViewDescriptorService));
		instantiationService.stub(IViewDescriptorService, viewDescriptorService);
		const treeView = disposables.add(instantiationService.createInstance(TreeView, 'testCheckboxTree', 'Test Title'));
		const folder: ITreeItem = { handle: 'folder', label: { label: 'folder' }, collapsibleState: TreeItemCollapsibleState.Expanded, checkbox: { isChecked: false } };
		const file: ITreeItem = { handle: 'file', parentHandle: 'folder', label: { label: 'file' }, collapsibleState: TreeItemCollapsibleState.None, checkbox: { isChecked: false } };
		treeView.dataProvider = {
			getChildren: async (element?: ITreeItem) => !element ? [folder] : element.handle === folder.handle ? [file] : []
		};

		const container = mainWindow.document.body.appendChild($('.monaco-workbench'));
		disposables.add(toDisposable(() => container.remove()));
		container.style.position = 'fixed';
		container.style.top = '0';
		container.style.left = '0';
		container.style.width = '300px';
		container.style.height = '200px';
		treeView.setVisibility(true);
		treeView.show(container);
		treeView.layout(200, 300);
		await treeView.refresh();
		await timeout(0);

		const row = container.querySelector<HTMLElement>('.monaco-list-row[data-index="0"]')!;
		const checkbox = row.querySelector<HTMLElement>('.custom-view-tree-node-item-checkbox')!;
		const bounds = checkbox.getBoundingClientRect();
		const centerX = bounds.left + bounds.width / 2;
		const centerY = bounds.top + bounds.height / 2;
		const points = {
			left: { x: bounds.left + 1, y: centerY },
			right: { x: bounds.right - 1, y: centerY },
			top: { x: centerX, y: bounds.top + 1 },
			bottom: { x: centerX, y: bounds.bottom - 1 },
		};
		const hitsCheckbox = Object.fromEntries(Object.entries(points).map(([edge, { x, y }]) => [edge, checkbox.contains(mainWindow.document.elementFromPoint(x, y))]));

		const leftEdge = mainWindow.document.elementFromPoint(points.left.x, points.left.y)!;
		leftEdge.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: points.left.x, clientY: points.left.y }));

		assert.deepStrictEqual({
			hitsCheckbox,
			checked: folder.checkbox?.isChecked,
			collapsed: treeView.isCollapsed(folder),
		}, {
			hitsCheckbox: { left: true, right: true, top: true, bottom: true },
			checked: true,
			collapsed: false,
		});
	});
});
