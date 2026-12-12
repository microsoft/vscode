/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, raceCancellationError, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CancellationError, errorHandler, setUnexpectedErrorHandler } from '../../../../../base/common/errors.js';
import { Emitter, Event, ValueWithChangeEvent } from '../../../../../base/common/event.js';
import { IReference, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, observableFromValueWithChangeEvent, observableValue, ValueWithChangeEventFromObservable, waitForState } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IDiffProviderFactoryService } from '../../../../../editor/browser/widget/diffEditor/diffProviderFactoryService.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { ITextResourceConfigurationChangeEvent, ITextResourceConfigurationService } from '../../../../../editor/common/services/textResourceConfiguration.js';
import { TestDiffProviderFactoryService } from '../../../../../editor/test/browser/diff/testDiffProviderFactoryService.js';
import { createCodeEditorServices } from '../../../../../editor/test/browser/testCodeEditor.js';
import { instantiateTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { ETAG_DISABLED, IFileStreamContent, IReadFileStreamOptions, NotModifiedSinceFileOperationError } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { ITextFileEditorModelManager, ITextFileService, TextFileOperationError, TextFileOperationResult } from '../../../../services/textfile/common/textfiles.js';
import { MultiDiffEditorInput } from '../../browser/multiDiffEditorInput.js';
import { IMultiDiffSourceResolverService, MultiDiffEditorItem } from '../../browser/multiDiffSourceResolverService.js';
import { TestServiceAccessor, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { createFileStat, TestFileService } from '../../../../test/common/workbenchTestServices.js';

suite('MultiDiffEditorInput', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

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

	test('cancels resolving the source when the input is disposed', async () => {
		const token = new DeferredPromise<CancellationToken>();
		const sourceResolverService = new class extends mock<IMultiDiffSourceResolverService>() {
			override async resolve(_uri: URI, resolveToken: CancellationToken): Promise<never> {
				token.complete(resolveToken);
				return raceCancellationError(new Promise<never>(() => { }), resolveToken);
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
			undefined,
			false,
			new class extends mock<ITextModelService>() { }(),
			new class extends mock<ITextResourceConfigurationService>() { }(),
			createCodeEditorServices(disposables),
			sourceResolverService,
			textFileService,
		));

		const viewModel = assert.rejects(input.getViewModel(), new CancellationError());
		const { isCancellationRequested } = await token.p;
		input.dispose();
		await viewModel;

		assert.deepStrictEqual([isCancellationRequested, (await token.p).isCancellationRequested], [false, true]);
	});

	suite('reload', () => {

		const modifiedUri = URI.parse('file:///modified.ts');
		const item = new MultiDiffEditorItem(undefined, modifiedUri, undefined);

		let fileService: TestFileService & { onWillReturn: (() => Promise<void>) | undefined };
		let sourceResolverService: { calls: string[]; resources: readonly MultiDiffEditorItem[]; onWillReturn: (() => Promise<void>) | undefined };
		let accessor: TestServiceAccessor;
		let input: MultiDiffEditorInput;

		setup(() => {
			fileService = new class extends TestFileService {
				onWillReturn: (() => Promise<void>) | undefined;
				override async readFileStream(resource: URI, options?: IReadFileStreamOptions): Promise<IFileStreamContent> {
					const content = await super.readFileStream(resource);
					if (options?.etag && options.etag !== ETAG_DISABLED) {
						throw new NotModifiedSinceFileOperationError('Same size and time', createFileStat(resource));
					}
					await this.onWillReturn?.();
					return content;
				}
			}();
			const resolverService = sourceResolverService = new class extends mock<IMultiDiffSourceResolverService>() {
				readonly calls: string[] = [];
				resources: readonly MultiDiffEditorItem[] = [];
				onWillReturn: (() => Promise<void>) | undefined;
				override async resolve() {
					const resources = new ValueWithChangeEvent(await this.compare('resolve'));
					return { resources, refresh: async () => { resources.value = await this.compare('refresh'); } };
				}
				private async compare(call: string) {
					this.calls.push(call);
					const resources = this.resources;
					await this.onWillReturn?.();
					return resources;
				}
			}();
			const instantiationService = workbenchInstantiationService({ fileService: () => fileService }, disposables);
			instantiationService.stub(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
			instantiationService.stub(IMultiDiffSourceResolverService, resolverService);
			accessor = instantiationService.createInstance(TestServiceAccessor);
			input = disposables.add(instantiationService.createInstance(MultiDiffEditorInput, URI.parse('multi-diff-editor:test'), 'Test', undefined, false));
		});

		teardown(async () => {
			input.dispose();
			await timeout(0); // models are disposed asynchronously
		});

		test('refreshes the source if it was resolved before', async () => {
			await input.reload();
			await input.getViewModel();
			const before = input.getName();
			sourceResolverService.resources = [item];
			await input.reload();

			assert.deepStrictEqual({ calls: sourceResolverService.calls, before, after: input.getName() }, {
				calls: ['resolve', 'refresh'],
				before: 'Test (0 files)',
				after: 'Test (1 file)',
			});
		});

		test('refreshes the source if it is still resolving', async () => {
			const barrier = new DeferredPromise<void>();
			sourceResolverService.onWillReturn = () => barrier.p;
			const viewModel = input.getViewModel();
			sourceResolverService.resources = [item];
			const reload = input.reload();
			barrier.complete();
			await Promise.all([viewModel, reload]);

			assert.deepStrictEqual({ calls: sourceResolverService.calls, name: input.getName() }, { calls: ['resolve', 'refresh'], name: 'Test (1 file)' });
		});

		test('resolves the source again if that failed', async () => {
			sourceResolverService.onWillReturn = async () => { throw new Error('No permissions'); };
			await assert.rejects(input.getViewModel(), /No permissions/);
			sourceResolverService.onWillReturn = undefined;
			await input.reload();
			await input.getViewModel();

			assert.deepStrictEqual({ calls: sourceResolverService.calls, name: input.getName() }, { calls: ['resolve', 'resolve'], name: 'Test (0 files)' });
		});

		test('provides no diffs after refreshing failed and then updates the same view model', async () => {
			const viewModel = await input.getViewModel();
			sourceResolverService.resources = [item];
			sourceResolverService.onWillReturn = async () => { throw new Error('No permissions'); };
			await assert.rejects(input.reload(), /No permissions/);
			await assert.rejects(input.getViewModel(), /No permissions/);
			sourceResolverService.onWillReturn = undefined;

			// Other editor groups can still show the view model
			assert.deepStrictEqual({ isSame: await input.getViewModel() === viewModel, name: input.getName() }, { isSame: true, name: 'Test (1 file)' });
		});

		test('reads files again that another editor opened, even if their size and time did not change', async () => {
			sourceResolverService.resources = [item];
			fileService.setContent('initial');
			const reference = await accessor.textModelResolverService.createModelReference(modifiedUri);
			fileService.setContent('changed');
			await input.reload();
			const content = reference.object.textEditorModel.getValue();
			reference.dispose();

			assert.strictEqual(content, 'changed');
		});

		test('reads files again that are still being read', async () => {
			sourceResolverService.resources = [item];
			fileService.setContent('initial');
			const reference = await accessor.textModelResolverService.createModelReference(modifiedUri);

			const barrier = new DeferredPromise<void>();
			const didRead = new DeferredPromise<void>();
			fileService.onWillReturn = () => {
				didRead.complete();
				return barrier.p;
			};
			fileService.setContent('outdated');
			const firstReload = input.reload();
			await didRead.p;
			fileService.setContent('latest');
			const secondReload = input.reload();
			await timeout(0);
			barrier.complete();
			await Promise.all([firstReload, secondReload]);
			const content = reference.object.textEditorModel.getValue();
			reference.dispose();

			assert.strictEqual(content, 'latest');
		});

		test('does not keep files open that could not be opened before', async () => {
			sourceResolverService.resources = [item];
			const barrier = new DeferredPromise<void>();
			fileService.onWillReturn = () => barrier.p;
			const opening = assert.rejects(accessor.textFileService.files.resolve(modifiedUri), /No permissions/);
			await timeout(0);
			const reload = input.reload();
			await timeout(0);
			fileService.onWillReturn = undefined;
			barrier.error(new Error('No permissions'));
			await Promise.all([opening, reload]);
			await timeout(0);

			assert.deepStrictEqual(accessor.textFileService.files.models.map(model => model.resource.toString()), []);
		});
	});

	test('tells whether its files are dirty after it was disposed', async () => {
		const modifiedUri = URI.parse('file:///modified.ts');
		let isDirty = true;
		const textFileService = new class extends mock<ITextFileService>() {
			override readonly files = new class extends mock<ITextFileEditorModelManager>() {
				override readonly onDidChangeDirty = Event.None;
			}();
			override isDirty(resource: URI) { return isDirty && resource.toString() === modifiedUri.toString(); }
		}();
		const input = disposables.add(new MultiDiffEditorInput(
			URI.parse('multi-diff-editor:test'),
			'Test',
			[new MultiDiffEditorItem(undefined, modifiedUri, undefined)],
			false,
			new class extends mock<ITextModelService>() {
				override async createModelReference(): Promise<never> { throw new TextFileOperationError('binary', TextFileOperationResult.FILE_IS_BINARY); }
			}(),
			new class extends mock<ITextResourceConfigurationService>() {
				override readonly onDidChangeConfiguration = Event.None;
				override getValue<T>(): T { return { editor: {}, diffEditor: {} } as T; }
			}(),
			createCodeEditorServices(disposables, new ServiceCollection([IDiffProviderFactoryService, new TestDiffProviderFactoryService()])),
			new class extends mock<IMultiDiffSourceResolverService>() { }(),
			textFileService,
		));
		await input.getViewModel();
		input.dispose();

		const isDirtyAfterDispose = input.isDirty();
		isDirty = false;

		assert.deepStrictEqual([isDirtyAfterDispose, input.isDirty()], [true, false]);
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
