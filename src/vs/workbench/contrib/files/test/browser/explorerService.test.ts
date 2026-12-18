/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { append, $ } from '../../../../../base/browser/dom.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter, IWaitUntilData } from '../../../../../base/common/event.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../../base/common/errors.js';
import { FuzzyScore } from '../../../../../base/common/filters.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { dirname, extUriIgnorePathCase, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';
import { IBulkEditService, ResourceFileEdit } from '../../../../../editor/browser/services/bulkEditService.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileChangesEvent, FileChangeType, FileOperation, FileOperationEvent, IResolveFileOptions } from '../../../../../platform/files/common/files.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { WorkbenchCompressibleAsyncDataTree } from '../../../../../platform/list/browser/listService.js';
import { Progress } from '../../../../../platform/progress/common/progress.js';
import { UndoRedoGroup } from '../../../../../platform/undoRedo/common/undoRedo.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { IEditableData } from '../../../../common/views.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IWorkingCopyFileService, WorkingCopyFileEvent } from '../../../../services/workingCopy/common/workingCopyFileService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { createFileStat, NullFilesConfigurationService, TestContextService, TestFileService } from '../../../../test/common/workbenchTestServices.js';
import { ExplorerService } from '../../browser/explorerService.js';
import { IExplorerView } from '../../browser/files.js';
import { ExplorerItem, LargeFolderExplorerItem, NewExplorerItem } from '../../common/explorerModel.js';
import { SESSIONS_FILES_VIEW_ID, SortOrder, VIEW_ID } from '../../common/files.js';
import { BulkFileEdits } from '../../../bulkEdit/browser/bulkFileEdits.js';

