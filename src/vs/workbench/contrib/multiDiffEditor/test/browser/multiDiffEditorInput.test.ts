/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert, { strictEqual } from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationError, errorHandler, setUnexpectedErrorHandler } from '../../../../../base/common/errors.js';
import { Emitter, Event, ValueWithChangeEvent } from '../../../../../base/common/event.js';
import { DisposableStore, IReference, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, observableFromValueWithChangeEvent, observableValue, ValueWithChangeEventFromObservable, waitForState } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IDiffProviderFactoryService } from '../../../../../editor/browser/widget/diffEditor/diffProviderFactoryService.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { ITextResourceConfigurationChangeEvent, ITextResourceConfigurationService } from '../../../../../editor/common/services/textResourceConfiguration.js';
import { TestDiffProviderFactoryService } from '../../../../../editor/test/browser/diff/testDiffProviderFactoryService.js';
import { createCodeEditorServices } from '../../../../../editor/test/browser/testCodeEditor.js';
import { instantiateTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { FileChangesEvent, FileChangeType } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { EditorResourceAccessor } from '../../../../common/editor.js';
import { ITextFileEditorModelManager, ITextFileService, TextFileOperationError, TextFileOperationResult } from '../../../../services/textfile/common/textfiles.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { TestFileService } from '../../../../test/common/workbenchTestServices.js';
import { IDocumentDiffItemWithMultiDiffEditorItem, MultiDiffEditorInput, MultiDiffEditorSerializer, ResourceConfigurationEventDispatcher } from '../../browser/multiDiffEditorInput.js';
import { IMultiDiffSourceResolverService, MultiDiffEditorItem, MultiDiffSourceResolverService } from '../../browser/multiDiffSourceResolverService.js';

suite('MultiDiffEditorInput', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('should multiplex resource configuration listeners', () => {
		let upstreamListeners = 0;
		const emitter = disposables.add(new Emitter<ITextResourceConfigurationChangeEvent>({
			onWillAddFirstListener: () => upstreamListeners++,
			onDidRemoveLastListener: () => upstreamListeners--,
		}));
		const dispatcher = new ResourceConfigurationEventDispatcher(emitter.event, resource => resource.toString());
		const store = disposables.add(new DisposableStore());
		const resources = Array.from({ length: 200 }, (_, index) => URI.file(`/workspace/file${index}.ts`));
		const changeCounts = resources.map(() => 0);

		for (let i = 0; i < resources.length; i++) {
			store.add(dispatcher.filteredEvent(resources[i])(() => changeCounts[i]++));
		}

		strictEqual(upstreamListeners, 1);

		emitter.fire({
			affectedKeys: new Set(['editor.fontSize']),
			affectsConfiguration: (resource, section) => section === 'editor' && resource?.toString() === resources[42].toString(),
		});

		strictEqual(changeCounts[42], 1);
		strictEqual(changeCounts.reduce((sum, value) => sum + value, 0), 1);

		emitter.fire({
			affectedKeys: new Set(['diffEditor.ignoreTrimWhitespace']),
			affectsConfiguration: (resource, section) => section === 'diffEditor' && resource?.toString() === resources[100].toString(),
		});

		strictEqual(changeCounts[100], 1);
		strictEqual(changeCounts.reduce((sum, value) => sum + value, 0), 2);

		store.clear();
		strictEqual(upstreamListeners, 0);
	});

	test('should support event disposables, thisArgs, duplicate listeners, and listener errors', () => {
		const originalErrorHandler = errorHandler.getUnexpectedErrorHandler();
		let unexpectedErrors = 0;
		setUnexpectedErrorHandler(() => unexpectedErrors++);

		try {
			let upstreamListeners = 0;
			const emitter = disposables.add(new Emitter<ITextResourceConfigurationChangeEvent>({
				onWillAddFirstListener: () => upstreamListeners++,
				onDidRemoveLastListener: () => upstreamListeners--,
			}));
			const dispatcher = new ResourceConfigurationEventDispatcher(emitter.event, resource => resource.toString());
			const store = disposables.add(new DisposableStore());
			const resource = URI.file('/workspace/file.ts');
			const event = dispatcher.filteredEvent(resource);

			let duplicateCalls = 0;
			const duplicateListener = () => duplicateCalls++;
			event(duplicateListener, undefined, store);
			event(duplicateListener, undefined, store);

			const thisArg = { calls: 0 };
			event(function (this: typeof thisArg) {
				this.calls++;
			}, thisArg, store);

			let listenerAfterErrorCalls = 0;
			event(() => {
				throw new Error('expected');
			}, undefined, store);
			event(() => listenerAfterErrorCalls++, undefined, store);

			strictEqual(upstreamListeners, 1);

			emitter.fire({
				affectedKeys: new Set(['editor.fontSize']),
				affectsConfiguration: (changedResource, section) => section === 'editor' && changedResource?.toString() === resource.toString(),
			});

			strictEqual(duplicateCalls, 2);
			strictEqual(thisArg.calls, 1);
			strictEqual(unexpectedErrors, 1);
			strictEqual(listenerAfterErrorCalls, 1);

			store.clear();
			strictEqual(upstreamListeners, 0);
		} finally {
			setUnexpectedErrorHandler(originalErrorHandler);
		}
	});

	test('document inputs watch the source until disposed and restore from disk', async () => {
		const resource = URI.file('/repo/review.multiDiff.json');
		const changes = disposables.add(new Emitter<FileChangesEvent>());
		let watchers = 0;
		const files = new class extends TestFileService {
			override createWatcher() {
				watchers++;
				return { onDidChange: changes.event, dispose: () => watchers-- };
			}
		}();
		const services = workbenchInstantiationService({ fileService: () => files }, disposables);
		services.stub(IMultiDiffSourceResolverService, new MultiDiffSourceResolverService());
		files.setContent('{');
		const input = disposables.add(MultiDiffEditorInput.fromDocument(resource, services));
		await assert.rejects(input.getViewModel(), /not valid JSON/);
		assert.strictEqual(watchers, 0);
		files.setContent('{"items":[]}');
		await input.getViewModel();
		assert.strictEqual(watchers, 1);
		const names = [input.getName()];
		const changed = Event.toPromise(input.onDidChangeLabel);
		files.setContent('{"title":"Updated","items":[]}');
		changes.fire(new FileChangesEvent([{ resource, type: FileChangeType.UPDATED }], false));
		await changed;
		names.push(input.getName());
		const serializer = new MultiDiffEditorSerializer();
		const serialized = serializer.serialize(input)!;
		input.dispose();
		assert.strictEqual(watchers, 0);
		files.setContent('{"title":"Restored","items":[]}');
		const restored = disposables.add(serializer.deserialize(services, serialized)!);
		assert.ok(restored instanceof MultiDiffEditorInput);
		await restored.getViewModel();
		names.push(restored.getName());
		const target = restored.toUntyped();
		assert.deepStrictEqual({ names, resource: EditorResourceAccessor.getCanonicalUri(target)?.toString(), override: target?.options?.override }, {
			names: ['review (0 files)', 'Updated (0 files)', 'Restored (0 files)'],
			resource: resource.toString(),
			override: MultiDiffEditorInput.documentEditorId,
		});
	});

	test('decodes UTF-16 documents and follows a move to a new folder', async () => {
		const files = new class extends TestFileService {
			override async readFile(resource: URI) {
				const text = '\uFEFF{"title":"Résumé","items":[]}';
				const value = VSBuffer.wrap(Uint8Array.from([...text].flatMap(c => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8])));
				return { ...await super.readFile(resource), value };
			}
		}();
		const services = workbenchInstantiationService({ fileService: () => files }, disposables);
		services.stub(IMultiDiffSourceResolverService, new MultiDiffSourceResolverService());
		const input = disposables.add(MultiDiffEditorInput.fromDocument(URI.file('/repo/review.multiDiff.json'), services));
		await input.getViewModel();
		const target = URI.file('/moved/review.multiDiff.json');
		const move = await input.rename(1, target);
		assert.deepStrictEqual({ title: input.getName(), move }, { title: 'Résumé (0 files)', move: { editor: { resource: target } } });
	});

	test('an uncorrelated save changing only goToFile updates the rendered item', async () => {
		const resource = URI.parse('demo:/review.multiDiff.json');
		const files = new TestFileService();
		const services = workbenchInstantiationService({ fileService: () => files }, disposables);
		services.stub(IMultiDiffSourceResolverService, new MultiDiffSourceResolverService());
		services.stub(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
		const modelService = services.get(ITextModelService);
		const before = disposables.add(await modelService.createSyntheticDocument('before', null));
		const after = disposables.add(await modelService.createSyntheticDocument('after', null));
		const original = before.object.textEditorModel.uri.toString();
		const modified = after.object.textEditorModel.uri.toString();
		const setTarget = (goToFile: string) => files.setContent(JSON.stringify({ items: [{ original, modified, goToFile }] }));
		setTarget('first.txt');
		const input = disposables.add(MultiDiffEditorInput.fromDocument(resource, services));
		const vm = await input.getViewModel();
		const target = derived(reader => {
			const item = vm.items.read(reader)[0]?.documentDiffItem as IDocumentDiffItemWithMultiDiffEditorItem | undefined;
			return item?.multiDiffEditorItem.goToFileUri?.path;
		});
		const first = target.get();
		setTarget('second.txt');
		files.fireFileChanges(new FileChangesEvent([{ resource, type: FileChangeType.UPDATED }], false));
		await waitForState(target, path => path === '/second.txt');
		assert.deepStrictEqual([first, target.get()], ['/first.txt', '/second.txt']);

		const released = Promise.all([before, after].map(ref => Event.toPromise(ref.object.textEditorModel.onWillDispose)));
		input.dispose();
		before.dispose();
		after.dispose();
		await released;
	});

	test('updates its name from the resolved source label', async () => {
		const sourceLabel = observableValue('sourceLabel', 'Current Turn Changes');
		const sourceResolverService = new class extends mock<IMultiDiffSourceResolverService>() {
			override resolve() {
				return Promise.resolve({
					resources: ValueWithChangeEvent.const([]),
					label: new ValueWithChangeEventFromObservable(sourceLabel),
				});
			}
		}();
		const textFileService = new class extends mock<ITextFileService>() {
			override readonly files = new class extends mock<ITextFileEditorModelManager>() {
				override readonly onDidChangeDirty = Event.None;
			}();
		}();
		const input = disposables.add(new MultiDiffEditorInput(
			URI.parse('multi-diff-editor:test'),
			'Fallback',
			undefined,
			false,
			new class extends mock<ITextModelService>() { }(),
			new class extends mock<ITextResourceConfigurationService>() { }(),
			createCodeEditorServices(disposables),
			sourceResolverService,
			textFileService,
		));
		await input.getViewModel();

		const names = [input.getName()];
		disposables.add(input.onDidChangeLabel(() => names.push(input.getName())));
		sourceLabel.set('Last Turn Changes', undefined);

		assert.deepStrictEqual(names, [
			'Current Turn Changes (0 files)',
			'Last Turn Changes (0 files)',
		]);
	});

	test('disposes models that finish resolving after input disposal', async () => {
		const referenceRequested = new DeferredPromise<void>();
		const referenceResult = new DeferredPromise<IReference<IResolvedTextEditorModel>>();
		let referenceDisposed = false;
		const textModelService = new class extends mock<ITextModelService>() {
			override createModelReference() {
				void referenceRequested.complete();
				return referenceResult.p;
			}
		}();
		const textFileService = new class extends mock<ITextFileService>() {
			override readonly files = new class extends mock<ITextFileEditorModelManager>() {
				override readonly onDidChangeDirty = Event.None;
			}();
		}();
		const input = disposables.add(new MultiDiffEditorInput(
			URI.parse('multi-diff-editor:test'),
			'Test',
			[new MultiDiffEditorItem(undefined, URI.parse('file:///modified.ts'), undefined)],
			false,
			textModelService,
			new class extends mock<ITextResourceConfigurationService>() { }(),
			new class extends mock<IInstantiationService>() { }(),
			new class extends mock<IMultiDiffSourceResolverService>() { }(),
			textFileService,
		));

		const viewModelPromise = input.getViewModel();
		await referenceRequested.p;
		input.dispose();
		await referenceResult.complete({
			object: new class extends mock<IResolvedTextEditorModel>() { }(),
			dispose: () => referenceDisposed = true,
		});

		await assert.rejects(viewModelPromise, CancellationError);
		assert.strictEqual(referenceDisposed, true);
	});

	for (const update of ['replace', 'remove', 'dispose'] as const) {
		test(`ignores stale document resolutions after ${update}`, async () => {
			const services = new ServiceCollection();
			services.set(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
			const instantiationService = createCodeEditorServices(disposables, services);
			const createResource = (name: string) => new MultiDiffEditorItem(
				URI.parse(`inmemory:/original/${name}.ts`),
				URI.parse(`inmemory:/modified/${name}.ts`),
				undefined,
			);
			const removed = createResource('removed');
			const slow = createResource('slow');
			const current = createResource('current');
			const resources = observableValue<readonly MultiDiffEditorItem[]>('resources', [removed]);
			const slowReferenceRequested = new DeferredPromise<void>();
			const slowReferenceReady = new DeferredPromise<void>();
			const releasedReferences: string[] = [];
			const textModelService = new class extends mock<ITextModelService>() {
				override async createModelReference(resource: URI): Promise<IReference<IResolvedTextEditorModel>> {
					if (resource.path.endsWith('/slow.ts')) {
						void slowReferenceRequested.complete();
						await slowReferenceReady.p;
					}
					const model = disposables.add(instantiateTextModel(instantiationService, resource.path, undefined, undefined, resource));
					const reference = disposables.add(toDisposable(() => {
						releasedReferences.push(resource.path);
						model.dispose();
					}));
					return {
						object: new class extends mock<IResolvedTextEditorModel>() {
							override readonly textEditorModel = model;
							override isReadonly() { return true; }
						}(),
						dispose: () => reference.dispose(),
					};
				}
			}();
			const input = disposables.add(new MultiDiffEditorInput(
				URI.parse('multi-diff-editor:test'),
				'Test',
				undefined,
				false,
				textModelService,
				new class extends mock<ITextResourceConfigurationService>() {
					override readonly onDidChangeConfiguration = Event.None;
					override getValue<T>(): T { return {} as T; }
				}(),
				instantiationService,
				new class extends mock<IMultiDiffSourceResolverService>() {
					override resolve() {
						return Promise.resolve({ resources: new ValueWithChangeEventFromObservable(resources) });
					}
				}(),
				new class extends mock<ITextFileService>() {
					override readonly files = new class extends mock<ITextFileEditorModelManager>() {
						override readonly onDidChangeDirty = Event.None;
					}();
				}(),
			));
			const viewModel = await input.getViewModel();
			const documents = observableFromValueWithChangeEvent(input, viewModel.model.documents);
			const publishedDocuments: string[][] = [];
			disposables.add(autorun(reader => {
				const value = documents.read(reader);
				if (value !== 'loading') {
					publishedDocuments.push(value.map(document => document.object.modified!.uri.path));
				}
			}));

			resources.set([removed, slow], undefined);
			await slowReferenceRequested.p;
			if (update === 'dispose') {
				input.dispose();
			} else {
				resources.set(update === 'replace' ? [current] : [], undefined);
				await waitForState(documents, value => value !== 'loading' && (update === 'replace'
					? value.length === 1 && value[0].object.modified?.uri.path === current.modifiedUri!.path
					: value.length === 0));
				await viewModel.waitForDiffOr1s();
			}

			await slowReferenceReady.complete();
			await timeout(0);

			assert.deepStrictEqual({
				publishedDocuments,
				releasedReferences: releasedReferences.sort(),
			}, {
				publishedDocuments: [
					['/modified/removed.ts'],
					...(update === 'dispose' ? [] : [update === 'replace' ? ['/modified/current.ts'] : []]),
				],
				releasedReferences: ['/modified/removed.ts', '/modified/slow.ts', '/original/removed.ts', '/original/slow.ts'],
			});
		});
	}

	for (const outcome of ['resolve', 'fail'] as const) {
		test(`resolves documents of resources set after its view model, until all of them settle (${outcome})`, async () => {
			const services = new ServiceCollection();
			services.set(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
			const instantiationService = createCodeEditorServices(disposables, services);
			const resources = observableValue<readonly MultiDiffEditorItem[]>('resources', []);
			const references = new DeferredPromise<void>();
			const textModelService = new class extends mock<ITextModelService>() {
				override async createModelReference(resource: URI): Promise<IReference<IResolvedTextEditorModel>> {
					await references.p;
					if (outcome === 'fail') {
						throw new Error(`cannot resolve ${resource.path}`);
					}
					const model = disposables.add(instantiateTextModel(instantiationService, resource.path, undefined, undefined, resource));
					return {
						object: new class extends mock<IResolvedTextEditorModel>() {
							override readonly textEditorModel = model;
							override isReadonly() { return true; }
						}(),
						dispose: () => model.dispose(),
					};
				}
			}();
			const input = disposables.add(new MultiDiffEditorInput(
				URI.parse('multi-diff-editor:test'),
				'Test',
				undefined,
				false,
				textModelService,
				new class extends mock<ITextResourceConfigurationService>() {
					override readonly onDidChangeConfiguration = Event.None;
					override getValue<T>(): T { return {} as T; }
				}(),
				instantiationService,
				new class extends mock<IMultiDiffSourceResolverService>() {
					override resolve() {
						return Promise.resolve({ resources: new ValueWithChangeEventFromObservable(resources) });
					}
				}(),
				new class extends mock<ITextFileService>() {
					override readonly files = new class extends mock<ITextFileEditorModelManager>() {
						override readonly onDidChangeDirty = Event.None;
					}();
				}(),
			));
			const errors: unknown[] = [];
			const previousErrorHandler = errorHandler.getUnexpectedErrorHandler();
			setUnexpectedErrorHandler(error => errors.push(error));
			try {
				const viewModel = await input.getViewModel();
				// Whether it shows no diffs while those of its resources still resolve: their documents, then their diffs.
				const pending: boolean[] = [];
				disposables.add(autorun(reader => {
					const value = viewModel.items.read(reader).length === 0 && (input.isResolvingDocuments.read(reader) || viewModel.isLoading.read(reader));
					if (pending.at(-1) !== value) {
						pending.push(value);
					}
				}));
				resources.set([new MultiDiffEditorItem(URI.parse('inmemory:/original/a.ts'), URI.parse('inmemory:/modified/a.ts'), undefined)], undefined);
				const whileResolving = { resolving: input.isResolvingDocuments.get(), loading: viewModel.isLoading.get() };
				await references.complete();
				await waitForState(input.isResolvingDocuments, resolving => !resolving);
				await waitForState(viewModel.isLoading, loading => !loading);

				assert.deepStrictEqual({ whileResolving, pending, items: viewModel.items.get().length, errors: errors.length }, {
					// The view model keeps the documents of before, and is not loading, while it resolves the new ones.
					whileResolving: { resolving: true, loading: false },
					pending: [false, true, false],
					items: outcome === 'resolve' ? 1 : 0,
					errors: outcome === 'resolve' ? 0 : 1,
				});
			} finally {
				setUnexpectedErrorHandler(previousErrorHandler);
			}
		});
	}

	test('preserves explicit original line number setting values and updates', async () => {
		const originalUri = URI.parse('file:///original.ts');
		const modifiedUri = URI.parse('file:///modified.ts');
		const textModelService = new class extends mock<ITextModelService>() {
			override createModelReference(): Promise<IReference<IResolvedTextEditorModel>> {
				return Promise.reject(new TextFileOperationError('binary', TextFileOperationResult.FILE_IS_BINARY));
			}
		}();
		const configurationChanged = disposables.add(new Emitter<ITextResourceConfigurationChangeEvent>());
		let hideOriginalLineNumbers: boolean | null = null;
		const textResourceConfigurationService = new class extends mock<ITextResourceConfigurationService>() {
			override readonly onDidChangeConfiguration = configurationChanged.event;
			override getValue<T>(): T {
				return {
					editor: {},
					diffEditor: { hideOriginalLineNumbers },
				} as T;
			}
		}();
		const textFileService = new class extends mock<ITextFileService>() {
			override readonly files = new class extends mock<ITextFileEditorModelManager>() {
				override readonly onDidChangeDirty = Event.None;
			}();
		}();
		const services = new ServiceCollection();
		services.set(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
		const instantiationService = createCodeEditorServices(disposables, services);
		const input = disposables.add(new MultiDiffEditorInput(
			URI.parse('multi-diff-editor:test'),
			'Test',
			[new MultiDiffEditorItem(originalUri, modifiedUri, undefined)],
			false,
			textModelService,
			textResourceConfigurationService,
			instantiationService,
			new class extends mock<IMultiDiffSourceResolverService>() { }(),
			textFileService,
		));
		const viewModel = await input.getViewModel();
		const documentItem = viewModel.items.get()[0].documentDiffItem;
		const values = [documentItem.options?.hideOriginalLineNumbers];
		disposables.add(documentItem.onOptionsDidChange!(() => values.push(documentItem.options?.hideOriginalLineNumbers)));

		hideOriginalLineNumbers = false;
		configurationChanged.fire({
			affectedKeys: new Set(['diffEditor.hideOriginalLineNumbers']),
			affectsConfiguration: (_resource, section) => section === 'diffEditor',
		});
		hideOriginalLineNumbers = true;
		configurationChanged.fire({
			affectedKeys: new Set(['diffEditor.hideOriginalLineNumbers']),
			affectsConfiguration: (_resource, section) => section === 'diffEditor',
		});
		hideOriginalLineNumbers = null;
		configurationChanged.fire({
			affectedKeys: new Set(['diffEditor.hideOriginalLineNumbers']),
			affectsConfiguration: (_resource, section) => section === 'diffEditor',
		});

		assert.deepStrictEqual(values, [undefined, false, true, undefined]);
	});

	test('keeps binary resources in the multi diff model', async () => {
		const originalUri = URI.parse('file:///original.png');
		const modifiedUri = URI.parse('file:///modified.png');
		const textModelService = new class extends mock<ITextModelService>() {
			override createModelReference(): Promise<IReference<IResolvedTextEditorModel>> {
				return Promise.reject(new TextFileOperationError('binary', TextFileOperationResult.FILE_IS_BINARY));
			}
		}();
		const textResourceConfigurationService = new class extends mock<ITextResourceConfigurationService>() {
			override readonly onDidChangeConfiguration = Event.None;
			override getValue<T>(): T { return {} as T; }
		}();
		let saveCallCount = 0;
		const textFileService = new class extends mock<ITextFileService>() {
			override readonly files = new class extends mock<ITextFileEditorModelManager>() {
				override readonly onDidChangeDirty = Event.None;
			}();
			override save(): Promise<undefined> {
				saveCallCount++;
				return Promise.resolve(undefined);
			}
		}();
		const services = new ServiceCollection();
		services.set(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
		const instantiationService = createCodeEditorServices(disposables, services);
		const input = disposables.add(new MultiDiffEditorInput(
			URI.parse('multi-diff-editor:test'),
			'Test',
			[new MultiDiffEditorItem(originalUri, modifiedUri, undefined)],
			false,
			textModelService,
			textResourceConfigurationService,
			instantiationService,
			new class extends mock<IMultiDiffSourceResolverService>() { }(),
			textFileService,
		));

		const viewModel = await input.getViewModel();
		const item = viewModel.items.get()[0];
		await input.save(1);

		assert.deepStrictEqual({
			itemCount: viewModel.items.get().length,
			originalUri: item.originalUri?.toString(),
			modifiedUri: item.modifiedUri?.toString(),
			isBinary: item.isBinary,
			originalSourceUri: item.documentDiffItem.original?.uri.toString(),
			modifiedSourceUri: item.documentDiffItem.modified?.uri.toString(),
			hasOriginalTextModel: item.documentDiffItem.original?.textModel !== undefined,
			hasModifiedTextModel: item.documentDiffItem.modified?.textModel !== undefined,
			saveCallCount,
		}, {
			itemCount: 1,
			originalUri: originalUri.toString(),
			modifiedUri: modifiedUri.toString(),
			isBinary: true,
			originalSourceUri: originalUri.toString(),
			modifiedSourceUri: modifiedUri.toString(),
			hasOriginalTextModel: false,
			hasModifiedTextModel: false,
			saveCallCount: 0,
		});
	});
});
