/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as nls from '../../../../nls.js';
import assert from 'assert';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { TestInstantiationService } from '../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { TestNotificationService } from '../../../../platform/notification/test/common/testNotificationService.js';
import { INotification, INotificationHandle } from '../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { NullTelemetryService } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { MainThreadTreeViews } from '../../browser/mainThreadTreeViews.js';
import { DataTransferDTO, ExtHostTreeViewsShape, TreeChildrenGroupDto } from '../../common/extHost.protocol.js';
import { CustomTreeView, CustomTreeViewDragAndDrop } from '../../../browser/parts/views/treeView.js';
import { Extensions, ITreeItem, ITreeView, ITreeViewDescriptor, IViewContainersRegistry, IViewDescriptorService, IViewsRegistry, TreeItemCollapsibleState, ViewContainer, ViewContainerLocation } from '../../../common/views.js';
import { IExtHostContext } from '../../../services/extensions/common/extHostCustomers.js';
import { ExtensionHostKind } from '../../../services/extensions/common/extensionHostKind.js';
import { ViewDescriptorService } from '../../../services/views/browser/viewDescriptorService.js';
import { TestViewsService, workbenchInstantiationService } from '../../../test/browser/workbenchTestServices.js';
import { TestExtensionService } from '../../../test/common/workbenchTestServices.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Mimes } from '../../../../base/common/mime.js';
import { URI } from '../../../../base/common/uri.js';
import { ElementsDragAndDropData } from '../../../../base/browser/ui/list/listView.js';
import { VSDataTransfer } from '../../../../base/common/dataTransfer.js';
import { TreeViewsDnDService } from '../../../../editor/common/services/treeViewsDnd.js';
import { ITreeViewsDnDService } from '../../../../editor/common/services/treeViewsDndService.js';

