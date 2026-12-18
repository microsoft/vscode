/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { Emitter, Event } from '../../../../base/common/event.js';
import { ExtHostTreeViews } from '../../common/extHostTreeViews.js';
import { ExtHostCommands } from '../../common/extHostCommands.js';
import { MainThreadTreeViewsShape, MainContext, MainThreadCommandsShape, TreeChildrenGroupDto } from '../../common/extHost.protocol.js';
import { TreeDataProvider, TreeItem, DataTransfer as ApiDataTransfer, DataTransferItem as ApiDataTransferItem, TreeDragAndDropController } from 'vscode';
import { TestRPCProtocol } from '../common/testRPCProtocol.js';
import { mock } from '../../../../base/test/common/mock.js';
import { TreeItemCollapsibleState, ITreeItem, IRevealOptions, TreeCommand } from '../../../common/views.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { nullExtensionDescription as extensionsDescription } from '../../../services/extensions/common/extensions.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { IExtHostTelemetry } from '../../common/extHostTelemetry.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { TreeViewsDnDService } from '../../../../editor/common/services/treeViewsDnd.js';
import { DataTransferItem } from '../../common/extHostTypes.js';
import { hasKey } from '../../../../base/common/types.js';
import { CancellationError } from '../../../../base/common/errors.js';

function unBatchChildren(result: TreeChildrenGroupDto[] | undefined): readonly ITreeItem[] | undefined {
	if (!result || result.length === 0) {
		return undefined;
	}
	if (result.length > 1) {
		throw new Error('Unexpected result length, all tests are unbatched.');
	}
	const group = result[0];
	if (hasKey(group, { message: true })) {
		throw new Error(group.message);
	}
	return group.slice(1) as readonly ITreeItem[];
}

function batchHandles(result: TreeChildrenGroupDto[] | undefined) {
	return result?.map(group => hasKey(group, { message: true }) ? group : group.map(child => typeof child === 'number' ? child : child.handle));
}

