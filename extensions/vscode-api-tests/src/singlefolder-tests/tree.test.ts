/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';
import { asPromise, assertNoRpc, disposeAll, delay, DeferredPromise } from '../utils';

suite('vscode API - tree', () => {

	const disposables: vscode.Disposable[] = [];

	teardown(() => {
		disposeAll(disposables);
		disposables.length = 0;
		assertNoRpc();
	});

	test('TreeView - element already registered', async function () {
		this.timeout(60_000);

		type TreeElement = { readonly kind: 'leaf' };

		class QuickRefreshTreeDataProvider implements vscode.TreeDataProvider<TreeElement> {
			private readonly changeEmitter = new vscode.EventEmitter<TreeElement | undefined>();
			private readonly requestEmitter = new vscode.EventEmitter<number>();
			private readonly pendingRequests: DeferredPromise<TreeElement[]>[] = [];
			private readonly element: TreeElement = { kind: 'leaf' };

			readonly onDidChangeTreeData = this.changeEmitter.event;

			getChildren(element?: TreeElement): Thenable<TreeElement[]> {
				if (!element) {
					const deferred = new DeferredPromise<TreeElement[]>();
					this.pendingRequests.push(deferred);
					this.requestEmitter.fire(this.pendingRequests.length);
					return deferred.p;
				}
				return Promise.resolve([]);
			}

			getTreeItem(): vscode.TreeItem {
				const item = new vscode.TreeItem('duplicate', vscode.TreeItemCollapsibleState.None);
				item.id = 'dup';
				return item;
			}

			getParent(): TreeElement | undefined {
				return undefined;
			}

			async waitForRequestCount(count: number): Promise<void> {
				while (this.pendingRequests.length < count) {
					await asPromise(this.requestEmitter.event);
				}
			}

			async resolveNextRequest(): Promise<void> {
				const next = this.pendingRequests.shift();
				if (!next) {
					return;
				}
				await next.complete([this.element]);
			}

			dispose(): void {
				this.changeEmitter.dispose();
				this.requestEmitter.dispose();
				while (this.pendingRequests.length) {
					this.pendingRequests.shift()!.complete([]);
				}
			}

			getElement(): TreeElement {
				return this.element;
			}
		}

		const provider = new QuickRefreshTreeDataProvider();
		disposables.push(provider);

		const treeView = vscode.window.createTreeView('test.treeId', { treeDataProvider: provider });
		disposables.push(treeView);

		const revealFirst = (treeView.reveal(provider.getElement(), { expand: true })
			.then(() => ({ error: undefined as Error | undefined })) as Promise<{ error: Error | undefined }>)
			.catch(error => ({ error }));
		const revealSecond = (treeView.reveal(provider.getElement(), { expand: true })
			.then(() => ({ error: undefined as Error | undefined })) as Promise<{ error: Error | undefined }>)
			.catch(error => ({ error }));

		await provider.waitForRequestCount(2);

		await provider.resolveNextRequest();
		await delay(0);
		await provider.resolveNextRequest();

		const [firstResult, secondResult] = await Promise.all([revealFirst, revealSecond]);
		// Two concurrent root fetches race: the stale one gets invalidated and
		// its reveal fails with "Cannot resolve". The other succeeds.
		const errors = [firstResult.error, secondResult.error].filter((e): e is Error => !!e);
		assert.strictEqual(errors.length, 1, 'Exactly one reveal should fail from the stale fetch');
		assert.ok(/Cannot resolve tree item/.test(errors[0].message), `Expected "Cannot resolve" error but got: ${errors[0].message}`);
	});

	test('TreeView - element already registered after rapid root refresh', async function () {
		this.timeout(60_000);

		// This test reproduces a race condition where rapid concurrent getChildren calls
		// return different element object instances that have the same ID in their TreeItem,
		// causing "Element with id ... is already registered" error.
		//
		// The bug: When _addChildrenToClear(undefined) is called, it clears _childrenFetchTokens.
		// If two fetches are pending, both may reset the requestId counter to 1, so both think
		// they are the current request. When both try to register elements with the same ID
		// but different object instances, the error is thrown.

		type TreeElement = { readonly kind: 'leaf'; readonly instance: number };

		class RapidRefreshTreeDataProvider implements vscode.TreeDataProvider<TreeElement> {
			private readonly changeEmitter = new vscode.EventEmitter<TreeElement | undefined>();
			private readonly requestEmitter = new vscode.EventEmitter<number>();
			private readonly pendingRequests: DeferredPromise<TreeElement[]>[] = [];
			// Return different element instance each time
			private element1: TreeElement = { kind: 'leaf', instance: 1 };
			private element2: TreeElement = { kind: 'leaf', instance: 2 };

			readonly onDidChangeTreeData = this.changeEmitter.event;

			getChildren(element?: TreeElement): Thenable<TreeElement[]> {
				if (!element) {
					const deferred = new DeferredPromise<TreeElement[]>();
					this.pendingRequests.push(deferred);
					this.requestEmitter.fire(this.pendingRequests.length);
					return deferred.p;
				}
				return Promise.resolve([]);
			}

			getTreeItem(): vscode.TreeItem {
				// Both element instances return the same id
				const item = new vscode.TreeItem('test element', vscode.TreeItemCollapsibleState.None);
				item.id = 'same-id-each-time';
				return item;
			}

			getParent(): TreeElement | undefined {
				return undefined;
			}

			getElement1(): TreeElement {
				return this.element1;
			}

			getElement2(): TreeElement {
				return this.element2;
			}

			async waitForRequestCount(count: number): Promise<void> {
				while (this.pendingRequests.length < count) {
					await asPromise(this.requestEmitter.event);
				}
			}

			resolveRequestWithElement(index: number, element: TreeElement): void {
				const request = this.pendingRequests[index];
				if (request) {
					request.complete([element]);
				}
			}

			dispose(): void {
				this.changeEmitter.dispose();
				this.requestEmitter.dispose();
				while (this.pendingRequests.length) {
					this.pendingRequests.shift()!.complete([]);
				}
			}
		}

		const provider = new RapidRefreshTreeDataProvider();
		disposables.push(provider);

		const treeView = vscode.window.createTreeView('test.treeRapidRefresh', { treeDataProvider: provider });
		disposables.push(treeView);

		// Start two concurrent reveal operations - this should trigger two getChildren calls
		// Similar to the first test
		const firstReveal = (treeView.reveal(provider.getElement1(), { expand: true })
			.then(() => ({ error: undefined as Error | undefined })) as Promise<{ error: Error | undefined }>)
			.catch(error => ({ error }));

		const secondReveal = (treeView.reveal(provider.getElement2(), { expand: true })
			.then(() => ({ error: undefined as Error | undefined })) as Promise<{ error: Error | undefined }>)
			.catch(error => ({ error }));

		// Wait for both getChildren calls to be pending
		await provider.waitForRequestCount(2);

		// Resolve requests returning DIFFERENT element instances with SAME id
		// First request returns element1, second returns element2
		// Both elements have the same id 'same-id-each-time' in getTreeItem
		provider.resolveRequestWithElement(0, provider.getElement1());
		await delay(0);
		provider.resolveRequestWithElement(1, provider.getElement2());

		const [firstResult, secondResult] = await Promise.all([firstReveal, secondReveal]);
		const errors = [firstResult.error, secondResult.error].filter((e): e is Error => !!e);
		assert.strictEqual(errors.length, 1, 'Exactly one reveal should fail from the stale fetch');
		assert.ok(/Cannot resolve tree item/.test(errors[0].message), `Expected "Cannot resolve" error but got: ${errors[0].message}`);
	});

	test('TreeView - element already registered during switch and update', async function () {
		this.timeout(60_000);

		// This test reproduces a race condition where the tree is being "switched to"
		// (via reveal, which triggers getChildren) while simultaneously the tree data
		// is being updated with a new element being added. Both operations trigger
		// concurrent getChildren calls. The first resolves with the old set of elements,
		// the second resolves with a new set that includes a new element. If both try
		// to register elements with the same ID, the error is thrown.

		type TreeElement = { readonly kind: 'leaf'; readonly instance: number };

		class SwitchAndUpdateTreeDataProvider implements vscode.TreeDataProvider<TreeElement> {
			private readonly changeEmitter = new vscode.EventEmitter<TreeElement | undefined>();
			private readonly requestEmitter = new vscode.EventEmitter<number>();
			private readonly pendingRequests: DeferredPromise<TreeElement[]>[] = [];
			private readonly existingOld: TreeElement = { kind: 'leaf', instance: 1 };
			private readonly existingNew: TreeElement = { kind: 'leaf', instance: 2 };
			private readonly addedElement: TreeElement = { kind: 'leaf', instance: 3 };

			readonly onDidChangeTreeData = this.changeEmitter.event;

			getChildren(element?: TreeElement): Thenable<TreeElement[]> {
				if (!element) {
					const deferred = new DeferredPromise<TreeElement[]>();
					this.pendingRequests.push(deferred);
					this.requestEmitter.fire(this.pendingRequests.length);
					return deferred.p;
				}
				return Promise.resolve([]);
			}

			getTreeItem(element: TreeElement): vscode.TreeItem {
				if (element === this.addedElement) {
					const item = new vscode.TreeItem('added', vscode.TreeItemCollapsibleState.None);
					item.id = 'added-elem';
					return item;
				}
				const item = new vscode.TreeItem('existing', vscode.TreeItemCollapsibleState.None);
				item.id = 'existing-elem';
				return item;
			}

			getParent(): TreeElement | undefined {
				return undefined;
			}

			async waitForRequestCount(count: number): Promise<void> {
				while (this.pendingRequests.length < count) {
					await asPromise(this.requestEmitter.event);
				}
			}

			resolveRequestAt(index: number, elements: TreeElement[]): void {
				const request = this.pendingRequests[index];
				if (request) {
					request.complete(elements);
				}
			}

			getExistingOld(): TreeElement { return this.existingOld; }
			getExistingNew(): TreeElement { return this.existingNew; }
			getAddedElement(): TreeElement { return this.addedElement; }

			dispose(): void {
				this.changeEmitter.dispose();
				this.requestEmitter.dispose();
				while (this.pendingRequests.length) {
					this.pendingRequests.shift()!.complete([]);
				}
			}
		}

		const provider = new SwitchAndUpdateTreeDataProvider();
		disposables.push(provider);

		const treeView = vscode.window.createTreeView('test.treeSwitchUpdate', { treeDataProvider: provider });
		disposables.push(treeView);

		// Two concurrent reveals simulate the tree being "switched to" while also
		// being updated: both trigger getChildren calls on the ext host directly.
		const revealFirst = (treeView.reveal(provider.getExistingOld(), { expand: true })
			.then(() => ({ error: undefined as Error | undefined })) as Promise<{ error: Error | undefined }>)
			.catch(error => ({ error }));
		const revealSecond = (treeView.reveal(provider.getExistingNew(), { expand: true })
			.then(() => ({ error: undefined as Error | undefined })) as Promise<{ error: Error | undefined }>)
			.catch(error => ({ error }));

		// Wait for both getChildren calls to be pending
		await provider.waitForRequestCount(2);

		// Resolve first request with old data (just the existing element, old instance)
		provider.resolveRequestAt(0, [provider.getExistingOld()]);
		await delay(0);

		// Resolve second request with new data: different instance of existing + added element
		provider.resolveRequestAt(1, [provider.getExistingNew(), provider.getAddedElement()]);

		const [firstResult, secondResult] = await Promise.all([revealFirst, revealSecond]);
		const errors = [firstResult.error, secondResult.error].filter((e): e is Error => !!e);
		assert.strictEqual(errors.length, 1, 'Exactly one reveal should fail from the stale fetch');
		assert.ok(/Cannot resolve tree item/.test(errors[0].message), `Expected "Cannot resolve" error but got: ${errors[0].message}`);
	});

	test('TreeView - element already registered after refresh', async function () {
		this.timeout(60_000);

		type ParentElement = { readonly kind: 'parent' };
		type ChildElement = { readonly kind: 'leaf'; readonly version: number };
		type TreeElement = ParentElement | ChildElement;

		class ParentRefreshTreeDataProvider implements vscode.TreeDataProvider<TreeElement> {
			private readonly changeEmitter = new vscode.EventEmitter<TreeElement | undefined>();
			private readonly rootRequestEmitter = new vscode.EventEmitter<number>();
			private readonly childRequestEmitter = new vscode.EventEmitter<number>();
			private readonly rootRequests: DeferredPromise<TreeElement[]>[] = [];
			private readonly childRequests: DeferredPromise<TreeElement[]>[] = [];
			private readonly parentElement: ParentElement = { kind: 'parent' };
			private childVersion = 0;
			private currentChild: ChildElement = { kind: 'leaf', version: 0 };

			readonly onDidChangeTreeData = this.changeEmitter.event;

			getChildren(element?: TreeElement): Thenable<TreeElement[]> {
				if (!element) {
					const deferred = new DeferredPromise<TreeElement[]>();
					this.rootRequests.push(deferred);
					this.rootRequestEmitter.fire(this.rootRequests.length);
					return deferred.p;
				}
				if (element.kind === 'parent') {
					const deferred = new DeferredPromise<TreeElement[]>();
					this.childRequests.push(deferred);
					this.childRequestEmitter.fire(this.childRequests.length);
					return deferred.p;
				}
				return Promise.resolve([]);
			}

			getTreeItem(element: TreeElement): vscode.TreeItem {
				if (element.kind === 'parent') {
					const item = new vscode.TreeItem('parent', vscode.TreeItemCollapsibleState.Collapsed);
					item.id = 'parent';
					return item;
				}
				const item = new vscode.TreeItem('duplicate', vscode.TreeItemCollapsibleState.None);
				item.id = 'dup';
				return item;
			}

			getParent(element: TreeElement): TreeElement | undefined {
				if (element.kind === 'leaf') {
					return this.parentElement;
				}
				return undefined;
			}

			getCurrentChild(): ChildElement {
				return this.currentChild;
			}

			replaceChild(): ChildElement {
				this.childVersion++;
				this.currentChild = { kind: 'leaf', version: this.childVersion };
				return this.currentChild;
			}

			async waitForRootRequestCount(count: number): Promise<void> {
				while (this.rootRequests.length < count) {
					await asPromise(this.rootRequestEmitter.event);
				}
			}

			async waitForChildRequestCount(count: number): Promise<void> {
				while (this.childRequests.length < count) {
					await asPromise(this.childRequestEmitter.event);
				}
			}

			async resolveNextRootRequest(elements?: TreeElement[]): Promise<void> {
				const next = this.rootRequests.shift();
				if (!next) {
					return;
				}
				await next.complete(elements ?? [this.parentElement]);
			}

			async resolveChildRequestAt(index: number, elements?: TreeElement[]): Promise<void> {
				const request = this.childRequests[index];
				if (!request) {
					return;
				}
				this.childRequests.splice(index, 1);
				await request.complete(elements ?? [this.currentChild]);
			}

			dispose(): void {
				this.changeEmitter.dispose();
				this.rootRequestEmitter.dispose();
				this.childRequestEmitter.dispose();
				while (this.rootRequests.length) {
					this.rootRequests.shift()!.complete([]);
				}
				while (this.childRequests.length) {
					this.childRequests.shift()!.complete([]);
				}
			}
		}

		const provider = new ParentRefreshTreeDataProvider();
		disposables.push(provider);

		const treeView = vscode.window.createTreeView('test.treeRefresh', { treeDataProvider: provider });
		disposables.push(treeView);

		const initialChild = provider.getCurrentChild();
		const firstReveal = (treeView.reveal(initialChild, { expand: true })
			.then(() => ({ error: undefined as Error | undefined })) as Promise<{ error: Error | undefined }>)
			.catch(error => ({ error }));

		await provider.waitForRootRequestCount(1);
		await provider.resolveNextRootRequest();

		await provider.waitForChildRequestCount(1);
		const staleChild = provider.getCurrentChild();
		const refreshedChild = provider.replaceChild();
		const secondReveal = (treeView.reveal(refreshedChild, { expand: true })
			.then(() => ({ error: undefined as Error | undefined })) as Promise<{ error: Error | undefined }>)
			.catch(error => ({ error }));

		await provider.waitForChildRequestCount(2);

		await provider.resolveChildRequestAt(1, [refreshedChild]);
		await delay(0);
		await provider.resolveChildRequestAt(0, [staleChild]);

		const [firstResult, secondResult] = await Promise.all([firstReveal, secondReveal]);
		assert.strictEqual(firstResult.error, undefined, `First reveal should not fail: ${firstResult.error?.message}`);
		assert.strictEqual(secondResult.error, undefined, `Second reveal should not fail: ${secondResult.error?.message}`);
	});

	test('TreeView - reveals an element nested thousands of levels deep (#233056)', async function () {
		// Loading the children of each level takes a round trip, so this takes a while
		this.timeout(240_000);

		// Every element is expanded, so the view loads and renders the whole chain at once, which used to overflow the
		// call stack, so the reveal never completed
		const depth = 4000;
		type TreeElement = { readonly level: number };
		const elements: TreeElement[] = Array.from({ length: depth }, (_, level) => ({ level }));
		const provider: vscode.TreeDataProvider<TreeElement> = {
			getChildren: element => {
				const child = elements[element ? element.level + 1 : 0];
				return child ? [child] : [];
			},
			getTreeItem: element => {
				const item = new vscode.TreeItem(`level ${element.level}`, element.level < depth - 1 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
				item.id = `${element.level}`;
				return item;
			},
			getParent: element => elements[element.level - 1],
		};

		// A view that shows only during this test, unlike the others, which never show, so that the workbench creates and
		// renders its tree
		await vscode.commands.executeCommand('setContext', 'test.treeDeepNesting.visible', true);
		disposables.push(new vscode.Disposable(() => vscode.commands.executeCommand('setContext', 'test.treeDeepNesting.visible', false)));
		const treeView = vscode.window.createTreeView('test.treeDeepNesting', { treeDataProvider: provider });
		disposables.push(treeView);

		const deepest = elements[depth - 1];
		// Without taking the focus from the editors, which later tests rely on
		await treeView.reveal(deepest, { select: true, focus: false });
		if (treeView.selection[0] !== deepest) {
			await asPromise(treeView.onDidChangeSelection);
		}

		assert.deepStrictEqual({ visible: treeView.visible, selection: treeView.selection }, { visible: true, selection: [deepest] });
	});
});