suite('Files - ExplorerService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let explorerService: ExplorerService;
	let configurationService: TestConfigurationService;
	let focusChanged: Emitter<boolean>;
	let fileService: TestFileService;
	let item: NewExplorerItem;
	let file: ExplorerItem;
	let contextItems: ExplorerItem[];
	let calls: string[];
	let visibilityChecks: string[];
	let focusDuringRender: boolean;
	let failToStartEditing: boolean;

	const editableData: IEditableData = {
		validationMessage: () => null,
		onFinish: async () => { },
	};

	setup(() => {
		calls = [];
		contextItems = [];
		visibilityChecks = [];
		focusDuringRender = false;
		failToStartEditing = false;
		focusChanged = store.add(new Emitter<boolean>());
		fileService = store.add(new TestFileService());
		configurationService = new TestConfigurationService({ explorer: { autoReveal: false } });
		const instantiationService = workbenchInstantiationService({
			fileService: () => fileService,
			configurationService: () => configurationService,
		}, store);
		instantiationService.stub(IHostService, { onDidChangeFocus: focusChanged.event });
		instantiationService.stub(IBulkEditService, {});
		explorerService = store.add(instantiationService.createInstance(ExplorerService));
		explorerService.registerView(new class extends mock<IExplorerView>() {
			override async setEditable(_stat: ExplorerItem, isEditing: boolean): Promise<void> {
				calls.push(isEditing ? 'start editing' : 'finish editing');
				if (isEditing && failToStartEditing) {
					throw new Error('Data tree node not found');
				}
				if (isEditing && focusDuringRender) {
					focusChanged.fire(true);
				}
			}
			override async refresh(): Promise<void> {
				calls.push('refresh');
			}
			override hasPhantomElements(): boolean {
				return false;
			}
			override isItemVisible(stat: ExplorerItem): boolean {
				visibilityChecks.push(stat.name);
				return true;
			}
			override getContext(): ExplorerItem[] {
				return contextItems;
			}
			override isItemCollapsed(): boolean {
				return true;
			}
		});
		const root = explorerService.roots[0];
		item = new NewExplorerItem(fileService, configurationService, NullFilesConfigurationService, root, false);
		root.addChild(item);
		file = new ExplorerItem(joinPath(root.resource, 'file.txt'), fileService, configurationService, NullFilesConfigurationService, root, false);
	});

	suite('move batches', () => {
		let service: ExplorerService;
		let fileService: TestFileService;
		let configuration: TestConfigurationService;
		let willRun: Emitter<WorkingCopyFileEvent>;
		let didRun: Emitter<WorkingCopyFileEvent>;
		let didFail: Emitter<WorkingCopyFileEvent>;
		let source: ExplorerItem;
		let target: ExplorerItem;
		let refreshes: { name: string | undefined; recursive: boolean }[];
		let refresh: (() => Promise<void>) | undefined;
		let viewWork: Promise<void>[];
		let correlationId: number;
		let instantiation: ReturnType<typeof workbenchInstantiationService>;

		function add(parent: ExplorerItem, name: string, directory = false): ExplorerItem {
			const item = new ExplorerItem(joinPath(parent.resource, name), fileService, configuration, NullFilesConfigurationService, parent, directory);
			item._isDirectoryResolved = directory;
			parent.addChild(item);
			return item;
		}

		function moveEvent(item: ExplorerItem, parent = target, name = item.name): FileOperationEvent {
			const stat = createFileStat(joinPath(parent.resource, name), false, !item.isDirectory, item.isDirectory);
			return new FileOperationEvent(item.resource, FileOperation.MOVE, stat);
		}

		function batch(events: FileOperationEvent[]): IWaitUntilData<WorkingCopyFileEvent> {
			return {
				correlationId: correlationId++,
				operation: FileOperation.MOVE,
				files: events.map(event => ({ source: event.resource, target: event.target!.resource }))
			};
		}

		async function fire(emitter: Emitter<WorkingCopyFileEvent>, event: IWaitUntilData<WorkingCopyFileEvent>): Promise<void> {
			const promises: Promise<unknown>[] = [];
			emitter.fire({ ...event, token: CancellationToken.None, waitUntil: promise => promises.push(promise) });
			await Promise.all(promises);
		}

		function trackViewWork(work: Promise<void>): Promise<void> {
			viewWork.push(work);
			return work;
		}

		async function settleViewWork(): Promise<void> {
			let count: number;
			do {
				count = viewWork.length;
				await Promise.allSettled(viewWork);
				await timeout(0);
			} while (count !== viewWork.length);
		}

		async function finish(emitter: Emitter<WorkingCopyFileEvent>, event: IWaitUntilData<WorkingCopyFileEvent>): Promise<void> {
			await fire(emitter, event);
			await settleViewWork();
		}

		async function createTree(): Promise<WorkbenchCompressibleAsyncDataTree<ExplorerItem, ExplorerItem, FuzzyScore>> {
			const container = append(document.body, $('.explorer-move-test'));
			store.add(toDisposable(() => container.remove()));
			const tree = store.add(instantiation.createInstance(WorkbenchCompressibleAsyncDataTree<ExplorerItem, ExplorerItem, FuzzyScore>,
				'ExplorerMoveTest', container,
				{ getHeight: () => 20, getTemplateId: () => 'test' },
				{ isIncompressible: () => true },
				[{
					templateId: 'test',
					renderTemplate: container => container,
					renderElement: (node, _index, container) => { container.textContent = node.element.name; },
					renderCompressedElements: (node, _index, container) => { container.textContent = node.element.elements.map(item => item.name).join('/'); },
					disposeTemplate: () => { },
				}],
				{
					hasChildren: item => item.isDirectory,
					getChildren: item => [...item.children.values()],
				},
				{
					compressionEnabled: false,
					collapseByDefault: () => false,
					identityProvider: { getId: item => item.resource.toString() },
					accessibilityProvider: { getAriaLabel: item => item.name, getWidgetAriaLabel: () => 'Explorer' },
				}));
			tree.layout(500, 400);
			await tree.setInput(service.roots[0]);
			service.registerView(new class extends mock<IExplorerView>() {
				override refresh(recursive: boolean, item?: ExplorerItem): Promise<void> {
					return trackViewWork((async () => {
						if (!item || tree.hasNode(item)) {
							await tree.updateChildren(item ?? service.roots[0], recursive);
						}
					})());
				}
			});
			return tree;
		}

		function reachableItems(tree: WorkbenchCompressibleAsyncDataTree<ExplorerItem, ExplorerItem, FuzzyScore>, items: readonly ExplorerItem[]): { found: boolean; selected: boolean; focused: boolean }[] {
			return items.map(item => {
				const found = tree.hasNode(item);
				if (found) {
					tree.reveal(item);
					tree.setSelection([item]);
					tree.setFocus([item]);
				}
				return { found, selected: tree.getSelection()[0] === item, focused: tree.getFocus()[0] === item };
			});
		}

		setup(() => {
			refreshes = [];
			refresh = undefined;
			viewWork = [];
			correlationId = 0;
			fileService = store.add(new TestFileService());
			configuration = new TestConfigurationService({ explorer: { autoReveal: false, fileNesting: { enabled: false } } });
			willRun = store.add(new Emitter<WorkingCopyFileEvent>());
			didRun = store.add(new Emitter<WorkingCopyFileEvent>());
			didFail = store.add(new Emitter<WorkingCopyFileEvent>());
			instantiation = workbenchInstantiationService({
				fileService: () => fileService,
				configurationService: () => configuration,
			}, store);
			instantiation.stub(IWorkingCopyFileService, {
				onWillRunWorkingCopyFileOperation: willRun.event,
				onDidRunWorkingCopyFileOperation: didRun.event,
				onDidFailWorkingCopyFileOperation: didFail.event,
			});
			instantiation.stub(IUriIdentityService, { extUri: extUriIgnorePathCase });
			service = store.add(instantiation.createInstance(ExplorerService));
			service.registerView(new class extends mock<IExplorerView>() {
				override refresh(recursive: boolean, item?: ExplorerItem): Promise<void> {
					refreshes.push({ name: item?.name, recursive });
					return trackViewWork((async () => {
						await refresh?.();
					})());
				}
				override hasPhantomElements(): boolean { return false; }
				override isItemVisible(): boolean { return true; }
				override focusNext(): void { }
				override getFocus(): ExplorerItem[] { return [source]; }
			});
			source = add(service.roots[0], 'source', true);
			target = add(service.roots[0], 'target', true);
		});

		test('updates every model entry immediately and refreshes each parent once at completion', async () => {
			const events = Array.from({ length: 32 }, (_, index) => moveEvent(add(source, `file${index}.ts`)));
			const operation = batch(events);
			await fire(willRun, operation);
			for (const event of events) {
				fileService.fireAfterOperation(event);
			}
			const during = { source: source.children.size, target: target.children.size, refreshes: [...refreshes] };
			await finish(didRun, operation);

			assert.deepStrictEqual({ during, refreshes }, {
				during: { source: 0, target: 32, refreshes: [] },
				refreshes: [{ name: 'source', recursive: false }, { name: 'target', recursive: false }],
			});
		});

		for (const topology of ['shared target', 'chain', 'exchange']) {
			for (const directory of [false, true]) {
				test(`preserves real tree lookup and selection after multi-source ${directory ? 'folder' : 'file'} moves (${topology})`, async () => {
					const other = add(service.roots[0], 'other', true);
					for (const parent of [source, other, target]) {
						add(parent, 'keep.txt');
					}
					const first = add(source, 'first', directory);
					const second = add(other, 'second', directory);
					const moved = directory ? [first, add(first, 'child.txt'), second, add(second, 'child.txt')] : [first, second];
					const events = [
						moveEvent(first, topology === 'shared target' ? target : other),
						moveEvent(second, topology === 'exchange' ? source : target)
					];
					const tree = await createTree();

					const operation = batch(events);
					await fire(willRun, operation);
					for (const event of events) {
						fileService.fireAfterOperation(event);
						await timeout(0);
					}
					await finish(didRun, operation);

					assert.deepStrictEqual(reachableItems(tree, moved), moved.map(() => ({ found: true, selected: true, focused: true })));
				});
			}
		}

		for (const interleaved of ['moved item', 'target ancestor', 'later batch']) {
			test(`keeps moved items reachable when another move touches them during a batch (${interleaved})`, async () => {
				const other = add(service.roots[0], 'other', true);
				for (const parent of [source, other, target]) {
					add(parent, 'keep.txt');
				}
				const first = add(source, 'first');
				const second = add(source, 'second');
				const events = [moveEvent(first), moveEvent(second)];
				const tree = await createTree();
				const operation = batch(events);
				await fire(willRun, operation);
				fileService.fireAfterOperation(events[0]);
				await timeout(0);

				if (interleaved === 'target ancestor') {
					fileService.fireAfterOperation(events[1]);
					await timeout(0);
					fileService.fireAfterOperation(moveEvent(target, other));
				} else {
					const event = moveEvent(first, other);
					const later = interleaved === 'later batch' ? batch([event]) : undefined;
					if (later) {
						await fire(willRun, later);
					}
					fileService.fireAfterOperation(event);
					if (later) {
						await finish(didRun, later);
					}
					await timeout(0);
					fileService.fireAfterOperation(events[1]);
				}
				await finish(didRun, operation);

				assert.deepStrictEqual(reachableItems(tree, [first, second]), [first, second].map(() => ({ found: true, selected: true, focused: true })));
			});
		}

		test('does not flush a move batch for unrelated interleaved moves', async () => {
			const other = add(service.roots[0], 'other', true);
			const events = [moveEvent(add(source, 'a')), moveEvent(add(source, 'b'))];
			const operation = batch(events);
			await fire(willRun, operation);
			fileService.fireAfterOperation(events[0]);
			fileService.fireAfterOperation(moveEvent(add(other, 'unrelated')));
			const immediate = [...refreshes];
			fileService.fireAfterOperation(events[1]);
			await finish(didRun, operation);

			assert.deepStrictEqual({ immediate, refreshes }, {
				immediate: [{ name: 'other', recursive: false }],
				refreshes: [
					{ name: 'other', recursive: false }, { name: 'target', recursive: false },
					{ name: 'source', recursive: false }, { name: 'target', recursive: false },
				],
			});
		});

		for (const moveDirectory of [false, true]) {
			test(`moving a ${moveDirectory ? 'directory' : 'nest parent'} clears stale nested command targets`, () => {
				const parent = add(source, 'a.ts');
				const sibling = add(source, 'a.js');
				parent.nestedChildren = [sibling];
				sibling.nestedParent = parent;
				service.registerView(new class extends mock<IExplorerView>() {
					override getContext() { return [parent]; }
					override isItemCollapsed() { return true; }
				});
				const project = new ExplorerItem(URI.file('/other'), fileService, configuration, NullFilesConfigurationService, undefined, true);
				(moveDirectory ? source : parent).move(project);
				assert.deepStrictEqual({ targets: service.getContext(true).map(item => item.name), nested: !!sibling.nestedParent }, {
					targets: ['a.ts'], nested: false
				});
			});
		}

		test('does not delay file operation completion while Explorer refreshes moved parents', async () => {
			const nestedParent = add(source, 'nest.ts');
			const child = add(source, 'child.ts');
			child.nestedParent = nestedParent;
			const events = [moveEvent(child), moveEvent(add(source, 'other.ts'))];
			const operation = batch(events);
			await fire(willRun, operation);
			const rendered = new DeferredPromise<void>();
			refresh = () => rendered.p;
			events.forEach(event => fileService.fireAfterOperation(event));
			let finished = false;
			const completion = fire(didRun, operation).then(() => finished = true);
			await timeout(0);
			const beforeRender = { finished, refreshes: [...refreshes] };
			await rendered.complete();
			await completion;
			await settleViewWork();

			assert.deepStrictEqual({ beforeRender, refreshes }, {
				beforeRender: { finished: true, refreshes: [{ name: 'nest.ts', recursive: false }, { name: 'source', recursive: false }] },
				refreshes: [{ name: 'nest.ts', recursive: false }, { name: 'source', recursive: false }, { name: 'target', recursive: false }],
			});
		});

		for (const finishNestedFirst of [false, true]) {
			test(`keeps overlapping batches independent (nested finishes first: ${finishNestedFirst})`, async () => {
				const third = add(service.roots[0], 'third', true);
				const first = [moveEvent(add(source, 'a')), moveEvent(add(source, 'b'))];
				const second = [moveEvent(add(source, 'c'), third), moveEvent(add(source, 'd'), third)];
				const operations = [batch(first), batch(second)];
				await fire(willRun, operations[0]);
				await fire(willRun, operations[1]);
				first.forEach(event => fileService.fireAfterOperation(event));
				second.forEach(event => fileService.fireAfterOperation(event));
				const order = finishNestedFirst ? [1, 0] : [0, 1];
				await finish(didRun, operations[order[0]]);
				const intermediate = [...refreshes];
				await finish(didRun, operations[order[1]]);

				assert.deepStrictEqual({ intermediate, refreshes, counts: [source.children.size, target.children.size, third.children.size] }, {
					intermediate: [{ name: 'source', recursive: false }, { name: finishNestedFirst ? 'third' : 'target', recursive: false }],
					refreshes: order.flatMap(index => [{ name: 'source', recursive: false }, { name: index ? 'third' : 'target', recursive: false }]),
					counts: [0, 2, 2],
				});
			});
		}

		test('flushes partial failures and handles later events without a batch', async () => {
			const events = [moveEvent(add(source, 'a')), moveEvent(add(source, 'b'))];
			const operation = batch(events);
			await fire(willRun, operation);
			fileService.fireAfterOperation(events[0]);
			await finish(didFail, operation);
			const afterFailure = [...refreshes];
			fileService.fireAfterOperation(events[1]);
			await settleViewWork();

			assert.deepStrictEqual({ afterFailure, refreshes, names: [...target.children.keys()].sort() }, {
				afterFailure: [{ name: 'source', recursive: false }, { name: 'target', recursive: false }],
				refreshes: [false, false].flatMap(() => [{ name: 'source', recursive: false }, { name: 'target', recursive: false }]),
				names: ['a', 'b'],
			});
		});

		test('does not retain an empty failed batch or delay single-file moves', async () => {
			const events = [moveEvent(add(source, 'a')), moveEvent(add(source, 'b'))];
			const cancelled = batch(events);
			await fire(willRun, cancelled);
			await fire(didFail, cancelled);
			const single = batch([events[0]]);
			await fire(willRun, single);
			fileService.fireAfterOperation(events[0]);
			const immediate = [...refreshes];
			await finish(didRun, single);

			assert.deepStrictEqual({ immediate, refreshes }, {
				immediate: [{ name: 'source', recursive: false }],
				refreshes: [{ name: 'source', recursive: false }, { name: 'target', recursive: false }],
			});
		});

		for (const failure of [false, true]) {
			test(`updates Explorer after a bulk edit ${failure ? 'rejects a partial failure' : 'stops on cancellation'}`, async () => {
				const tokenSource = store.add(new CancellationTokenSource());
				const error = new Error('move failed');
				const events = [moveEvent(add(source, 'a')), moveEvent(add(source, 'b'))];
				instantiation.stub(IWorkingCopyFileService, {
					move: async operations => {
						const operation = batch(events);
						await fire(willRun, operation);
						for (const { file } of operations) {
							fileService.fireAfterOperation(new FileOperationEvent(file.source, FileOperation.MOVE, createFileStat(file.target)));
							if (failure) {
								await fire(didFail, operation);
								throw error;
							}
						}
						tokenSource.cancel();
						await fire(didRun, operation);
						return operations.map(operation => createFileStat(operation.file.target));
					},
					copy: async () => assert.fail('The next operation group must not run'),
				});
				const edits = [
					...events.map(event => new ResourceFileEdit(event.resource, event.target!.resource)),
					new ResourceFileEdit(joinPath(source.resource, 'copy'), joinPath(target.resource, 'copy'), { copy: true }),
				];
				const bulk = instantiation.createInstance(BulkFileEdits, 'Move', 'move', new UndoRedoGroup(), undefined, false, Progress.None, tokenSource.token, edits);
				if (failure) {
					await assert.rejects(bulk.apply(), candidate => candidate === error);
				} else {
					await bulk.apply();
				}
				await settleViewWork();

				assert.deepStrictEqual({ source: [...source.children.keys()], target: [...target.children.keys()], refreshes }, {
					source: failure ? ['b'] : [],
					target: failure ? ['a'] : ['a', 'b'],
					refreshes: [{ name: 'source', recursive: false }, { name: 'target', recursive: false }],
				});
			});
		}

		test('matches file operation resources using URI identity', async () => {
			const events = [moveEvent(add(source, 'a')), moveEvent(add(source, 'b'))];
			const operation = batch(events);
			await fire(willRun, {
				...operation, files: operation.files.map(file => ({
					source: file.source!.with({ path: file.source!.path.toUpperCase() }),
					target: file.target.with({ path: file.target.path.toUpperCase() }),
				}))
			});
			events.forEach(event => fileService.fireAfterOperation(event));
			const during = [...refreshes];
			await finish(didRun, operation);

			assert.deepStrictEqual({ during, refreshes }, {
				during: [],
				refreshes: [{ name: 'source', recursive: false }, { name: 'target', recursive: false }],
			});
		});

		test('joins matching events to every overlapping operation', async () => {
			const events = [moveEvent(add(source, 'a')), moveEvent(add(source, 'b'))];
			const first = batch(events);
			const second = batch(events);
			await fire(willRun, first);
			await fire(willRun, second);
			events.forEach(event => fileService.fireAfterOperation(event));
			await finish(didRun, second);
			const firstCompletion = [...refreshes];
			await finish(didFail, first);

			assert.deepStrictEqual({ firstCompletion, refreshes }, {
				firstCompletion: [{ name: 'source', recursive: false }, { name: 'target', recursive: false }],
				refreshes: [false, false].flatMap(() => [{ name: 'source', recursive: false }, { name: 'target', recursive: false }]),
			});
		});

		test('refreshes distinct model parents even when they represent the same URI', async () => {
			const duplicateRoot = new ExplorerItem(service.roots[0].resource, fileService, configuration, NullFilesConfigurationService, undefined, true);
			service.roots.push(duplicateRoot);
			const duplicateSource = add(duplicateRoot, 'source', true);
			const duplicateTarget = add(duplicateRoot, 'target', true);
			const events = ['a', 'b'].map(name => {
				add(duplicateSource, name);
				return moveEvent(add(source, name));
			});
			const operation = batch(events);
			await fire(willRun, operation);
			events.forEach(event => fileService.fireAfterOperation(event));
			await finish(didRun, operation);

			assert.deepStrictEqual({
				counts: [source.children.size, target.children.size, duplicateSource.children.size, duplicateTarget.children.size],
				refreshes,
			}, {
				counts: [0, 2, 0, 2],
				refreshes: [
					{ name: 'source', recursive: false }, { name: 'source', recursive: false },
					{ name: 'target', recursive: false }, { name: 'target', recursive: false },
				],
			});
		});

		test('preserves folder descendants, renames and recursive nesting refreshes', async () => {
			configuration.getValue<{ fileNesting: { enabled: boolean } }>('explorer')!.fileNesting.enabled = true;
			const folder = add(source, 'folder', true);
			const descendant = add(folder, 'child.ts');
			const events = [moveEvent(add(source, 'old.ts'), source, 'new.ts'), moveEvent(folder)];
			const operation = batch(events);
			await fire(willRun, operation);
			events.forEach(event => fileService.fireAfterOperation(event));
			await finish(didRun, operation);

			assert.deepStrictEqual({
				source: [...source.children.keys()],
				target: [...target.children.keys()],
				descendant: descendant.resource.path,
				refreshes
			}, {
				source: ['new.ts'],
				target: ['folder'],
				descendant: joinPath(target.resource, 'folder', 'child.ts').path,
				refreshes: [{ name: 'source', recursive: true }, { name: 'target', recursive: true }],
			});
		});

		test('keeps copy, delete and external file changes responsive during a move batch', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const events = [moveEvent(add(source, 'a')), moveEvent(add(source, 'b'))];
			const operation = batch(events);
			await fire(willRun, operation);
			const copy = moveEvent(add(source, 'copy'));
			fileService.fireAfterOperation(new FileOperationEvent(copy.resource, FileOperation.COPY, copy.target!));
			await timeout(0);
			fileService.fireAfterOperation(new FileOperationEvent(copy.target!.resource, FileOperation.DELETE));
			await timeout(0);
			fileService.fireFileChanges(new FileChangesEvent([{ resource: joinPath(source.resource, 'external'), type: FileChangeType.ADDED }], false));
			await timeout(500);
			await fire(didFail, operation);

			assert.deepStrictEqual(refreshes, [
				{ name: 'target', recursive: false },
				{ name: 'target', recursive: false },
				{ name: undefined, recursive: true },
			]);
		}));

		test('attempts every parent refresh and releases failed batch state', async () => {
			const events = [moveEvent(add(source, 'a')), moveEvent(add(source, 'b'))];
			const operation = batch(events);
			await fire(willRun, operation);
			events.forEach(event => fileService.fireAfterOperation(event));
			const error = new Error('refresh failed');
			const errors: unknown[] = [];
			const originalErrorHandler = errorHandler.getUnexpectedErrorHandler();
			setUnexpectedErrorHandler(candidate => errors.push(candidate));
			try {
				refresh = async () => { throw error; };
				await finish(didRun, operation);
			} finally {
				setUnexpectedErrorHandler(originalErrorHandler);
			}
			refresh = undefined;
			const afterFailure = [...refreshes];
			fileService.fireAfterOperation(moveEvent(add(source, 'late')));
			await settleViewWork();

			assert.deepStrictEqual({ afterFailure, refreshes, errors }, {
				afterFailure: [{ name: 'source', recursive: false }, { name: 'target', recursive: false }],
				refreshes: [false, false].flatMap(() => [{ name: 'source', recursive: false }, { name: 'target', recursive: false }]),
				errors: [error],
			});
		});

		test('disposal clears pending batches and prevents asynchronous refresh continuations', async () => {
			const child = add(source, 'child');
			child.nestedParent = add(source, 'nest');
			const events = [moveEvent(child), moveEvent(add(source, 'other'))];
			const operation = batch(events);
			await fire(willRun, operation);
			events.forEach(event => fileService.fireAfterOperation(event));
			service.dispose();
			await finish(didRun, operation);
			fileService.fireAfterOperation(moveEvent(add(source, 'late')));
			await settleViewWork();

			assert.deepStrictEqual(refreshes, []);
		});

		test('disposal during a flush prevents further view work', async () => {
			const events = [moveEvent(add(source, 'a')), moveEvent(add(source, 'b'))];
			const operation = batch(events);
			await fire(willRun, operation);
			events.forEach(event => fileService.fireAfterOperation(event));
			refresh = async () => service.dispose();
			await finish(didRun, operation);

			assert.deepStrictEqual(refreshes, [{ name: 'source', recursive: false }]);
		});
	});

	for (const isSessionsWindow of [false, true]) {
		test(`derives the view id from the application before and after view creation (sessions: ${isSessionsWindow})`, () => {
			const instantiation = workbenchInstantiationService({
				fileService: () => fileService,
				configurationService: () => new TestConfigurationService({ explorer: { autoReveal: false } }),
			}, store);
			instantiation.stub(IWorkbenchEnvironmentService, { isSessionsWindow });
			const service = store.add(instantiation.createInstance(ExplorerService));
			const before = service.getViewId();
			service.registerView(new class extends mock<IExplorerView>() {
				override readonly id = 'registered.explorer';
			});
			const expected = isSessionsWindow ? SESSIONS_FILES_VIEW_ID : VIEW_ID;
			assert.deepStrictEqual({ before, after: service.getViewId() }, { before: expected, after: expected });
		});
	}

	test('refreshes on window focus when not editing', () => {
		focusChanged.fire(false);
		const afterBlur = [...calls];
		focusChanged.fire(true);

		assert.deepStrictEqual({ afterBlur, afterFocus: calls }, { afterBlur: [], afterFocus: ['refresh'] });
	});

	for (const focusBeforeRender of [true, false]) {
		test(`defers focus refresh ${focusBeforeRender ? 'before' : 'after'} rendering the input`, async () => {
			focusDuringRender = focusBeforeRender;
			await explorerService.setEditable(item, editableData);
			if (!focusBeforeRender) {
				focusChanged.fire(true);
			}
			const whileEditing = {
				calls: [...calls],
				editable: explorerService.isEditable(item),
				children: [...explorerService.roots[0].children.values()],
			};

			await explorerService.setEditable(item, null);

			assert.deepStrictEqual({ whileEditing, calls, editable: explorerService.isEditable(undefined) }, {
				whileEditing: { calls: ['start editing'], editable: true, children: [item] },
				calls: ['start editing', 'finish editing', 'refresh'],
				editable: false,
			});
		});
	}

	test('coalesces deferred focus refreshes and clears them after editing', async () => {
		await explorerService.setEditable(item, editableData);
		focusChanged.fire(true);
		focusChanged.fire(false);
		focusChanged.fire(true);
		await explorerService.setEditable(item, null);
		await explorerService.setEditable(item, editableData);
		focusChanged.fire(false);
		await explorerService.setEditable(item, null);

		assert.deepStrictEqual(calls, ['start editing', 'finish editing', 'refresh', 'start editing', 'finish editing']);
	});

	test('still allows an explicit refresh while editing', async () => {
		await explorerService.setEditable(item, editableData);
		await explorerService.refresh(false);

		assert.deepStrictEqual(calls, ['start editing', 'refresh']);
	});

	test('changing layouts cancels the displaced edit before replacing the tree input', async () => {
		const inputChanged = new DeferredPromise<void>();
		explorerService.registerView(new class extends mock<IExplorerView>() {
			override async setEditable() { }
			override async setTreeInput() {
				calls.push('input');
				await inputChanged.complete();
			}
		});
		await explorerService.setEditable(file, {
			validationMessage: () => null,
			onFinish: async (_, success) => {
				await explorerService.setEditable(file, null);
				calls.push(success ? 'save' : 'cancel');
			}
		});
		await configurationService.setUserConfiguration('explorer.workspaceFolderLayout', 'nested');
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === 'explorer.workspaceFolderLayout' }));
		await inputChanged.p;
		assert.deepStrictEqual({ calls, editing: explorerService.isEditable(undefined) }, { calls: ['cancel', 'input'], editing: false });
	});

	test('cancels the replaced edit session when another item starts editing', async () => {
		const root = explorerService.roots[0];
		const finished: { value: string; success: boolean }[] = [];
		await explorerService.setEditable(item, {
			validationMessage: () => null,
			onFinish: async (value, success) => {
				finished.push({ value, success });
				root.removeChild(item);
				await explorerService.setEditable(item, null);
			},
		});
		// Queues a refresh, which must wait until the replacing session finishes
		focusChanged.fire(true);
		await explorerService.setEditable(file, editableData);
		// A late finish of the replaced session must not end the current one
		await explorerService.setEditable(item, null);
		const whileEditing = { finished, calls: [...calls], editingFile: explorerService.isEditable(file), children: [...root.children.keys()] };
		await explorerService.setEditable(file, null);

		assert.deepStrictEqual({ whileEditing, calls }, {
			whileEditing: {
				finished: [{ value: '', success: false }],
				calls: ['start editing', 'finish editing', 'start editing'],
				editingFile: true,
				children: [],
			},
			calls: ['start editing', 'finish editing', 'start editing', 'finish editing', 'refresh'],
		});
	});

	test('cancels the edit session when the view fails to start editing', async () => {
		const root = explorerService.roots[0];
		const finished: { value: string; success: boolean }[] = [];
		failToStartEditing = true;
		await explorerService.setEditable(item, {
			validationMessage: () => null,
			onFinish: async (value, success) => {
				finished.push({ value, success });
				root.removeChild(item);
				await explorerService.setEditable(item, null);
			},
		});

		assert.deepStrictEqual({ finished, calls, editing: explorerService.isEditable(undefined), children: [...root.children.keys()] }, {
			finished: [{ value: '', success: false }],
			calls: ['start editing', 'finish editing'],
			editing: false,
			children: [],
		});
	});

	test('reveal and external changes cross a capped ancestor but respect nested project boundaries', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const repo = URI.file('/repo');
		const dependencies = joinPath(repo, 'node_modules');
		const project = joinPath(dependencies, 'app');
		const target = joinPath(project, 'main.ts');
		const excluded = joinPath(project, 'node_modules', 'library.ts');
		const configuration = new TestConfigurationService({ explorer: { workspaceFolderLayout: 'nested', autoRevealExclude: { '**/node_modules': true }, fileNesting: { enabled: false } } });
		const instantiation = workbenchInstantiationService({ configurationService: () => configuration, fileService: () => fileService }, store);
		instantiation.stub(IWorkspaceContextService, new TestContextService(testWorkspace(repo, project)));
		instantiation.stub(IHostService, { onDidChangeFocus: focusChanged.event });
		instantiation.stub(IBulkEditService, {});
		const service = store.add(instantiation.createInstance(ExplorerService));
		const selected: URI[] = [];
		service.registerView(new class extends mock<IExplorerView>() {
			override async refresh(): Promise<void> { }
			override isItemVisible() { return true; }
			override hasPhantomElements() { return false; }
			override async selectResource(resource: URI | undefined): Promise<void> {
				if (resource) {
					selected.push(resource);
				}
			}
		});
		const inner = createFileStat(dirname(excluded), false, false, true, false, [{ resource: excluded }]);
		const app = { ...createFileStat(project, false, false, true), children: [createFileStat(target), inner] };
		const outer = { ...createFileStat(dependencies, false, false, true), childrenLimitExceeded: true };
		fileService.resolve = async resource => extUriIgnorePathCase.isEqual(resource, project) ? app : { ...createFileStat(repo, false, false, true), children: [outer] };
		await service.select(target, true);
		service.roots[0].forgetChildren();
		await service.roots[0].fetchChildren(SortOrder.Default);
		await service.select(target, 'force');
		await service.select(excluded, true);
		const before = !!service.findClosest(target);
		fileService.fireFileChanges(new FileChangesEvent([{ resource: target, type: FileChangeType.DELETED }], false));
		await timeout(500);
		const after = service.findClosest(target);
		await service.roots[0].fetchChildren(SortOrder.Default);
		service.roots[0].getChild('node_modules')!.ensureWorkspaceFolderChildren();
		const link = service.findClosest(project);
		fileService.fireFileChanges(new FileChangesEvent([{ resource: project, type: FileChangeType.ADDED }], false));
		await timeout(500);
		assert.deepStrictEqual({ selected, before, after, link: !!link?.isReadonly, stale: service.findClosest(project) === link }, {
			selected: [target, target], before: true, after: null, link: true, stale: false
		});
	}));

	test('reveals files below an explicitly expanded large folder without bypassing limits on its children', async () => {
		const root = explorerService.roots[0];
		const config = new TestConfigurationService({ explorer: { fileNesting: { enabled: false } } });
		const large = new ExplorerItem(joinPath(root.resource, 'large'), fileService, config, NullFilesConfigurationService, root, true);
		root.addChild(large);
		const nested = joinPath(large.resource, 'nested');
		const oversized = joinPath(large.resource, 'oversized');
		const target = joinPath(nested, 'file.txt');
		fileService.resolve = async (resource: URI, options?: IResolveFileOptions) => {
			if (extUriIgnorePathCase.isEqual(resource, nested)) {
				return createFileStat(resource, false, false, true, false, [{ resource: target }]);
			}
			if (options?.maxChildren !== undefined) {
				return { ...createFileStat(resource, false, false, true), childrenLimitExceeded: true };
			}
			return createFileStat(resource, false, false, true, false, [nested, oversized].map(resource => ({ resource, isFile: false, isDirectory: true })));
		};
		const selected: URI[] = [];
		explorerService.registerView(new class extends mock<IExplorerView>() {
			override async refresh(): Promise<void> { }
			override async selectResource(resource: URI | undefined): Promise<void> {
				if (resource) {
					selected.push(resource);
				}
			}
		});

		await large.fetchChildren(SortOrder.Default);
		assert.ok(large.allowLargeFolder());
		await large.fetchChildren(SortOrder.Default);
		await explorerService.select(target, true);
		await explorerService.select(joinPath(oversized, 'hidden.txt'), 'force');

		assert.deepStrictEqual({ selected, guarded: large.getChild('oversized')?.childrenLimitExceeded }, { selected: [target], guarded: true });
	});

	test('excludes new item and large folder placeholders from the context of commands', () => {
		const warning = new LargeFolderExplorerItem(fileService, new TestConfigurationService(), NullFilesConfigurationService, explorerService.roots[0]);
		contextItems = [item, file, warning];
		// A nesting pattern such as `"file.txt": "*"` also nests the placeholder, which has an empty name
		file.nestedChildren = [item];

		assert.deepStrictEqual(explorerService.getContext(true), [file]);
	});

	test('defers file changes that were already queued when editing started', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		fileService.fireFileChanges(new FileChangesEvent([{ resource: joinPath(explorerService.roots[0].resource, 'external.txt'), type: FileChangeType.ADDED }], false));
		await explorerService.setEditable(item, editableData);
		await timeout(500);
		const whileEditing = [...calls];

		await explorerService.setEditable(item, null);
		await timeout(500);

		assert.deepStrictEqual({ whileEditing, calls }, {
			whileEditing: ['start editing'],
			calls: ['start editing', 'finish editing', 'refresh'],
		});
	}));

	test('refreshes when an empty root folder is deleted and restored', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const root = explorerService.roots[0].resource;
		fileService.fireFileChanges(new FileChangesEvent([{ resource: joinPath(dirname(root), 'outside-workspace'), type: FileChangeType.ADDED }], false));
		await timeout(500);
		const afterUnrelatedAdd = [...calls];

		explorerService.roots[0].forgetChildren();
		fileService.fireFileChanges(new FileChangesEvent([{ resource: root, type: FileChangeType.DELETED }], false));
		await timeout(500);
		fileService.fireFileChanges(new FileChangesEvent([{ resource: root, type: FileChangeType.ADDED }], false));
		await timeout(500);

		assert.deepStrictEqual({ afterUnrelatedAdd, calls }, { afterUnrelatedAdd: [], calls: ['refresh', 'refresh'] });
	}));

	for (const query of ['', 'ref=main']) {
		test(`only checks the visibility of items on the path to a deleted file (query: '${query}')`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const configurationService = new TestConfigurationService();
			const add = (parent: ExplorerItem, name: string, isDirectory: boolean) => {
				const child = new ExplorerItem(joinPath(parent.resource, name), fileService, configurationService, NullFilesConfigurationService, parent, isDirectory);
				child._isDirectoryResolved = isDirectory;
				parent.addChild(child);
				return child;
			};
			const root = explorerService.roots[0];
			const folder = add(root, 'folder', true);
			folder.resource = folder.resource.with({ query });
			add(root, 'other.txt', false);
			add(folder, 'a.txt', false);
			const deleted = add(folder, 'b.txt', false);

			fileService.fireFileChanges(new FileChangesEvent([{ resource: deleted.resource, type: FileChangeType.DELETED }], false));
			await timeout(500);

			assert.deepStrictEqual({ visibilityChecks, calls }, { visibilityChecks: ['folder', 'b.txt'], calls: ['refresh'] });
		}));
	}
});