suite('ExtHostTreeView', function () {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class RecordingShape extends mock<MainThreadTreeViewsShape>() {

		onRefresh = new Emitter<{ [treeItemHandle: string]: ITreeItem }>();

		override async $registerTreeViewDataProvider(treeViewId: string): Promise<void> {
		}

		override $refresh(viewId: string, itemsToRefresh: { [treeItemHandle: string]: ITreeItem }): Promise<void> {
			return Promise.resolve(null).then(() => {
				this.onRefresh.fire(itemsToRefresh);
			});
		}

		override $reveal(treeViewId: string, itemInfo: { item: ITreeItem; parentChain: ITreeItem[] } | undefined, options: IRevealOptions): Promise<void> {
			return Promise.resolve();
		}

		override $disposeTree(treeViewId: string): Promise<void> {
			return Promise.resolve();
		}

	}

	let testObject: ExtHostTreeViews;
	let extHostCommands: ExtHostCommands;
	let target: RecordingShape;
	let onDidChangeTreeNode: Emitter<{ key: string } | undefined>;
	let onDidChangeTreeNodeWithId: Emitter<{ key: string }>;
	let tree: { [key: string]: any };
	let labels: { [key: string]: string };
	let nodes: { [key: string]: { key: string } };

	setup(() => {
		tree = {
			'a': {
				'aa': {},
				'ab': {}
			},
			'b': {
				'ba': {},
				'bb': {}
			}
		};

		labels = {};
		nodes = {};

		const rpcProtocol = new TestRPCProtocol();

		rpcProtocol.set(MainContext.MainThreadCommands, new class extends mock<MainThreadCommandsShape>() {
			override $registerCommand() { }
		});
		target = new RecordingShape();
		extHostCommands = new ExtHostCommands(
			rpcProtocol,
			new NullLogService(),
			new class extends mock<IExtHostTelemetry>() {
				override onExtensionError(): boolean {
					return true;
				}
			}
		);
		testObject = store.add(new ExtHostTreeViews(target, extHostCommands, new NullLogService()));
		onDidChangeTreeNode = new Emitter<{ key: string } | undefined>();
		onDidChangeTreeNodeWithId = new Emitter<{ key: string }>();
		testObject.createTreeView('testNodeTreeProvider', { treeDataProvider: aNodeTreeDataProvider() }, extensionsDescription);
		testObject.createTreeView('testNodeWithIdTreeProvider', { treeDataProvider: aNodeWithIdTreeDataProvider() }, extensionsDescription);
		testObject.createTreeView('testNodeWithHighlightsTreeProvider', { treeDataProvider: aNodeWithHighlightedLabelTreeDataProvider() }, extensionsDescription);

		return loadCompleteTree('testNodeTreeProvider');
	});

	async function prepareDragTransfer(handleDrag: TreeDragAndDropController<{ key: string }>['handleDrag'], handleDrop?: TreeDragAndDropController<{ key: string }>['handleDrop']) {
		store.add(testObject.createTreeView('dragTransferTree', {
			treeDataProvider: aNodeTreeDataProvider(),
			dragAndDropController: { dragMimeTypes: ['text/plain'], dropMimeTypes: ['text/plain'], handleDrag, handleDrop }
		}, extensionsDescription));
		const children = unBatchChildren(await testObject.$getChildren('dragTransferTree'));
		assert.ok(children?.length);
		const service: TreeViewsDnDService<ApiDataTransfer> = Reflect.get(testObject, '_treeDragAndDropService');
		const operations: Map<string, Promise<ApiDataTransfer | undefined>> = Reflect.get(service, '_dragOperations');
		return { handle: children[0].handle, operations };
	}

	test('drag transfer remains available until it is consumed', async () => {
		const state = await prepareDragTransfer((_items, transfer) => transfer.set('text/plain', new DataTransferItem('Owned transfer')));
		const result = await testObject.$handleDrag('dragTransferTree', [state.handle], 'active-drag', CancellationToken.None);
		assert.deepStrictEqual({ operations: state.operations.size, text: result?.items[0][1].asString }, { operations: 1, text: 'Owned transfer' });
	});

	test('drag transfer is released when canceled before provider completion', async () => {
		const pending = new DeferredPromise<void>();
		const state = await prepareDragTransfer(async (_items, transfer) => {
			transfer.set('text/plain', new DataTransferItem('Owned transfer'));
			await pending.p;
		});
		const cancellation = store.add(new CancellationTokenSource());
		const creation = testObject.$handleDrag('dragTransferTree', [state.handle], 'canceled-drag', cancellation.token);
		cancellation.cancel();
		await pending.complete();
		const result = await creation;
		assert.deepStrictEqual({ operations: state.operations.size, result }, { operations: 0, result: undefined });
	});

	test('drag transfer is released when the provider rejects', async () => {
		const state = await prepareDragTransfer(async () => { throw new Error('Expected drag provider failure'); });
		await assert.rejects(testObject.$handleDrag('dragTransferTree', [state.handle], 'failed-drag', CancellationToken.None), /Expected drag provider failure/);
		assert.strictEqual(state.operations.size, 0);
	});

	test('drag transfer release retires completed data without touching a live operation', async () => {
		const state = await prepareDragTransfer((_items, transfer) => transfer.set('text/plain', new DataTransferItem('Owned transfer')));
		await testObject.$handleDrag('dragTransferTree', [state.handle], 'retired-drag', CancellationToken.None);
		await testObject.$handleDrag('dragTransferTree', [state.handle], 'live-drag', CancellationToken.None);
		const live = state.operations.get('live-drag');
		testObject.$releaseDragOperation('retired-drag');
		testObject.$releaseDragOperation('retired-drag');
		testObject.$releaseDragOperation('unknown-drag');
		assert.deepStrictEqual({ keys: [...state.operations.keys()], sameLive: state.operations.get('live-drag') === live }, { keys: ['live-drag'], sameLive: true });
	});

	test('drag transfer release does not restore data after late provider completion', async () => {
		const pending = new DeferredPromise<void>();
		const state = await prepareDragTransfer(async (_items, transfer) => {
			transfer.set('text/plain', new DataTransferItem('Owned transfer'));
			await pending.p;
		});
		const creation = testObject.$handleDrag('dragTransferTree', [state.handle], 'retired-drag', CancellationToken.None);
		testObject.$releaseDragOperation('retired-drag');
		assert.strictEqual(state.operations.size, 0);
		await pending.complete();
		await creation;
		assert.strictEqual(state.operations.size, 0);
	});

	test('drag transfer release does not accumulate over repeated completed cancellations', async () => {
		const state = await prepareDragTransfer((_items, transfer) => transfer.set('text/plain', new DataTransferItem('Owned transfer')));
		for (let index = 0; index < 37; index++) {
			const uuid = `retired-drag-${index}`;
			await testObject.$handleDrag('dragTransferTree', [state.handle], uuid, CancellationToken.None);
			testObject.$releaseDragOperation(uuid);
		}
		assert.strictEqual(state.operations.size, 0);
	});

	test('drag transfer consumption preserves original item identity for a successful drop', async () => {
		const original = new DataTransferItem({ label: 'Owned transfer' });
		let dropped: ApiDataTransferItem | undefined;
		const state = await prepareDragTransfer((_items, transfer) => transfer.set('text/plain', original), async (_target, transfer) => {
			dropped = transfer.get('text/plain');
		});
		await testObject.$handleDrag('dragTransferTree', [state.handle], 'successful-drag', CancellationToken.None);
		await testObject.$handleDrop('dragTransferTree', 0, { items: [] }, undefined, CancellationToken.None, 'successful-drag', 'dragTransferTree', [state.handle]);
		assert.deepStrictEqual({ operations: state.operations.size, originalItem: dropped === original }, { operations: 0, originalItem: true });
	});

	test('construct node tree', () => {
		return testObject.$getChildren('testNodeTreeProvider')
			.then(elements => {
				const actuals = unBatchChildren(elements)?.map(e => e.handle);
				assert.deepStrictEqual(actuals, ['0/0:a', '0/0:b']);
				return Promise.all([
					testObject.$getChildren('testNodeTreeProvider', ['0/0:a'])
						.then(children => {
							const actuals = unBatchChildren(children)?.map(e => e.handle);
							assert.deepStrictEqual(actuals, ['0/0:a/0:aa', '0/0:a/0:ab']);
							return Promise.all([
								testObject.$getChildren('testNodeTreeProvider', ['0/0:a/0:aa']).then(children => assert.strictEqual(unBatchChildren(children)?.length, 0)),
								testObject.$getChildren('testNodeTreeProvider', ['0/0:a/0:ab']).then(children => assert.strictEqual(unBatchChildren(children)?.length, 0))
							]);
						}),
					testObject.$getChildren('testNodeTreeProvider', ['0/0:b'])
						.then(children => {
							const actuals = unBatchChildren(children)?.map(e => e.handle);
							assert.deepStrictEqual(actuals, ['0/0:b/0:ba', '0/0:b/0:bb']);
							return Promise.all([
								testObject.$getChildren('testNodeTreeProvider', ['0/0:b/0:ba']).then(children => assert.strictEqual(unBatchChildren(children)?.length, 0)),
								testObject.$getChildren('testNodeTreeProvider', ['0/0:b/0:bb']).then(children => assert.strictEqual(unBatchChildren(children)?.length, 0))
							]);
						})
				]);
			});
	});

	test('construct id tree', () => {
		return testObject.$getChildren('testNodeWithIdTreeProvider')
			.then(elements => {
				const actuals = unBatchChildren(elements)?.map(e => e.handle);
				assert.deepStrictEqual(actuals, ['1/a', '1/b']);
				return Promise.all([
					testObject.$getChildren('testNodeWithIdTreeProvider', ['1/a'])
						.then(children => {
							const actuals = unBatchChildren(children)?.map(e => e.handle);
							assert.deepStrictEqual(actuals, ['1/aa', '1/ab']);
							return Promise.all([
								testObject.$getChildren('testNodeWithIdTreeProvider', ['1/aa']).then(children => assert.strictEqual(unBatchChildren(children)?.length, 0)),
								testObject.$getChildren('testNodeWithIdTreeProvider', ['1/ab']).then(children => assert.strictEqual(unBatchChildren(children)?.length, 0))
							]);
						}),
					testObject.$getChildren('testNodeWithIdTreeProvider', ['1/b'])
						.then(children => {
							const actuals = unBatchChildren(children)?.map(e => e.handle);
							assert.deepStrictEqual(actuals, ['1/ba', '1/bb']);
							return Promise.all([
								testObject.$getChildren('testNodeWithIdTreeProvider', ['1/ba']).then(children => assert.strictEqual(unBatchChildren(children)?.length, 0)),
								testObject.$getChildren('testNodeWithIdTreeProvider', ['1/bb']).then(children => assert.strictEqual(unBatchChildren(children)?.length, 0))
							]);
						})
				]);
			});
	});

	test('construct highlights tree', () => {
		return testObject.$getChildren('testNodeWithHighlightsTreeProvider')
			.then(elements => {
				assert.deepStrictEqual(removeUnsetKeys(unBatchChildren(elements)), [{
					handle: '1/a',
					label: { label: 'a', highlights: [[0, 2], [3, 5]] },
					collapsibleState: TreeItemCollapsibleState.Collapsed
				}, {
					handle: '1/b',
					label: { label: 'b', highlights: [[0, 2], [3, 5]] },
					collapsibleState: TreeItemCollapsibleState.Collapsed
				}]);
				return Promise.all([
					testObject.$getChildren('testNodeWithHighlightsTreeProvider', ['1/a'])
						.then(children => {
							assert.deepStrictEqual(removeUnsetKeys(unBatchChildren(children)), [{
								handle: '1/aa',
								parentHandle: '1/a',
								label: { label: 'aa', highlights: [[0, 2], [3, 5]] },
								collapsibleState: TreeItemCollapsibleState.None
							}, {
								handle: '1/ab',
								parentHandle: '1/a',
								label: { label: 'ab', highlights: [[0, 2], [3, 5]] },
								collapsibleState: TreeItemCollapsibleState.None
							}]);
						}),
					testObject.$getChildren('testNodeWithHighlightsTreeProvider', ['1/b'])
						.then(children => {
							assert.deepStrictEqual(removeUnsetKeys(unBatchChildren(children)), [{
								handle: '1/ba',
								parentHandle: '1/b',
								label: { label: 'ba', highlights: [[0, 2], [3, 5]] },
								collapsibleState: TreeItemCollapsibleState.None
							}, {
								handle: '1/bb',
								parentHandle: '1/b',
								label: { label: 'bb', highlights: [[0, 2], [3, 5]] },
								collapsibleState: TreeItemCollapsibleState.None
							}]);
						})
				]);
			});
	});

	test('duplicate id across siblings is handled gracefully', (done) => {
		tree['a'] = {
			'aa': {},
		};
		tree['b'] = {
			'aa': {},
			'ba': {}
		};
		store.add(target.onRefresh.event(() => {
			testObject.$getChildren('testNodeWithIdTreeProvider')
				.then(elements => {
					const actuals = unBatchChildren(elements)?.map(e => e.handle);
					assert.deepStrictEqual(actuals, ['1/a', '1/b']);
					return testObject.$getChildren('testNodeWithIdTreeProvider', ['1/a'])
						.then(() => testObject.$getChildren('testNodeWithIdTreeProvider', ['1/b']))
						.then(elements => {
							// Children of 'b' should include both 'aa' and 'ba'
							const children = unBatchChildren(elements)?.map(e => e.handle);
							assert.deepStrictEqual(children, ['1/aa', '1/ba']);
							done();
						});
				}).catch(done);
		}));
		onDidChangeTreeNode.fire(undefined);
	});

	test('different element instances with same id are replaced gracefully', async () => {
		// Simulates the race condition: two concurrent getChildren calls return
		// different element objects that map to the same tree item ID. The second
		// call should replace the first's registration without error.
		let callCount = 0;
		const element1 = { key: 'x' };
		const element2 = { key: 'x' };

		const treeView = testObject.createTreeView('testRaceProvider', {
			treeDataProvider: {
				getChildren: (): { key: string }[] => {
					callCount++;
					// Return a different object instance each time
					return callCount === 1 ? [element1] : [element2];
				},
				getTreeItem: (element: { key: string }): TreeItem => {
					return { label: { label: element.key }, id: 'same-id', collapsibleState: TreeItemCollapsibleState.None };
				},
				onDidChangeTreeData: onDidChangeTreeNode.event,
			}
		}, extensionsDescription);

		store.add(treeView);

		// First fetch — registers element1 with id 'same-id'
		const first = await testObject.$getChildren('testRaceProvider');
		const firstChildren = unBatchChildren(first);
		assert.strictEqual(firstChildren?.length, 1);
		assert.strictEqual(firstChildren![0].handle, '1/same-id');

		// Second fetch — different element instance, same id. Should not throw.
		const second = await testObject.$getChildren('testRaceProvider');
		const secondChildren = unBatchChildren(second);
		assert.strictEqual(secondChildren?.length, 1);
		assert.strictEqual(secondChildren![0].handle, '1/same-id');
	});

	// A reveal issued while a debounced root refresh is pending must still land
	// on the main thread once the refresh completes — the refresh disposes the
	// cancellation source the reveal could otherwise observe, but reveal only
	// snapshots that source after _refreshPromise resolves so it captures the
	// fresh, post-refresh source rather than the just-disposed one.
	test('reveal issued after a root change still calls $reveal (#192055)', async () => {
		return runWithFakedTimers({}, async () => {
			const revealSpy = sinon.spy(target, '$reveal');
			const treeView = testObject.createTreeView('revealAfterChange', { treeDataProvider: aCompleteNodeTreeDataProvider() }, extensionsDescription);
			store.add(treeView);
			await loadCompleteTree('revealAfterChange');

			// Fire root change — the debounced refresh runs during the reveal await below.
			onDidChangeTreeNode.fire(undefined);

			// Reveal awaits _refreshPromise, lets the refresh run, then captures the
			// (uncancelled) cancellation source and proceeds to call $reveal.
			await treeView.reveal({ key: 'aa' });

			assert.ok(revealSpy.calledOnce, '$reveal should have been called');
			const itemArg = revealSpy.args[0][1]!.item;
			assert.strictEqual(itemArg.handle, '0/0:a/0:aa');
		});
	});

	// Clearing a subtree must invalidate fetch tokens for the parent AND every
	// descendant — otherwise a stale in-flight fetch keyed on a descendant
	// passes its token check after a subtree refresh and registers into the
	// now-replaced subtree, surfacing as a duplicate-id error on the main
	// thread. The visible bug requires async race timing that's hard to
	// reproduce deterministically, but the invariant is local and directly
	// checkable: _addChildrenToClear(parent) clears tokens for parent and its
	// descendants while preserving tokens of siblings.
	test('subtree clear invalidates fetch tokens for parent and descendants (#192055)', async () => {
		const treeView = testObject.createTreeView('bumpTokens', { treeDataProvider: aCompleteNodeTreeDataProvider() }, extensionsDescription);
		store.add(treeView);
		// Explicitly load each level — loadCompleteTree fires off child fetches but
		// doesn't Promise.all them, so descendants may not be cached when it returns.
		await testObject.$getChildren('bumpTokens');
		await testObject.$getChildren('bumpTokens', ['0/0:a']);
		await testObject.$getChildren('bumpTokens', ['0/0:b']);

		const ext = (testObject as unknown as { _treeViews: Map<string, any> })._treeViews.get('bumpTokens');
		const tokens: Map<unknown, number> = ext._childrenFetchTokens;
		const elements: Map<string, unknown> = ext._elements;

		const aElement = elements.get('0/0:a');
		const aaElement = elements.get('0/0:a/0:aa');
		const abElement = elements.get('0/0:a/0:ab');
		const bElement = elements.get('0/0:b');
		assert.ok(aElement && aaElement && abElement && bElement, 'tree should be fully loaded');

		tokens.set(aElement, 100);
		tokens.set(aaElement, 200);
		tokens.set(abElement, 300);
		tokens.set(bElement, 400);

		ext._addChildrenToClear(aElement);

		assert.strictEqual(tokens.get(aElement), undefined, '\'a\' token must be cleared');
		assert.strictEqual(tokens.get(aaElement), undefined, '\'aa\' token must be cleared');
		assert.strictEqual(tokens.get(abElement), undefined, '\'ab\' token must be cleared');
		assert.strictEqual(tokens.get(bElement), 400, '\'b\' (sibling) token must be untouched');
	});

	// A getChildren in flight when its parent's subtree is refreshed must bail
	// at its post-await token check and not register stale items into the
	// replaced subtree. End-to-end version of the invariant exercised by the
	// preceding unit test.
	test('stale getChildren bails after subtree refresh invalidates its token (#192055)', async () => {
		return runWithFakedTimers({}, async () => {
			const fetchGate = new DeferredPromise<void>();
			let aFetchSeen = false;
			const provider: TreeDataProvider<{ key: string }> = {
				getChildren: async (element?: { key: string }): Promise<{ key: string }[]> => {
					if (element?.key === 'a' && !aFetchSeen) {
						aFetchSeen = true;
						await fetchGate.p;
					}
					return getChildren(element ? element.key : undefined).map(getNode);
				},
				getTreeItem: (element: { key: string }): TreeItem => getTreeItem(element.key),
				onDidChangeTreeData: onDidChangeTreeNode.event,
			};
			const treeView = testObject.createTreeView('staleFetch', { treeDataProvider: provider }, extensionsDescription);
			store.add(treeView);

			// Prime root only — leave 'a's children unloaded so the in-flight fetch
			// below misses the cache and runs through _fetchChildrenNodes.
			await testObject.$getChildren('staleFetch');

			// Start an in-flight fetch of 'a's children. _fetchChildrenNodes sets a
			// token on aElement, then awaits dataProvider.getChildren which gates here.
			const inFlight = testObject.$getChildren('staleFetch', ['0/0:a']);
			await Promise.resolve(); // let the fetch advance into the gated getChildren

			// Wait for the subtree refresh of 'a' to fully run (which deletes
			// aElement's token) before releasing the gate, so the stale fetch
			// observes the token mismatch deterministically.
			const refreshDone = new Promise<void>((resolve) => {
				const sub = target.onRefresh.event(() => { sub.dispose(); resolve(); });
				store.add(sub);
			});
			onDidChangeTreeNode.fire(getNode('a'));
			await refreshDone;

			// Releasing the gate resumes the stale fetch. Its token has been deleted
			// by _addChildrenToClear, so the post-await check fails,
			// _fetchChildrenNodes returns undefined, and $getChildren skips the
			// missing entry — yielding an empty result rather than re-registering
			// children into the replaced subtree.
			fetchGate.complete();
			const result = await inFlight;
			assert.deepStrictEqual(result, [], 'stale in-flight fetch must bail; $getChildren result must be empty');
		});
	});

	test('refresh root', function (done) {
		store.add(target.onRefresh.event(actuals => {
			assert.strictEqual(undefined, actuals);
			done();
		}));
		onDidChangeTreeNode.fire(undefined);
	});

	test('refresh a parent node', () => {
		return new Promise((c, e) => {
			store.add(target.onRefresh.event(actuals => {
				assert.deepStrictEqual(['0/0:b'], Object.keys(actuals));
				assert.deepStrictEqual(removeUnsetKeys(actuals['0/0:b']), {
					handle: '0/0:b',
					label: { label: 'b' },
					collapsibleState: TreeItemCollapsibleState.Collapsed
				});
				c(undefined);
			}));
			onDidChangeTreeNode.fire(getNode('b'));
		});
	});

	test('refresh a leaf node', function (done) {
		store.add(target.onRefresh.event(actuals => {
			assert.deepStrictEqual(['0/0:b/0:bb'], Object.keys(actuals));
			assert.deepStrictEqual(removeUnsetKeys(actuals['0/0:b/0:bb']), {
				handle: '0/0:b/0:bb',
				parentHandle: '0/0:b',
				label: { label: 'bb' },
				collapsibleState: TreeItemCollapsibleState.None
			});
			done();
		}));
		onDidChangeTreeNode.fire(getNode('bb'));
	});

	async function runWithEventMerging(action: (resolve: () => void) => void) {
		await runWithFakedTimers({}, async () => {
			await new Promise<void>((resolve) => {
				let subscription: IDisposable | undefined = undefined;
				subscription = target.onRefresh.event(() => {
					subscription!.dispose();
					resolve();
				});
				onDidChangeTreeNode.fire(getNode('b'));
			});
			await new Promise<void>(action);
		});
	}

	test('refresh parent and child node trigger refresh only on parent - scenario 1', async () => {
		return runWithEventMerging((resolve) => {
			store.add(target.onRefresh.event(actuals => {
				assert.deepStrictEqual(['0/0:b', '0/0:a/0:aa'], Object.keys(actuals));
				assert.deepStrictEqual(removeUnsetKeys(actuals['0/0:b']), {
					handle: '0/0:b',
					label: { label: 'b' },
					collapsibleState: TreeItemCollapsibleState.Collapsed
				});
				assert.deepStrictEqual(removeUnsetKeys(actuals['0/0:a/0:aa']), {
					handle: '0/0:a/0:aa',
					parentHandle: '0/0:a',
					label: { label: 'aa' },
					collapsibleState: TreeItemCollapsibleState.None
				});
				resolve();
			}));
			onDidChangeTreeNode.fire(getNode('b'));
			onDidChangeTreeNode.fire(getNode('aa'));
			onDidChangeTreeNode.fire(getNode('bb'));
		});
	});

	test('refresh parent and child node trigger refresh only on parent - scenario 2', async () => {
		return runWithEventMerging((resolve) => {
			store.add(target.onRefresh.event(actuals => {
				assert.deepStrictEqual(['0/0:a/0:aa', '0/0:b'], Object.keys(actuals));
				assert.deepStrictEqual(removeUnsetKeys(actuals['0/0:b']), {
					handle: '0/0:b',
					label: { label: 'b' },
					collapsibleState: TreeItemCollapsibleState.Collapsed
				});
				assert.deepStrictEqual(removeUnsetKeys(actuals['0/0:a/0:aa']), {
					handle: '0/0:a/0:aa',
					parentHandle: '0/0:a',
					label: { label: 'aa' },
					collapsibleState: TreeItemCollapsibleState.None
				});
				resolve();
			}));
			onDidChangeTreeNode.fire(getNode('bb'));
			onDidChangeTreeNode.fire(getNode('aa'));
			onDidChangeTreeNode.fire(getNode('b'));
		});
	});

	test('refresh an element for label change', function (done) {
		labels['a'] = 'aa';
		store.add(target.onRefresh.event(actuals => {
			assert.deepStrictEqual(['0/0:a'], Object.keys(actuals));
			assert.deepStrictEqual(removeUnsetKeys(actuals['0/0:a']), {
				handle: '0/0:aa',
				label: { label: 'aa' },
				collapsibleState: TreeItemCollapsibleState.Collapsed
			});
			done();
		}));
		onDidChangeTreeNode.fire(getNode('a'));
	});

	test('refresh an element whose getTreeItem fails keeps its item and fetches its children again', () => runWithFakedTimers({}, async () => {
		const onDidChange = store.add(new Emitter<string>());
		let children = ['a'];
		let failing = false;
		testObject.createTreeView<string>('refreshFailureTreeProvider', {
			treeDataProvider: {
				getChildren: key => key ? children : ['p'],
				getTreeItem: key => {
					if (key === 'p' && failing) {
						throw new Error('Expected failure');
					}
					return { label: key, collapsibleState: key === 'p' ? TreeItemCollapsibleState.Expanded : TreeItemCollapsibleState.None };
				},
				onDidChangeTreeData: onDidChange.event
			}
		}, extensionsDescription);
		const [parent] = unBatchChildren(await testObject.$getChildren('refreshFailureTreeProvider'))!;
		await testObject.$getChildren('refreshFailureTreeProvider', [parent.handle]);

		failing = true;
		children = ['b'];
		const refreshed = Event.toPromise(target.onRefresh.event);
		onDidChange.fire('p');
		const itemsToRefresh = await refreshed;

		assert.deepStrictEqual({
			refreshed: Object.values(itemsToRefresh).map(item => item.handle),
			children: unBatchChildren(await testObject.$getChildren('refreshFailureTreeProvider', [parent.handle]))?.map(child => child.handle)
		}, { refreshed: ['0/0:p'], children: ['0/0:p/0:b'] });
	}));

	test('refresh calls are throttled on roots', () => {
		return runWithEventMerging((resolve) => {
			store.add(target.onRefresh.event(actuals => {
				assert.strictEqual(undefined, actuals);
				resolve();
			}));
			onDidChangeTreeNode.fire(undefined);
			onDidChangeTreeNode.fire(undefined);
			onDidChangeTreeNode.fire(undefined);
			onDidChangeTreeNode.fire(undefined);
		});
	});

	test('refresh calls are throttled on elements', () => {
		return runWithEventMerging((resolve) => {
			store.add(target.onRefresh.event(actuals => {
				assert.deepStrictEqual(['0/0:a', '0/0:b'], Object.keys(actuals));
				resolve();
			}));

			onDidChangeTreeNode.fire(getNode('a'));
			onDidChangeTreeNode.fire(getNode('b'));
			onDidChangeTreeNode.fire(getNode('b'));
			onDidChangeTreeNode.fire(getNode('a'));
		});
	});

	test('refresh calls are throttled on unknown elements', () => {
		return runWithEventMerging((resolve) => {
			store.add(target.onRefresh.event(actuals => {
				assert.deepStrictEqual(['0/0:a', '0/0:b'], Object.keys(actuals));
				resolve();
			}));

			onDidChangeTreeNode.fire(getNode('a'));
			onDidChangeTreeNode.fire(getNode('b'));
			onDidChangeTreeNode.fire(getNode('g'));
			onDidChangeTreeNode.fire(getNode('a'));
		});
	});

	test('refresh calls are throttled on unknown elements and root', () => {
		return runWithEventMerging((resolve) => {
			store.add(target.onRefresh.event(actuals => {
				assert.strictEqual(undefined, actuals);
				resolve();
			}));

			onDidChangeTreeNode.fire(getNode('a'));
			onDidChangeTreeNode.fire(getNode('b'));
			onDidChangeTreeNode.fire(getNode('g'));
			onDidChangeTreeNode.fire(undefined);
		});
	});

	test('refresh calls are throttled on elements and root', () => {
		return runWithEventMerging((resolve) => {
			store.add(target.onRefresh.event(actuals => {
				assert.strictEqual(undefined, actuals);
				resolve();
			}));

			onDidChangeTreeNode.fire(getNode('a'));
			onDidChangeTreeNode.fire(getNode('b'));
			onDidChangeTreeNode.fire(undefined);
			onDidChangeTreeNode.fire(getNode('a'));
		});
	});

	test('generate unique handles from labels by escaping them', (done) => {
		tree = {
			'a/0:b': {}
		};

		store.add(target.onRefresh.event(() => {
			testObject.$getChildren('testNodeTreeProvider')
				.then(elements => {
					assert.deepStrictEqual(unBatchChildren(elements)?.map(e => e.handle), ['0/0:a//0:b']);
					done();
				});
		}));
		onDidChangeTreeNode.fire(undefined);
	});

	test('tree with duplicate labels', (done) => {

		const dupItems = {
			'adup1': 'c',
			'adup2': 'g',
			'bdup1': 'e',
			'hdup1': 'i',
			'hdup2': 'l',
			'jdup1': 'k'
		};

		labels['c'] = 'a';
		labels['e'] = 'b';
		labels['g'] = 'a';
		labels['i'] = 'h';
		labels['l'] = 'h';
		labels['k'] = 'j';

		tree[dupItems['adup1']] = {};
		tree['d'] = {};

		const bdup1Tree: { [key: string]: any } = {};
		bdup1Tree['h'] = {};
		bdup1Tree[dupItems['hdup1']] = {};
		bdup1Tree['j'] = {};
		bdup1Tree[dupItems['jdup1']] = {};
		bdup1Tree[dupItems['hdup2']] = {};

		tree[dupItems['bdup1']] = bdup1Tree;
		tree['f'] = {};
		tree[dupItems['adup2']] = {};

		store.add(target.onRefresh.event(() => {
			testObject.$getChildren('testNodeTreeProvider')
				.then(elements => {
					const actuals = unBatchChildren(elements)?.map(e => e.handle);
					assert.deepStrictEqual(actuals, ['0/0:a', '0/0:b', '0/1:a', '0/0:d', '0/1:b', '0/0:f', '0/2:a']);
					return testObject.$getChildren('testNodeTreeProvider', ['0/1:b'])
						.then(elements => {
							const actuals = unBatchChildren(elements)?.map(e => e.handle);
							assert.deepStrictEqual(actuals, ['0/1:b/0:h', '0/1:b/1:h', '0/1:b/0:j', '0/1:b/1:j', '0/1:b/2:h']);
							done();
						});
				});
		}));

		onDidChangeTreeNode.fire(undefined);
	});

	test('getChildren is not returned from cache if refreshed', (done) => {
		tree = {
			'c': {}
		};

		store.add(target.onRefresh.event(() => {
			testObject.$getChildren('testNodeTreeProvider')
				.then(elements => {
					assert.deepStrictEqual(unBatchChildren(elements)?.map(e => e.handle), ['0/0:c']);
					done();
				});
		}));

		onDidChangeTreeNode.fire(undefined);
	});

	test('getChildren is returned from cache if not refreshed', () => {
		tree = {
			'c': {}
		};

		return testObject.$getChildren('testNodeTreeProvider')
			.then(elements => {
				assert.deepStrictEqual(unBatchChildren(elements)?.map(e => e.handle), ['0/0:a', '0/0:b']);
			});
	});

	for (const failure of ['getTreeItem throws', 'registering the tree item throws'] as const) {
		test(`a failing child only fails its own parent in a batched request: ${failure}`, async () => {
			const children: Record<string, string[]> = { p1: ['a'], p2: ['b', 'broken'], p3: ['c'] };
			testObject.createTreeView<string>('batchFailureTreeProvider', {
				treeDataProvider: {
					getChildren: key => key ? children[key] ?? [] : Object.keys(children),
					getTreeItem: key => {
						if (key !== 'broken') {
							return { label: key, collapsibleState: children[key] ? TreeItemCollapsibleState.Expanded : TreeItemCollapsibleState.None };
						}
						if (failure === 'getTreeItem throws') {
							throw new Error('ENOENT: broken');
						}
						return { get label(): string { throw new Error('ENOENT: broken'); } };
					}
				}
			}, extensionsDescription);
			const roots = unBatchChildren(await testObject.$getChildren('batchFailureTreeProvider'))!.map(root => root.handle);

			const batch = await testObject.$getChildren('batchFailureTreeProvider', roots);
			// Requesting the failed parent again fails again, instead of returning the children registered before the failure
			const retry = await testObject.$getChildren('batchFailureTreeProvider', [roots[1]]);

			assert.deepStrictEqual({ batch: batchHandles(batch), retry: batchHandles(retry) }, {
				batch: [[0, '0/0:p1/0:a'], { index: 1, message: 'ENOENT: broken' }, [2, '0/0:p3/0:c']],
				retry: [{ index: 0, message: 'ENOENT: broken' }]
			});
		});
	}

	test('a canceled children request is not reported as an error in a batched request', async () => {
		const children: Record<string, string[]> = { p1: ['a'], p2: ['b'], p3: ['c'] };
		testObject.createTreeView<string>('batchCancellationTreeProvider', {
			treeDataProvider: {
				getChildren: key => {
					if (key === 'p2') {
						throw new CancellationError();
					}
					return key ? children[key] ?? [] : Object.keys(children);
				},
				getTreeItem: key => ({ label: key, collapsibleState: children[key] ? TreeItemCollapsibleState.Expanded : TreeItemCollapsibleState.None })
			}
		}, extensionsDescription);
		const roots = unBatchChildren(await testObject.$getChildren('batchCancellationTreeProvider'))!.map(root => root.handle);

		const batch = await testObject.$getChildren('batchCancellationTreeProvider', roots);

		assert.deepStrictEqual(batchHandles(batch), [[0, '0/0:p1/0:a'], [2, '0/0:p3/0:c']]);
	});

	test('dispose and re-register tree view', async () => {
		const disposeTreeSpy = sinon.spy(target, '$disposeTree');
		const registerSpy = sinon.spy(target, '$registerTreeViewDataProvider');

		// Create, dispose, and re-register a tree view with the same id
		const treeView1 = testObject.createTreeView('reRegisterTreeProvider', { treeDataProvider: aNodeTreeDataProvider() }, extensionsDescription);
		treeView1.dispose();
		const treeView2 = testObject.createTreeView('reRegisterTreeProvider', { treeDataProvider: aNodeTreeDataProvider() }, extensionsDescription);

		// Let all pending microtasks (the async dispose) settle
		await new Promise<void>(r => setTimeout(r, 0));

		// The new view should work — $getChildren should return results, not reject
		const elements = await testObject.$getChildren('reRegisterTreeProvider');
		assert.deepStrictEqual(unBatchChildren(elements)?.map(e => e.handle), ['0/0:a', '0/0:b']);

		// $registerTreeViewDataProvider should have been called twice (once per createTreeView)
		assert.strictEqual(registerSpy.callCount, 2);
		// $disposeTree should NOT have been called — the old async dispose should detect it was replaced
		assert.strictEqual(disposeTreeSpy.callCount, 0);

		treeView2.dispose();
	});

	/**
	 * Fires a root change on a view-specific event and waits until the view has refreshed.
	 * The suite's shared change events also refresh the views created in setup.
	 */
	async function refreshRoot(onDidChange: Emitter<{ key: string } | undefined>): Promise<void> {
		const refreshed = Event.toPromise(target.onRefresh.event);
		onDidChange.fire(undefined);
		await refreshed;
	}

	test('repeated root refreshes do not grow the tree view store (#346620)', () => runWithFakedTimers({}, async () => {
		const onDidChange = store.add(new Emitter<{ key: string } | undefined>());
		const treeView = testObject.createTreeView('leakTestProvider', { treeDataProvider: { ...aNodeTreeDataProvider(), onDidChangeTreeData: onDidChange.event } }, extensionsDescription);
		const treeViews: Map<string, IDisposable> = Reflect.get(testObject, '_treeViews');
		const viewStore: { _toDispose: Set<IDisposable> } = Reflect.get(treeViews.get('leakTestProvider')!, '_store');

		await testObject.$getChildren('leakTestProvider');
		await refreshRoot(onDidChange);
		await testObject.$getChildren('leakTestProvider');
		const sizeAfterFirstRefresh = viewStore._toDispose.size;
		for (let i = 0; i < 5; i++) {
			await refreshRoot(onDidChange);
			await testObject.$getChildren('leakTestProvider');
		}

		assert.strictEqual(viewStore._toDispose.size, sizeAfterFirstRefresh);
		await treeView.dispose();
	}));

	test('tree nodes replaced by a duplicate element are released on refresh and dispose', () => runWithFakedTimers({}, async () => {
		const onDidChange = store.add(new Emitter<{ key: string } | undefined>());
		const shared = { key: 'shared' };
		const treeView = testObject.createTreeView<{ key: string }>('duplicateElementTreeProvider', {
			treeDataProvider: {
				getChildren: element => element ? (element === shared ? [] : [shared]) : [{ key: 'p1' }, { key: 'p2' }],
				getTreeItem: element => ({
					label: element.key,
					collapsibleState: element === shared ? TreeItemCollapsibleState.None : TreeItemCollapsibleState.Collapsed,
					command: { command: 'testCommand', title: 'Test', arguments: [element.key] }
				}),
				onDidChangeTreeData: onDidChange.event
			}
		}, extensionsDescription);
		// Expanding both parents creates a node for the shared element under each of them. The second node replaces the first in the element cache.
		const expandSharedCommands = async () => {
			const commands: TreeCommand[] = [];
			for (const root of unBatchChildren(await testObject.$getChildren('duplicateElementTreeProvider'))!) {
				commands.push(unBatchChildren(await testObject.$getChildren('duplicateElementTreeProvider', [root.handle]))![0].command!);
			}
			return commands;
		};
		const isCached = (commands: TreeCommand[]) => commands.map(command => extHostCommands.converter.fromInternal(command) !== undefined);

		const initialCommands = await expandSharedCommands();
		await refreshRoot(onDidChange);
		await expandSharedCommands();
		await refreshRoot(onDidChange);
		const latestCommands = await expandSharedCommands();
		const initialCachedAfterRefreshes = isCached(initialCommands);
		await treeView.dispose();

		assert.deepStrictEqual(
			{ initialCachedAfterRefreshes, latestCachedAfterDispose: isCached(latestCommands) },
			{ initialCachedAfterRefreshes: [false, false], latestCachedAfterDispose: [false, false] }
		);
	}));

	test('reveal will throw an error if getParent is not implemented', () => {
		const treeView = testObject.createTreeView('treeDataProvider', { treeDataProvider: aNodeTreeDataProvider() }, extensionsDescription);
		return treeView.reveal({ key: 'a' })
			.then(() => assert.fail('Reveal should throw an error as getParent is not implemented'), () => null);
	});

	test('reveal will return empty array for root element', () => {
		const revealTarget = sinon.spy(target, '$reveal');
		const treeView = testObject.createTreeView('treeDataProvider', { treeDataProvider: aCompleteNodeTreeDataProvider() }, extensionsDescription);
		const expected = {
			item:
			{ handle: '0/0:a', label: { label: 'a' }, collapsibleState: TreeItemCollapsibleState.Collapsed },
			parentChain: []
		};
		return treeView.reveal({ key: 'a' })
			.then(() => {
				assert.ok(revealTarget.calledOnce);
				assert.deepStrictEqual('treeDataProvider', revealTarget.args[0][0]);
				assert.deepStrictEqual(expected, removeUnsetKeys(revealTarget.args[0][1]));
				assert.deepStrictEqual({ select: true, focus: false, expand: false }, revealTarget.args[0][2]);
			});
	});

	test('reveal will return parents array for an element when hierarchy is not loaded', () => {
		const revealTarget = sinon.spy(target, '$reveal');
		const treeView = testObject.createTreeView('treeDataProvider', { treeDataProvider: aCompleteNodeTreeDataProvider() }, extensionsDescription);
		const expected = {
			item: { handle: '0/0:a/0:aa', label: { label: 'aa' }, collapsibleState: TreeItemCollapsibleState.None, parentHandle: '0/0:a' },
			parentChain: [{ handle: '0/0:a', label: { label: 'a' }, collapsibleState: TreeItemCollapsibleState.Collapsed }]
		};
		return treeView.reveal({ key: 'aa' })
			.then(() => {
				assert.ok(revealTarget.calledOnce);
				assert.deepStrictEqual('treeDataProvider', revealTarget.args[0][0]);
				assert.deepStrictEqual(expected.item, removeUnsetKeys(revealTarget.args[0][1]!.item));
				assert.deepStrictEqual(expected.parentChain, (<Array<any>>(revealTarget.args[0][1]!.parentChain)).map(arg => removeUnsetKeys(arg)));
				assert.deepStrictEqual({ select: true, focus: false, expand: false }, revealTarget.args[0][2]);
			});
	});

	test('reveal will return parents array for an element when hierarchy is loaded', () => {
		const revealTarget = sinon.spy(target, '$reveal');
		const treeView = testObject.createTreeView('treeDataProvider', { treeDataProvider: aCompleteNodeTreeDataProvider() }, extensionsDescription);
		const expected = {
			item: { handle: '0/0:a/0:aa', label: { label: 'aa' }, collapsibleState: TreeItemCollapsibleState.None, parentHandle: '0/0:a' },
			parentChain: [{ handle: '0/0:a', label: { label: 'a' }, collapsibleState: TreeItemCollapsibleState.Collapsed }]
		};
		return testObject.$getChildren('treeDataProvider')
			.then(() => testObject.$getChildren('treeDataProvider', ['0/0:a']))
			.then(() => treeView.reveal({ key: 'aa' })
				.then(() => {
					assert.ok(revealTarget.calledOnce);
					assert.deepStrictEqual('treeDataProvider', revealTarget.args[0][0]);
					assert.deepStrictEqual(expected.item, removeUnsetKeys(revealTarget.args[0][1]!.item));
					assert.deepStrictEqual(expected.parentChain, (<Array<any>>(revealTarget.args[0][1]!.parentChain)).map(arg => removeUnsetKeys(arg)));
					assert.deepStrictEqual({ select: true, focus: false, expand: false }, revealTarget.args[0][2]);
				}));
	});

	test('reveal will return parents array for deeper element with no selection', () => {
		tree = {
			'b': {
				'ba': {
					'bac': {}
				}
			}
		};
		const revealTarget = sinon.spy(target, '$reveal');
		const treeView = testObject.createTreeView('treeDataProvider', { treeDataProvider: aCompleteNodeTreeDataProvider() }, extensionsDescription);
		const expected = {
			item: { handle: '0/0:b/0:ba/0:bac', label: { label: 'bac' }, collapsibleState: TreeItemCollapsibleState.None, parentHandle: '0/0:b/0:ba' },
			parentChain: [
				{ handle: '0/0:b', label: { label: 'b' }, collapsibleState: TreeItemCollapsibleState.Collapsed },
				{ handle: '0/0:b/0:ba', label: { label: 'ba' }, collapsibleState: TreeItemCollapsibleState.Collapsed, parentHandle: '0/0:b' }
			]
		};
		return treeView.reveal({ key: 'bac' }, { select: false, focus: false, expand: false })
			.then(() => {
				assert.ok(revealTarget.calledOnce);
				assert.deepStrictEqual('treeDataProvider', revealTarget.args[0][0]);
				assert.deepStrictEqual(expected.item, removeUnsetKeys(revealTarget.args[0][1]!.item));
				assert.deepStrictEqual(expected.parentChain, (<Array<any>>(revealTarget.args[0][1]!.parentChain)).map(arg => removeUnsetKeys(arg)));
				assert.deepStrictEqual({ select: false, focus: false, expand: false }, revealTarget.args[0][2]);
			});
	});

	test('reveal after first udpate', () => {
		const revealTarget = sinon.spy(target, '$reveal');
		const treeView = testObject.createTreeView('treeDataProvider', { treeDataProvider: aCompleteNodeTreeDataProvider() }, extensionsDescription);
		const expected = {
			item: { handle: '0/0:a/0:ac', label: { label: 'ac' }, collapsibleState: TreeItemCollapsibleState.None, parentHandle: '0/0:a' },
			parentChain: [{ handle: '0/0:a', label: { label: 'a' }, collapsibleState: TreeItemCollapsibleState.Collapsed }]
		};
		return loadCompleteTree('treeDataProvider')
			.then(() => {
				tree = {
					'a': {
						'aa': {},
						'ac': {}
					},
					'b': {
						'ba': {},
						'bb': {}
					}
				};
				onDidChangeTreeNode.fire(getNode('a'));

				return treeView.reveal({ key: 'ac' })
					.then(() => {
						assert.ok(revealTarget.calledOnce);
						assert.deepStrictEqual('treeDataProvider', revealTarget.args[0][0]);
						assert.deepStrictEqual(expected.item, removeUnsetKeys(revealTarget.args[0][1]!.item));
						assert.deepStrictEqual(expected.parentChain, (<Array<any>>(revealTarget.args[0][1]!.parentChain)).map(arg => removeUnsetKeys(arg)));
						assert.deepStrictEqual({ select: true, focus: false, expand: false }, revealTarget.args[0][2]);
					});
			});
	});

	test('reveal after second udpate', () => {
		const revealTarget = sinon.spy(target, '$reveal');
		const treeView = testObject.createTreeView('treeDataProvider', { treeDataProvider: aCompleteNodeTreeDataProvider() }, extensionsDescription);
		return loadCompleteTree('treeDataProvider')
			.then(() => {
				return runWithEventMerging((resolve) => {
					tree = {
						'a': {
							'aa': {},
							'ac': {}
						},
						'b': {
							'ba': {},
							'bb': {}
						}
					};
					onDidChangeTreeNode.fire(getNode('a'));
					tree = {
						'a': {
							'aa': {},
							'ac': {}
						},
						'b': {
							'ba': {},
							'bc': {}
						}
					};
					onDidChangeTreeNode.fire(getNode('b'));
					resolve();
				}).then(() => {
					return treeView.reveal({ key: 'bc' })
						.then(() => {
							assert.ok(revealTarget.calledOnce);
							assert.deepStrictEqual('treeDataProvider', revealTarget.args[0][0]);
							assert.deepStrictEqual({ handle: '0/0:b/0:bc', label: { label: 'bc' }, collapsibleState: TreeItemCollapsibleState.None, parentHandle: '0/0:b' }, removeUnsetKeys(revealTarget.args[0][1]!.item));
							assert.deepStrictEqual([{ handle: '0/0:b', label: { label: 'b' }, collapsibleState: TreeItemCollapsibleState.Collapsed }], (<Array<any>>revealTarget.args[0][1]!.parentChain).map(arg => removeUnsetKeys(arg)));
							assert.deepStrictEqual({ select: true, focus: false, expand: false }, revealTarget.args[0][2]);
						});
				});
			});
	});

	function loadCompleteTree(treeId: string, element?: string): Promise<null> {
		return testObject.$getChildren(treeId, element ? [element] : undefined)
			.then(elements => unBatchChildren(elements)?.map(e => loadCompleteTree(treeId, e.handle)))
			.then(() => null);
	}

	function removeUnsetKeys(obj: any): any {
		if (Array.isArray(obj)) {
			return obj.map(o => removeUnsetKeys(o));
		}

		if (typeof obj === 'object') {
			const result: { [key: string]: any } = {};
			for (const key of Object.keys(obj)) {
				if (obj[key] !== undefined) {
					result[key] = removeUnsetKeys(obj[key]);
				}
			}
			return result;
		}
		return obj;
	}

	function aNodeTreeDataProvider(): TreeDataProvider<{ key: string }> {
		return {
			getChildren: (element: { key: string }): { key: string }[] => {
				return getChildren(element ? element.key : undefined).map(key => getNode(key));
			},
			getTreeItem: (element: { key: string }): TreeItem => {
				return getTreeItem(element.key);
			},
			onDidChangeTreeData: onDidChangeTreeNode.event
		};
	}

	function aCompleteNodeTreeDataProvider(): TreeDataProvider<{ key: string }> {
		return {
			getChildren: (element: { key: string }): { key: string }[] => {
				return getChildren(element ? element.key : undefined).map(key => getNode(key));
			},
			getTreeItem: (element: { key: string }): TreeItem => {
				return getTreeItem(element.key);
			},
			getParent: ({ key }: { key: string }): { key: string } | undefined => {
				const parentKey = key.substring(0, key.length - 1);
				return parentKey ? new Key(parentKey) : undefined;
			},
			onDidChangeTreeData: onDidChangeTreeNode.event
		};
	}

	function aNodeWithIdTreeDataProvider(): TreeDataProvider<{ key: string }> {
		return {
			getChildren: (element: { key: string }): { key: string }[] => {
				return getChildren(element ? element.key : undefined).map(key => getNode(key));
			},
			getTreeItem: (element: { key: string }): TreeItem => {
				const treeItem = getTreeItem(element.key);
				treeItem.id = element.key;
				return treeItem;
			},
			onDidChangeTreeData: onDidChangeTreeNodeWithId.event
		};
	}

	function aNodeWithHighlightedLabelTreeDataProvider(): TreeDataProvider<{ key: string }> {
		return {
			getChildren: (element: { key: string }): { key: string }[] => {
				return getChildren(element ? element.key : undefined).map(key => getNode(key));
			},
			getTreeItem: (element: { key: string }): TreeItem => {
				const treeItem = getTreeItem(element.key, [[0, 2], [3, 5]]);
				treeItem.id = element.key;
				return treeItem;
			},
			onDidChangeTreeData: onDidChangeTreeNodeWithId.event
		};
	}

	function getTreeElement(element: string): any {
		let parent = tree;
		for (let i = 0; i < element.length; i++) {
			parent = parent[element.substring(0, i + 1)];
			if (!parent) {
				return null;
			}
		}
		return parent;
	}

	function getChildren(key: string | undefined): string[] {
		if (!key) {
			return Object.keys(tree);
		}
		const treeElement = getTreeElement(key);
		if (treeElement) {
			return Object.keys(treeElement);
		}
		return [];
	}

	function getTreeItem(key: string, highlights?: [number, number][]): TreeItem {
		const treeElement = getTreeElement(key);
		return {
			label: { label: labels[key] || key, highlights },
			collapsibleState: treeElement && Object.keys(treeElement).length ? TreeItemCollapsibleState.Collapsed : TreeItemCollapsibleState.None
		};
	}

	function getNode(key: string): { key: string } {
		if (!nodes[key]) {
			nodes[key] = new Key(key);
		}
		return nodes[key];
	}

	class Key {
		constructor(readonly key: string) { }
	}

});