suite('MainThreadHostTreeView', function () {
	const testTreeViewId = 'testTreeView';
	const customValue = 'customValue';
	const ViewsRegistry = Registry.as<IViewsRegistry>(Extensions.ViewsRegistry);

	interface CustomTreeItem extends ITreeItem {
		customProp: string;
	}

	class MockExtHostTreeViewsShape extends mock<ExtHostTreeViewsShape>() {
		readonly releasedDragOperations: string[] = [];
		readonly dragTokens: CancellationToken[] = [];
		children: TreeChildrenGroupDto[] = [[0, <CustomTreeItem>{ handle: 'testItem1', collapsibleState: TreeItemCollapsibleState.Expanded, customProp: customValue }]];

		override async $handleDrag(_treeViewId: string, _handles: string[], _uuid: string, token: CancellationToken): Promise<DataTransferDTO | undefined> {
			this.dragTokens.push(token);
			return undefined;
		}

		override $releaseDragOperation(operationUuid: string): void {
			this.releasedDragOperations.push(operationUuid);
		}
		override async $getChildren(treeViewId: string, treeItemHandle?: string[]): Promise<TreeChildrenGroupDto[]> {
			return this.children;
		}

		override async $hasResolve(): Promise<boolean> {
			return false;
		}

		override $setVisible(): void { }
	}

	class RecordingNotificationService extends TestNotificationService {
		readonly notifications: INotification[] = [];

		override notify(notification: INotification): INotificationHandle {
			this.notifications.push(notification);
			return super.notify(notification);
		}
	}

	let container: ViewContainer;
	let mainThreadTreeViews: MainThreadTreeViews;
	let extHostTreeViewsShape: MockExtHostTreeViewsShape;
	let notificationService: RecordingNotificationService;
	let instantiationService: TestInstantiationService;
	let dragService: TreeViewsDnDService<VSDataTransfer>;

	teardown(() => {
		ViewsRegistry.deregisterViews(ViewsRegistry.getViews(container), container);
	});

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	setup(async () => {
		instantiationService = workbenchInstantiationService(undefined, disposables);
		dragService = new TreeViewsDnDService<VSDataTransfer>();
		instantiationService.stub(ITreeViewsDnDService, dragService);
		const viewDescriptorService = disposables.add(instantiationService.createInstance(ViewDescriptorService));
		instantiationService.stub(IViewDescriptorService, viewDescriptorService);
		// eslint-disable-next-line local/code-no-any-casts
		container = Registry.as<IViewContainersRegistry>(Extensions.ViewContainersRegistry).registerViewContainer({ id: 'testContainer', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const viewDescriptor: ITreeViewDescriptor = {
			id: testTreeViewId,
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			treeView: disposables.add(instantiationService.createInstance(CustomTreeView, 'testTree', 'Test Title', 'extension.id')),
		};
		ViewsRegistry.registerViews([viewDescriptor], container);

		const testExtensionService = new TestExtensionService();
		extHostTreeViewsShape = new MockExtHostTreeViewsShape();
		notificationService = new RecordingNotificationService();
		mainThreadTreeViews = disposables.add(new MainThreadTreeViews(
			new class implements IExtHostContext {
				remoteAuthority = '';
				extensionHostKind = ExtensionHostKind.LocalProcess;
				containsExtension() { return true; }
				dispose() { }
				assertRegistered() { }
				set(v: any): any { return null; }
				getProxy(): any {
					return extHostTreeViewsShape;
				}
				drain(): any { return null; }
			}, new TestViewsService(), notificationService, testExtensionService, new NullLogService(), NullTelemetryService));
		mainThreadTreeViews.$registerTreeViewDataProvider(testTreeViewId, { showCollapseAll: false, canSelectMany: false, dropMimeTypes: [], dragMimeTypes: [], hasHandleDrag: true, hasHandleDrop: false, manuallyManageCheckboxes: false });
		await testExtensionService.whenInstalledExtensionsRegistered();
	});

	test('getChildren keeps custom properties', async () => {
		const treeView: ITreeView = (<ITreeViewDescriptor>ViewsRegistry.getView(testTreeViewId)).treeView;
		const children = await treeView.dataProvider?.getChildren({ handle: 'root', collapsibleState: TreeItemCollapsibleState.Expanded });
		assert(children!.length === 1, 'Exactly one child should be returned');
		assert((<CustomTreeItem>children![0]).customProp === customValue, 'Tree Items should keep custom properties');
	});

	test('getChildrenBatch only fails the parents whose children could not be fetched', async () => {
		const treeView: ITreeView = (<ITreeViewDescriptor>ViewsRegistry.getView(testTreeViewId)).treeView;
		extHostTreeViewsShape.children = [
			[0, { handle: 'child1', collapsibleState: TreeItemCollapsibleState.None }],
			{ index: 1, message: 'Expected failure' },
			[2, { handle: 'child3', collapsibleState: TreeItemCollapsibleState.None }]
		];
		const parents = ['parent1', 'parent2', 'parent3'].map(handle => ({ handle, collapsibleState: TreeItemCollapsibleState.Expanded }));
		const children = await treeView.dataProvider?.getChildrenBatch?.(parents);
		assert.deepStrictEqual({
			children: children?.map(group => group.map(child => child.handle)),
			notifications: notificationService.notifications.map(notification => notification.message)
		}, { children: [['child1'], [], ['child3']], notifications: ['Expected failure'] });
	});

	test('forwards canceled drag release to the extension host', () => {
		const treeView: ITreeView = (<ITreeViewDescriptor>ViewsRegistry.getView(testTreeViewId)).treeView;
		treeView.dragAndDropController?.handleDragEnd?.('canceled-drag');
		assert.deepStrictEqual(extHostTreeViewsShape.releasedDragOperations, ['canceled-drag']);
	});

	for (const teardown of ['tree', 'customer', 'view'] as const) {
		test(`releases an active drag on ${teardown} disposal`, async () => {
			const treeView = (<ITreeViewDescriptor>ViewsRegistry.getView(testTreeViewId)).treeView;
			treeView.setVisibility(false);
			const drag: CustomTreeViewDragAndDrop = Reflect.get(treeView, 'treeViewDnd');
			const operations: Map<string, Promise<VSDataTransfer | undefined>> = Reflect.get(dragService, '_dragOperations');
			drag.onDragStart(new ElementsDragAndDropData([{ handle: 'testItem1', collapsibleState: TreeItemCollapsibleState.None }]), new DragEvent('dragstart', { dataTransfer: new DataTransfer() }));
			const uuid = [...operations.keys()][0];
			assert.strictEqual(operations.size, 1);
			await Promise.all(operations.values());
			if (teardown === 'tree') {
				await mainThreadTreeViews.$disposeTree(testTreeViewId);
			} else if (teardown === 'customer') {
				mainThreadTreeViews.dispose();
			} else {
				treeView.dispose();
			}
			assert.strictEqual(operations.size, 0);
			assert.strictEqual(extHostTreeViewsShape.dragTokens[0].isCancellationRequested, true);
			assert.deepStrictEqual(extHostTreeViewsShape.releasedDragOperations, [uuid]);
			if (teardown !== 'view') {
				assert.strictEqual(treeView.dragAndDropController, undefined);
				assert.throws(() => mainThreadTreeViews.$resolveDropFileData(testTreeViewId, 1, 'file'), /Unknown tree/);
			}
		});
	}

	test('handleDrag reconstructs URI list from uriListData', async () => {
		const testTreeViewIdWithDrag = 'testTreeViewWithDrag';

		// Create a mock that returns URI list data
		const mockExtHostWithDrag = new class extends mock<ExtHostTreeViewsShape>() {
			override async $getChildren(treeViewId: string, treeItemHandle?: string[]): Promise<(number | ITreeItem)[][]> {
				return [[0, { handle: 'item1', collapsibleState: TreeItemCollapsibleState.None }]];
			}

			override async $hasResolve(): Promise<boolean> {
				return false;
			}

			override $setVisible(): void { }

			override async $handleDrag(_sourceViewId: string, _sourceTreeItemHandles: string[], _operationUuid: string, _token: CancellationToken): Promise<DataTransferDTO | undefined> {
				// Return a DataTransferDTO with text/uri-list containing uriListData
				// This simulates what the extension host sends after URI transformation
				return {
					items: [
						[Mimes.uriList, {
							id: 'test-id',
							// This is the original (untransformed) string - should NOT be used
							asString: 'file:///original/untransformed/path.txt',
							fileData: undefined,
							// This is the transformed URI data - should be used
							uriListData: [
								{ scheme: 'file', authority: '', path: '/transformed/correct/path.txt', query: '', fragment: '' }
							]
						}]
					]
				};
			}
		}();

		// Register a view with drag support
		const viewDescriptorWithDrag: ITreeViewDescriptor = {
			id: testTreeViewIdWithDrag,
			ctorDescriptor: null!,
			name: nls.localize2('Test View 2', 'Test View 2'),
			treeView: disposables.add(instantiationService.createInstance(CustomTreeView, 'testTree2', 'Test Title 2', 'extension.id')),
		};
		ViewsRegistry.registerViews([viewDescriptorWithDrag], container);

		const dragTestExtensionService = new TestExtensionService();
		const dragTestMainThreadTreeViews = disposables.add(new MainThreadTreeViews(
			new class implements IExtHostContext {
				remoteAuthority = '';
				extensionHostKind = ExtensionHostKind.LocalProcess;
				containsExtension() { return true; }
				dispose() { }
				assertRegistered() { }
				set(v: any): any { return null; }
				getProxy(): any {
					return mockExtHostWithDrag;
				}
				drain(): any { return null; }
			}, new TestViewsService(), new TestNotificationService(), dragTestExtensionService, new NullLogService(), NullTelemetryService));
		dragTestMainThreadTreeViews.$registerTreeViewDataProvider(testTreeViewIdWithDrag, {
			showCollapseAll: false,
			canSelectMany: false,
			dropMimeTypes: [],
			dragMimeTypes: [Mimes.uriList],
			hasHandleDrag: true,
			hasHandleDrop: false,
			manuallyManageCheckboxes: false
		});
		await dragTestExtensionService.whenInstalledExtensionsRegistered();

		// Get the tree view and its drag controller
		const dragTestTreeView: ITreeView = (<ITreeViewDescriptor>ViewsRegistry.getView(testTreeViewIdWithDrag)).treeView;
		const dragController = dragTestTreeView.dragAndDropController;
		assert(dragController, 'Drag controller should exist');

		// Call handleDrag
		const result = await dragController.handleDrag(['item1'], 'test-operation-uuid', CancellationToken.None);
		assert(result, 'Result should not be undefined');

		// Verify that the URI list was reconstructed from uriListData, not asString
		const uriListItem = result.get(Mimes.uriList);
		assert(uriListItem, 'URI list item should exist');

		const uriListValue = await uriListItem.asString();
		// The value should be the transformed URI, not the original untransformed one
		assert.strictEqual(uriListValue, URI.from({ scheme: 'file', authority: '', path: '/transformed/correct/path.txt', query: '', fragment: '' }).toString());
	});


});
