/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Dimension } from '../../../../../base/browser/dom.js';
import { raceTimeout, timeout } from '../../../../../base/common/async.js';
import { Emitter, ValueWithChangeEvent } from '../../../../../base/common/event.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../../base/common/errors.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { KeyCodeChord, ResolvedKeybinding } from '../../../../../base/common/keybindings.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, IObservable, ISettableObservable, observableValue, waitForState } from '../../../../../base/common/observable.js';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { basename } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IDiffProviderFactoryService } from '../../../../../editor/browser/widget/diffEditor/diffProviderFactoryService.js';
import { RefCounted } from '../../../../../editor/browser/widget/diffEditor/utils.js';
import { DiffItemSource, IDocumentDiffItem } from '../../../../../editor/browser/widget/multiDiffEditor/model.js';
import { MultiDiffEditorViewModel } from '../../../../../editor/browser/widget/multiDiffEditor/multiDiffEditorViewModel.js';
import { IWorkbenchUIElementFactory } from '../../../../../editor/browser/widget/multiDiffEditor/workbenchUIElementFactory.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { IDocumentDiff, IDocumentDiffProviderOptions } from '../../../../../editor/common/diff/documentDiffProvider.js';
import { linesDiffComputers } from '../../../../../editor/common/diff/linesDiffComputers.js';
import { StructuralDiff, StructuralDiffClassification, StructuralDiffProvider, SymbolKind } from '../../../../../editor/common/languages.js';
import { IEditorWorkerService } from '../../../../../editor/common/services/editorWorker.js';
import { InMemoryTextModelService } from '../../../../../editor/common/services/inMemoryTextModelService.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { TestDiffProviderFactoryService } from '../../../../../editor/test/browser/diff/testDiffProviderFactoryService.js';
import { TestEditorWorkerService } from '../../../../../editor/test/common/services/testEditorWorkerService.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { FileOperationError, FileOperationResult } from '../../../../../platform/files/common/files.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { USLayoutResolvedKeybinding } from '../../../../../platform/keybinding/common/usLayoutResolvedKeybinding.js';
import { IEditorProgressService } from '../../../../../platform/progress/common/progress.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IUserInteractionService, MockUserInteractionService } from '../../../../../platform/userInteraction/browser/userInteractionService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { TestContextService } from '../../../../test/common/workbenchTestServices.js';
import { TestEditorGroupView, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { TextFileOperationError, TextFileOperationResult } from '../../../../services/textfile/common/textfiles.js';
import { AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { AccessibilityCommandId } from '../../../accessibility/common/accessibilityCommands.js';
import { ISCMViewService } from '../../../scm/common/scm.js';
import { MultiDiffEditor } from '../../browser/multiDiffEditor.js';
import { MultiDiffEditorInput, MultiDiffEditorSerializer } from '../../browser/multiDiffEditorInput.js';
import { IMultiDiffSourceResolverService, MultiDiffEditorItem } from '../../browser/multiDiffSourceResolverService.js';
import { MultiDiffEditorWithFileListWidget } from '../../browser/multiDiffEditorWithFileListWidget.js';
import { isMultiDiffEditorFileListHost, MultiDiffEditorFileListAvailableContext, MultiDiffEditorFileListEnabledContext, observableMultiDiffEditorFileListHidden, toggleMultiDiffEditorFileList, MultiDiffEditorFileListPosition, MultiDiffEditorFileListViewMode, setMultiDiffEditorFileListViewMode } from '../../common/multiDiffEditor.js';
import { FocusFileListAction } from '../../browser/actions.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IVisibleEditorPane } from '../../../../common/editor.js';

class TestMultiDiffEditor extends MultiDiffEditor {
	override createEditor(parent: HTMLElement): void {
		super.createEditor(parent);
	}
}

suite('MultiDiffEditorWithFileListWidget', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;
	/** Whether the Source Control view shows structural changes, which the file list follows. */
	let showStructuralDiff: ISettableObservable<boolean>;

	setup(() => {
		instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
		instantiationService.stub(IEditorProgressService, new class extends mock<IEditorProgressService>() { }());
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService(false));
		// Disposes the synthetic documents of binary items synchronously, like the editor widget tests.
		instantiationService.stub(ITextModelService, instantiationService.createInstance(InMemoryTextModelService));
		showStructuralDiff = observableValue('showStructuralDiff', false);
		instantiationService.stub(ISCMViewService, new class extends mock<ISCMViewService>() {
			override readonly showStructuralDiff = showStructuralDiff;
		}());
	});

	function createComposite(fileListVisible: IObservable<boolean>, fileListViewMode: IObservable<MultiDiffEditorFileListViewMode> = constObservable('list'), fileListPosition: IObservable<MultiDiffEditorFileListPosition> = constObservable('right')) {
		const container = document.createElement('div');
		document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));
		const composite = disposables.add(instantiationService.createInstance(
			MultiDiffEditorWithFileListWidget,
			container,
			{} satisfies IWorkbenchUIElementFactory,
			{ variant: 'noCardsNonCompact' },
			fileListVisible,
			fileListViewMode,
			fileListPosition,
		));
		return { container, composite };
	}

	function createBinaryItem(original: URI | undefined, modified: URI | undefined) {
		return disposables.add(RefCounted.createOfNonDisposable<IDocumentDiffItem>({
			original: original ? new DiffItemSource(original, undefined) : undefined,
			modified: modified ? new DiffItemSource(modified, undefined) : undefined,
		}, { dispose() { } }));
	}

	function stubBinaryDocuments() {
		instantiationService.stub(ITextModelService, new class extends InMemoryTextModelService {
			override createModelReference(): Promise<never> {
				return Promise.reject(new TextFileOperationError('binary', TextFileOperationResult.FILE_IS_BINARY));
			}
		}(instantiationService.get(IModelService)));
		instantiationService.stub(IMultiDiffSourceResolverService, new class extends mock<IMultiDiffSourceResolverService>() { }());
	}

	function createEditor(height: number) {
		const container = document.createElement('div');
		document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));
		const editor = disposables.add(instantiationService.createInstance(TestMultiDiffEditor, new TestEditorGroupView(1)));
		editor.createEditor(container);
		editor.layout(new Dimension(1000, height));
		return { container, editor };
	}

	/** Creates an input like `openEditor` does, which can opt out of the file list. */
	function createInput(name: string, paths: readonly string[], showFileList?: boolean) {
		return disposables.add(MultiDiffEditorInput.fromResourceMultiDiffEditorInput({
			multiDiffSource: URI.parse(`multi-diff-editor:${name}`),
			label: 'Test',
			resources: paths.map(path => ({ original: { resource: undefined }, modified: { resource: URI.file(path) } })),
			showFileList,
		}, instantiationService));
	}

	/**
	 * Lists `a.ts`, whose function `run` changed, and other files (by default `notes.md`), with a structural diff provider
	 * for TypeScript files that reports the change of `run` while the documents of `a.ts` differ.
	 */
	async function createStructuralDiffFileList(otherFiles: readonly (readonly [path: string, original: string, modified: string])[] = [['/repo/notes.md', 'old', 'new']]) {
		const modelService = instantiationService.get(IModelService);
		const createModels = (path: string, original: string, modified: string) => [
			disposables.add(modelService.createModel(original, null, URI.from({ scheme: 'original', path }))),
			disposables.add(modelService.createModel(modified, null, URI.file(path))),
		] as const;
		const [original, modified] = createModels('/repo/a.ts', 'function run() {\n\treturn 1;\n}', 'function run() {\n\treturn 2;\n}');
		const others = otherFiles.map(([path, original, modified]) => createModels(path, original, modified));
		instantiationService.stub(IEditorWorkerService, new class extends TestEditorWorkerService {
			override async computeDiff(originalUri: URI, modifiedUri: URI, options: IDocumentDiffProviderOptions): Promise<IDocumentDiff> {
				const result = linesDiffComputers.getDefault().computeDiff(modelService.getModel(originalUri)!.getLinesContent(), modelService.getModel(modifiedUri)!.getLinesContent(), options);
				return { identical: result.changes.length === 0, quitEarly: result.hitTimeout, changes: result.changes, moves: result.moves };
			}
		}());
		const run = { name: 'run', kind: SymbolKind.Function, range: new Range(1, 1, 3, 2), selectionRange: new Range(1, 10, 1, 13) };
		const change = { textChangeIndex: 0, range: new Range(2, 9, 2, 10), classification: StructuralDiffClassification.Implementation };
		disposables.add(instantiationService.get(ILanguageFeaturesService).structuralDiffProvider.register({ pattern: '**/*.ts' }, new class implements StructuralDiffProvider {
			provideStructuralDiff(): StructuralDiff {
				return {
					root: {
						id: 'file', originalChanges: [], modifiedChanges: [],
						originalItem: { name: 'a.ts', kind: SymbolKind.File, range: original.getFullModelRange() },
						modifiedItem: { name: 'a.ts', kind: SymbolKind.File, range: modified.getFullModelRange() },
						children: original.getValue() === modified.getValue() ? [] : [{ id: 'run', originalItem: run, modifiedItem: run, originalChanges: [change], modifiedChanges: [change], children: [] }],
					},
					isIncomplete: false,
				};
			}
		}()));
		const { container, composite } = createComposite(constObservable(true));
		const widget = composite.multiDiffEditorWidget;
		composite.layout(new Dimension(1000, 400));
		const documentItems = [[original, modified] as const, ...others].map(([original, modified]) => disposables.add(RefCounted.createOfNonDisposable<IDocumentDiffItem>({
			original: new DiffItemSource(original.uri, original),
			modified: new DiffItemSource(modified.uri, modified),
		}, { dispose() { } })));
		const viewModel = disposables.add(widget.createViewModel({ documents: ValueWithChangeEvent.const(documentItems) }));
		await waitForState(viewModel.items, items => items.length === documentItems.length);
		widget.setViewModel(viewModel, { preserveFocus: true });
		await waitForState(viewModel.isLoading, isLoading => !isLoading);

		const listRows = () => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index));
		return {
			composite,
			widget,
			viewModel,
			original,
			modified,
			listRows,
			rows: () => listRows().map(row => {
				const expanded = row.getAttribute('aria-expanded');
				return [
					row.querySelector('.label-name')?.textContent,
					row.querySelector('.multi-diff-file-list-item-status, .scm-structural-change-status')?.textContent,
					row.querySelector('.scm-structural-change-annotation')?.textContent,
					expanded === null ? 'leaf' : expanded === 'true' ? 'expanded' : 'collapsed',
					row.querySelector('.monaco-tl-twistie.force-twistie') ? 'keeps twistie space' : undefined,
				].filter(part => !!part).join(' ');
			}),
			selection: () => listRows().filter(row => row.classList.contains('selected')).map(row => `${row.querySelector('.label-name')?.textContent}${row.classList.contains('focused') ? ' (focused)' : ''}`),
			clickTwistie: (row: HTMLElement) => row.querySelector('.monaco-tl-twistie')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })),
			/** Waits for the list to show a number of rows: structural changes load asynchronously, through the documents, the text diff and the provider. */
			async waitForRows(count: number) {
				for (let attempt = 0; listRows().length !== count; attempt++) {
					assert.ok(attempt < 50, 'The structural changes did not load');
					await timeout(0);
				}
			},
		};
	}

	test('offers the file list unless the input opts out', async () => {
		stubBinaryDocuments();
		const { editor } = createEditor(300);
		editor.setVisible(true);
		const contextKeyService = instantiationService.get(IContextKeyService);
		const open = async (input: MultiDiffEditorInput) => {
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			return [MultiDiffEditorFileListAvailableContext, MultiDiffEditorFileListEnabledContext].map(key => contextKeyService.getContextKeyValue(key.key) === true);
		};

		try {
			const withFileList = await open(createInput('with', ['/repo/a.png']));
			const withoutFileList = await open(createInput('without', ['/repo/a.png'], false));
			const withFileListAgain = await open(createInput('again', ['/repo/a.png']));

			assert.deepStrictEqual({ withFileList, withoutFileList, withFileListAgain }, {
				withFileList: [true, true],
				withoutFileList: [false, false],
				withFileListAgain: [true, true],
			});
		} finally {
			await editor.clearInput();
		}
	});

	test('sets whether it offers the file list whenever it becomes the active editor of its group, and not while another editor of the group is', async () => {
		stubBinaryDocuments();
		// The context of the editor group, which its editors share. A mocked one would drop the keys an editor bound before another binds them.
		const contextKeyService = disposables.add(new ContextKeyService(instantiationService.get(IConfigurationService)));
		instantiationService.stub(IContextKeyService, contextKeyService);
		const { editor } = createEditor(300);
		const read = () => [MultiDiffEditorFileListAvailableContext, MultiDiffEditorFileListEnabledContext].map(key => contextKeyService.getContextKeyValue(key.key) === true);
		// Like its editor group, which shows the pane before it sets the input, and clears the input before it hides the pane.
		const show = async (input: MultiDiffEditorInput) => {
			editor.setVisible(true);
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			return read();
		};
		const input = createInput('shown', ['/repo/a.png']);

		try {
			const shown = await show(input);
			await editor.clearInput();
			editor.setVisible(false);
			// Another editor of the group sets the keys of the context the group shares with its editors, such as the
			// Agents window's Changes editor, which offers no file list there.
			MultiDiffEditorFileListAvailableContext.bindTo(contextKeyService).set(false);
			MultiDiffEditorFileListEnabledContext.bindTo(contextKeyService).set(false);
			// The user hides and shows the list again, such as in another window.
			toggleMultiDiffEditorFileList(instantiationService.get(IStorageService));
			toggleMultiDiffEditorFileList(instantiationService.get(IStorageService));
			const otherEditorActive = read();
			const shownAgain = await show(input);

			assert.deepStrictEqual({ shown, otherEditorActive, shownAgain }, {
				shown: [true, true],
				otherEditorActive: [false, false],
				shownAgain: [true, true],
			});
		} finally {
			await editor.clearInput();
		}
	});

	test('keeps whether the input offers the file list when it is restored, which it does unless it opts out', () => {
		instantiationService.stub(IMultiDiffSourceResolverService, new class extends mock<IMultiDiffSourceResolverService>() { }());
		const serializer = new MultiDiffEditorSerializer();
		const roundTrip = (showFileList: boolean | undefined) => {
			const input = disposables.add(MultiDiffEditorInput.fromResourceMultiDiffEditorInput({ multiDiffSource: URI.parse(`multi-diff-editor:${showFileList}`), showFileList }, instantiationService));
			const serialized = serializer.serialize(input)!;
			const restored = disposables.add(serializer.deserialize(instantiationService, serialized) as MultiDiffEditorInput);
			return { opened: input.showFileList, serializedFlag: JSON.parse(serialized).showFileList, restored: restored.showFileList };
		};

		assert.deepStrictEqual({ omitted: roundTrip(undefined), shown: roundTrip(true), optedOut: roundTrip(false) }, {
			omitted: { opened: true, serializedFlag: true, restored: true },
			shown: { opened: true, serializedFlag: true, restored: true },
			optedOut: { opened: false, serializedFlag: false, restored: false },
		});
	});

	test('Focus File List stays in the Command Palette after the user hides the list, and shows the list before focusing it', async () => {
		stubBinaryDocuments();
		const { container, editor } = createEditor(100);
		editor.setVisible(true);
		const input = disposables.add(instantiationService.createInstance(MultiDiffEditorInput, URI.parse('multi-diff-editor:focus'), 'Test', [new MultiDiffEditorItem(undefined, URI.file('/repo/a.png'), undefined)], false));
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		const contextKeyService = instantiationService.get(IContextKeyService);
		const precondition = new FocusFileListAction().desc.precondition;
		const state = () => ({
			listVisible: contextKeyService.getContextKeyValue(MultiDiffEditorFileListEnabledContext.key) === true,
			inCommandPalette: !!precondition?.evaluate({ getValue: key => contextKeyService.getContextKeyValue(key) }),
			focused: !!container.querySelector('.multi-diff-editor-with-file-list-files')?.contains(document.activeElement),
		});

		try {
			toggleMultiDiffEditorFileList(instantiationService.get(IStorageService));
			const hidden = state();
			editor.focusFileList();
			const focused = state();

			assert.deepStrictEqual({ hidden, focused }, {
				hidden: { listVisible: false, inCommandPalette: true, focused: false },
				focused: { listVisible: true, inCommandPalette: true, focused: true },
			});
		} finally {
			await editor.clearInput();
		}
	});

	test('orders the diffs of an input like the file list while it is used, and keeps the source order of an input without one', async () => {
		stubBinaryDocuments();
		const paths = ['/repo/src/c.png', '/repo/d.png', '/repo/docs/b.png', '/repo/src/a.png'];

		const { container, editor } = createEditor(300);
		const input = createInput('ordered', paths);
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		const viewModel = editor.viewModel!;
		const withoutFileList = createEditor(300);
		await withoutFileList.editor.setInput(createInput('without', paths, false), undefined, {}, CancellationToken.None);
		const files = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')]
			.filter(row => row.querySelector('.multi-diff-file-list-item-status'))
			.sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index))
			.map(row => row.querySelector('.monaco-icon-name-container')?.textContent);
		const diffs = (viewModel: MultiDiffEditorViewModel) => viewModel.items.get().map(item => basename(item.modifiedUri!));

		try {
			const list = { files: files(container), diffs: diffs(viewModel) };
			setMultiDiffEditorFileListViewMode(instantiationService.get(IStorageService), 'tree');
			// Bounded, so that diffs in the wrong order fail the assertion below rather than time out.
			await raceTimeout(waitForState(viewModel.items, items => items[0]?.modifiedUri?.path === '/repo/docs/b.png'), 1000);
			const tree = { files: files(container), diffs: diffs(viewModel) };

			await editor.clearInput();
			setMultiDiffEditorFileListViewMode(instantiationService.get(IStorageService), 'list');
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			const reopened = { files: files(container), diffs: diffs(viewModel) };

			assert.deepStrictEqual({ list, tree, reopened, withoutFileList: diffs(withoutFileList.editor.viewModel!) }, {
				list: { files: ['d.png', 'b.png', 'a.png', 'c.png'], diffs: ['d.png', 'b.png', 'a.png', 'c.png'] },
				tree: { files: ['b.png', 'a.png', 'c.png', 'd.png'], diffs: ['b.png', 'a.png', 'c.png', 'd.png'] },
				reopened: { files: ['d.png', 'b.png', 'a.png', 'c.png'], diffs: ['d.png', 'b.png', 'a.png', 'c.png'] },
				withoutFileList: ['c.png', 'd.png', 'b.png', 'a.png'],
			});
		} finally {
			await editor.clearInput();
			await withoutFileList.editor.clearInput();
		}
	});

	test('orders only resolved resources like the file list when a file replaces a folder', async () => {
		const missingFileError = new FileOperationError('missing', FileOperationResult.FILE_NOT_FOUND);
		instantiationService.stub(ITextModelService, new class extends InMemoryTextModelService {
			override createModelReference(resource: URI): Promise<never> {
				return Promise.reject(resource.path.endsWith('/missing.png')
					? missingFileError
					: new TextFileOperationError('binary', TextFileOperationResult.FILE_IS_BINARY));
			}
		}(instantiationService.get(IModelService)));
		instantiationService.stub(IMultiDiffSourceResolverService, new class extends mock<IMultiDiffSourceResolverService>() { }());
		setMultiDiffEditorFileListViewMode(instantiationService.get(IStorageService), 'tree');
		const { container, editor } = createEditor(300);
		const resources = [
			new MultiDiffEditorItem(undefined, URI.file('/repo/config'), undefined),
			new MultiDiffEditorItem(URI.from({ scheme: 'git', path: '/repo/config/missing.png' }), undefined, undefined),
			new MultiDiffEditorItem(undefined, URI.file('/repo/docs/readme.png'), undefined),
		];
		const input = disposables.add(instantiationService.createInstance(MultiDiffEditorInput, URI.parse('multi-diff-editor:missing'), 'Test', resources, false));
		const previousErrorHandler = errorHandler.getUnexpectedErrorHandler();
		const reportedErrors: Error[] = [];
		setUnexpectedErrorHandler(error => reportedErrors.push(error));
		try {
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			const files = [...container.querySelectorAll<HTMLElement>('.monaco-list-row')]
				.filter(row => row.querySelector('.multi-diff-file-list-item-status'))
				.sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index))
				.map(row => row.querySelector('.monaco-icon-name-container')?.textContent);
			assert.deepStrictEqual({
				files,
				diffs: editor.viewModel!.items.get().map(item => basename(item.modifiedUri!)),
				reportedErrors,
			}, {
				files: ['readme.png', 'config'],
				diffs: ['readme.png', 'config'],
				reportedErrors: [missingFileError],
			});
		} finally {
			setUnexpectedErrorHandler(previousErrorHandler);
			await editor.clearInput();
		}
	});

	test('lists the files, follows the visible file and reveals opened files', async () => {
		const { container, composite } = createComposite(observableValue('fileListVisible', true));
		const widget = composite.multiDiffEditorWidget;
		composite.layout(new Dimension(1000, 100));
		const documentItems = [
			createBinaryItem(undefined, URI.file('/repo/added.png')),
			createBinaryItem(URI.file('/repo/deleted.png'), undefined),
			createBinaryItem(URI.file('/repo/old.png'), URI.file('/repo/renamed.png')),
			createBinaryItem(URI.from({ scheme: 'original', path: '/repo/modified.png' }), URI.file('/repo/modified.png')),
			createBinaryItem(undefined, URI.file('/repo/$(zap).png')),
		];
		const viewModel = disposables.add(widget.createViewModel({ documents: ValueWithChangeEvent.const(documentItems) }));
		await waitForState(viewModel.items, items => items.length === documentItems.length);
		widget.setViewModel(viewModel, { preserveFocus: true });
		await waitForState(viewModel.isLoading, isLoading => !isLoading);

		const diffRoot = widget.getRootElement();
		const row = (index: number) => container.querySelector<HTMLElement>(`.monaco-list-row[data-index="${index}"]`)!;
		const selectedRows = () => [...container.querySelectorAll<HTMLElement>('.monaco-list-row.selected')].map(r => Number(r.dataset.index));
		const activeFile = () => viewModel.activeDiffItem.get()?.modifiedUri?.path ?? viewModel.activeDiffItem.get()?.originalUri?.path;

		try {
			const rows = [0, 1, 2, 3, 4].map(index => ({
				name: row(index).querySelector('.label-name')?.textContent,
				status: row(index).querySelector('.multi-diff-file-list-item-status')?.textContent,
			}));
			const initialSelection = selectedRows();

			row(4).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
			const afterClick = { selection: selectedRows(), active: activeFile(), focusInDiff: diffRoot.contains(document.activeElement) };

			const deletedItem = viewModel.items.get()[1];
			viewModel.collapse(deletedItem);
			row(2).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
			const afterDoubleClick = { selection: selectedRows(), active: activeFile(), collapsed: deletedItem.collapsed.get(), focusInDiff: diffRoot.contains(document.activeElement) };

			assert.deepStrictEqual({ rows, initialSelection, afterClick, afterDoubleClick }, {
				rows: [
					{ name: '$(zap).png', status: 'A' },
					{ name: 'added.png', status: 'A' },
					{ name: 'deleted.png', status: 'D' },
					{ name: 'modified.png', status: 'M' },
					{ name: 'renamed.png', status: 'R' },
				],
				initialSelection: [1],
				afterClick: { selection: [4], active: '/repo/renamed.png', focusInDiff: false },
				afterDoubleClick: { selection: [2], active: '/repo/deleted.png', collapsed: false, focusInDiff: true },
			});
		} finally {
			widget.setViewModel(undefined);
		}
	});

	test('expands files to the symbols that changed in them while structural changes are shown, keeping the twistie space of all files in the list, reveals a symbol in its diff and drops the symbols of a collapsed file', async () => {
		const { widget, listRows, rows, clickTwistie, waitForRows } = await createStructuralDiffFileList();
		try {
			const hidden = rows();
			showStructuralDiff.set(true, undefined);
			const shown = rows();
			clickTwistie(listRows()[0]);
			await waitForRows(3);
			const expanded = rows();
			listRows()[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
			const editor = widget.getActiveControl()?.getModifiedEditor();
			const opened = { file: editor?.getModel()?.uri.path, selection: editor?.getSelection()?.toString(), focused: editor?.hasTextFocus() };
			clickTwistie(listRows()[0]);
			const collapsed = rows();
			showStructuralDiff.set(false, undefined);

			assert.deepStrictEqual({ hidden, shown, expanded, opened, collapsed, hiddenAgain: rows() }, {
				hidden: ['a.ts M leaf', 'notes.md M leaf'],
				shown: ['a.ts M collapsed keeps twistie space', 'notes.md M leaf keeps twistie space'],
				expanded: ['a.ts M expanded keeps twistie space', 'run M impl leaf keeps twistie space', 'notes.md M leaf keeps twistie space'],
				opened: { file: '/repo/a.ts', selection: '[1,10 -> 1,13]', focused: true },
				collapsed: ['a.ts M collapsed keeps twistie space', 'notes.md M leaf keeps twistie space'],
				hiddenAgain: ['a.ts M leaf', 'notes.md M leaf'],
			});
		} finally {
			widget.setViewModel(undefined);
		}
	});

	test('selects the file of the selected symbol when the list stops showing the symbol, because the file collapses or structural changes are turned off', async () => {
		const { widget, listRows, selection, clickTwistie, waitForRows } = await createStructuralDiffFileList();
		const clickSymbol = () => listRows()[1].dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
		try {
			showStructuralDiff.set(true, undefined);
			clickTwistie(listRows()[0]);
			await waitForRows(3);
			clickSymbol();
			const symbolSelected = selection();
			clickTwistie(listRows()[0]);
			const collapsed = selection();
			clickTwistie(listRows()[0]);
			await waitForRows(3);
			clickSymbol();
			showStructuralDiff.set(false, undefined);

			assert.deepStrictEqual({ symbolSelected, collapsed, turnedOff: selection() }, {
				symbolSelected: ['run (focused)'],
				collapsed: ['a.ts (focused)'],
				turnedOff: ['a.ts (focused)'],
			});
		} finally {
			widget.setViewModel(undefined);
		}
	});

	test('keeps showing the symbols of expanded files while its editor is hidden, without analyzing edits, and updates the files when it is shown', async () => {
		const { composite, widget, original, modified, listRows, rows, selection, clickTwistie, waitForRows } = await createStructuralDiffFileList();
		const changed = modified.getValue();
		try {
			showStructuralDiff.set(true, undefined);
			clickTwistie(listRows()[0]);
			await waitForRows(3);
			listRows()[1].dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
			composite.setVisible(false);
			// Reverting the change of `run` removes its symbol. A shown list loads the symbols of the file again 150 ms after an edit.
			modified.setValue(original.getValue());
			await timeout(300);
			const editorHidden = { rows: rows(), selection: selection() };
			composite.setVisible(true);
			await waitForRows(2);
			const editorShown = { rows: rows(), selection: selection() };
			// The file, which no longer can expand, gets its symbol back while the editor is hidden again.
			composite.setVisible(false);
			modified.setValue(changed);
			composite.setVisible(true);
			await waitForRows(3);

			assert.deepStrictEqual({ editorHidden, editorShown, editorShownAgain: rows() }, {
				editorHidden: {
					rows: ['a.ts M expanded keeps twistie space', 'run M impl leaf keeps twistie space', 'notes.md M leaf keeps twistie space'],
					selection: ['run (focused)'],
				},
				editorShown: {
					rows: ['a.ts M leaf keeps twistie space', 'notes.md M leaf keeps twistie space'],
					selection: ['a.ts (focused)'],
				},
				editorShownAgain: ['a.ts M expanded keeps twistie space', 'run M impl leaf keeps twistie space', 'notes.md M leaf keeps twistie space'],
			});
		} finally {
			widget.setViewModel(undefined);
		}
	});

	test('keeps an opened symbol selected when revealing its file first makes another file on screen the current one', async () => {
		const lines = (text: string) => Array.from({ length: 40 }, (_, index) => `${text} ${index}`).join('\n');
		const { widget, viewModel, listRows, selection, clickTwistie, waitForRows } = await createStructuralDiffFileList([['/repo/m.md', 'old', 'new'], ['/repo/n.md', lines('old'), lines('new')]]);
		try {
			showStructuralDiff.set(true, undefined);
			clickTwistie(listRows()[0]);
			await waitForRows(4);
			// Scrolls `a.ts` out of view and makes the file below the topmost one active, like focusing its diff does.
			const [, m, n] = viewModel.items.get();
			widget.reveal({ original: m.originalUri, modified: m.modifiedUri });
			n.setActive(undefined);
			const beforeOpening = selection();
			listRows()[1].dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
			await timeout(0);

			assert.deepStrictEqual({ beforeOpening, opened: selection() }, { beforeOpening: ['n.md (focused)'], opened: ['run (focused)'] });
		} finally {
			widget.setViewModel(undefined);
		}
	});

	test('follows the topmost visible file while scrolling, even past the files above a previously active one that stays on screen', async () => {
		const lines = (text: string) => Array.from({ length: 6 }, (_, index) => `${text} ${index}`).join('\n');
		const { widget, viewModel, selection } = await createStructuralDiffFileList(['b', 'c', 'd', 'e'].map(name => [`/repo/${name}.md`, lines('old'), lines('new')] as const));
		try {
			// Activates `d.md`, like focusing its diff does, then scrolls back to the beginning without activating another diff.
			viewModel.items.get()[3].setActive(undefined);
			widget.setViewState({ scrollState: { top: 0, left: 0 } });
			const selections: string[] = [];
			const record = () => {
				const current = selection().join();
				if (selections.at(-1) !== current) {
					selections.push(current);
				}
			};
			record();
			for (let top = 10; !widget.isScrolledToEnd.get(); top += 10) {
				widget.setViewState({ scrollState: { top, left: 0 } });
				record();
			}

			assert.deepStrictEqual(selections, ['a.ts (focused)', 'b.md (focused)', 'c.md (focused)', 'd.md (focused)']);
		} finally {
			widget.setViewModel(undefined);
		}
	});

	test('keeps following the topmost visible file after scrolling back to where a file below it became active, until a diff is activated or focused again', async () => {
		const lines = (text: string) => Array.from({ length: 6 }, (_, index) => `${text} ${index}`).join('\n');
		const { widget, viewModel, selection } = await createStructuralDiffFileList(['b', 'c', 'd', 'e'].map(name => [`/repo/${name}.md`, lines('old'), lines('new')] as const));
		try {
			const d = viewModel.items.get()[3];
			// Stands in for the focus of the diff editor of `d.md`, which the test browser does not report while its page is in the background.
			const dIsFocused = observableValue('dIsFocused', false);
			d.setIsFocused(dIsFocused, undefined);
			const scrollTo = (top: number) => widget.setViewState({ scrollState: { top, left: 0 } });
			// `b.md`, `c.md` and `d.md` are on screen.
			scrollTo(300);
			d.setActive(undefined);
			const activated = selection();
			scrollTo(320);
			scrollTo(300);
			const scrolledBack = selection();
			dIsFocused.set(true, undefined);
			const focused = selection();
			dIsFocused.set(false, undefined);
			scrollTo(320);
			const scrolledAfterBlur = selection();
			dIsFocused.set(true, undefined);
			const refocused = selection();

			assert.deepStrictEqual({ activated, scrolledBack, focused, scrolledAfterBlur, refocused }, {
				activated: ['d.md (focused)'],
				scrolledBack: ['b.md (focused)'],
				focused: ['d.md (focused)'],
				scrolledAfterBlur: ['b.md (focused)'],
				refocused: ['d.md (focused)'],
			});
		} finally {
			widget.setViewModel(undefined);
		}
	});

	test('tells screen reader users how to open the accessibility help, unless the hint is turned off', async () => {
		const configurationService = new TestConfigurationService({ [AccessibilityVerbositySettingId.MultiDiffEditorFileList]: true });
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		instantiationService.stub(IConfigurationService, configurationService);
		let screenReaderOptimized = false;
		const onDidChangeScreenReaderOptimized = disposables.add(new Emitter<void>());
		instantiationService.stub(IAccessibilityService, new class extends TestAccessibilityService {
			override onDidChangeScreenReaderOptimized = onDidChangeScreenReaderOptimized.event;
			override isScreenReaderOptimized(): boolean { return screenReaderOptimized; }
		}());
		let helpKeybinding: ResolvedKeybinding | undefined = undefined;
		const onDidUpdateKeybindings = disposables.add(new Emitter<void>());
		instantiationService.stub(IKeybindingService, new class extends MockKeybindingService {
			override get onDidUpdateKeybindings() { return onDidUpdateKeybindings.event; }
			override lookupKeybinding(commandId: string): ResolvedKeybinding | undefined {
				return commandId === AccessibilityCommandId.OpenAccessibilityHelp ? helpKeybinding : undefined;
			}
		}());
		const { container } = createComposite(constObservable(true));
		const label = () => container.querySelector('.monaco-list')?.getAttribute('aria-label');

		const withoutScreenReader = label();
		screenReaderOptimized = true;
		onDidChangeScreenReaderOptimized.fire();
		const withoutKeybinding = label();
		helpKeybinding = new USLayoutResolvedKeybinding([new KeyCodeChord(false, false, true, false, KeyCode.F1)], OperatingSystem.Windows);
		onDidUpdateKeybindings.fire();
		const withKeybinding = label();
		await configurationService.setUserConfiguration(AccessibilityVerbositySettingId.MultiDiffEditorFileList, false);
		configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(configuration: string): boolean {
				return configuration === AccessibilityVerbositySettingId.MultiDiffEditorFileList;
			}
		}());
		const hintTurnedOff = label();

		assert.deepStrictEqual({ withoutScreenReader, withoutKeybinding, withKeybinding, hintTurnedOff }, {
			withoutScreenReader: 'Changed Files',
			withoutKeybinding: 'Changed Files, run the Open Accessibility Help command for more information',
			withKeybinding: 'Changed Files, use Alt+F1 for accessibility help',
			hintTurnedOff: 'Changed Files',
		});
	});

	test('groups the files into compressed folders in tree mode and switches back to the flat list', async () => {
		const viewMode = observableValue<MultiDiffEditorFileListViewMode>('viewMode', 'tree');
		const { container, composite } = createComposite(constObservable(true), viewMode);
		const widget = composite.multiDiffEditorWidget;
		composite.layout(new Dimension(1000, 300));
		const documentItems = [
			createBinaryItem(URI.file('/repo/src/app/a.png'), URI.file('/repo/src/app/a.png')),
			createBinaryItem(URI.file('/repo/src/app/b.png'), URI.file('/repo/src/app/b.png')),
			createBinaryItem(URI.from({ scheme: 'git', path: '/repo/docs/c.png' }), undefined),
			createBinaryItem(undefined, URI.file('/repo/lib/util/deep/d.png')),
		];
		const viewModel = disposables.add(widget.createViewModel({ documents: ValueWithChangeEvent.const(documentItems) }));
		await waitForState(viewModel.items, items => items.length === documentItems.length);
		widget.setViewModel(viewModel, { preserveFocus: true });
		await waitForState(viewModel.isLoading, isLoading => !isLoading);

		const rowElements = () => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index));
		const rows = () => rowElements().map(row => {
			const status = row.querySelector('.multi-diff-file-list-item-status')?.textContent;
			const hasPath = !!row.querySelector('.label-description')?.textContent;
			return [
				row.classList.contains('selected') ? '>' : ' ',
				row.querySelector('.monaco-icon-name-container')?.textContent,
				status ? ` ${status}` : '',
				hasPath ? ' (path)' : '',
			].join('');
		});

		try {
			const tree = rows();
			rowElements().find(row => row.querySelector('.monaco-icon-name-container')?.textContent === 'c.png')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
			const treeAfterClick = rows();
			viewMode.set('list', undefined);
			const list = rows();

			assert.deepStrictEqual({ tree, treeAfterClick, list }, {
				tree: [' docs', ' c.png D', ' lib/util/deep', ' d.png A', ' src/app', '>a.png M', ' b.png M'],
				treeAfterClick: [' docs', '>c.png D', ' lib/util/deep', ' d.png A', ' src/app', ' a.png M', ' b.png M'],
				list: ['>c.png D (path)', ' d.png A (path)', ' a.png M (path)', ' b.png M (path)'],
			});
		} finally {
			widget.setViewModel(undefined);
		}
	});

	test('expands and collapses folders when they are clicked, unless `workbench.tree.expandMode` asks for a double click', async () => {
		const configurationService = new TestConfigurationService({ 'workbench.tree.expandMode': 'doubleClick' });
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		instantiationService.stub(IConfigurationService, configurationService);
		const { container, composite } = createComposite(constObservable(true), constObservable('tree'));
		const widget = composite.multiDiffEditorWidget;
		composite.layout(new Dimension(1000, 300));
		const documentItems = [
			createBinaryItem(URI.file('/repo/docs/a.png'), URI.file('/repo/docs/a.png')),
			createBinaryItem(URI.file('/repo/src/b.png'), URI.file('/repo/src/b.png')),
		];
		const viewModel = disposables.add(widget.createViewModel({ documents: ValueWithChangeEvent.const(documentItems) }));
		await waitForState(viewModel.items, items => items.length === documentItems.length);
		widget.setViewModel(viewModel, { preserveFocus: true });
		await waitForState(viewModel.isLoading, isLoading => !isLoading);

		const clickFirstFolder = () => {
			const folder = container.querySelector<HTMLElement>('.monaco-list-row[data-index="0"]')!;
			folder.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
			return `${folder.querySelector('.label-name')?.textContent} ${folder.getAttribute('aria-expanded') === 'true' ? 'expanded' : 'collapsed'}`;
		};

		try {
			const doubleClickMode = clickFirstFolder();
			await configurationService.setUserConfiguration('workbench.tree.expandMode', 'singleClick');
			const singleClickMode = clickFirstFolder();

			assert.deepStrictEqual({ doubleClickMode, singleClickMode }, { doubleClickMode: 'docs expanded', singleClickMode: 'docs collapsed' });
		} finally {
			widget.setViewModel(undefined);
		}
	});

	test('sorts the files by path in the flat list and folders first in the tree', async () => {
		const viewMode = observableValue<MultiDiffEditorFileListViewMode>('viewMode', 'tree');
		const { container, composite } = createComposite(constObservable(true), viewMode);
		const widget = composite.multiDiffEditorWidget;
		composite.layout(new Dimension(1000, 300));
		// The order of the given resources is ignored.
		const documentItems = [
			createBinaryItem(undefined, URI.file('/repo/src/c.png')),
			createBinaryItem(undefined, URI.file('/repo/d.png')),
			createBinaryItem(undefined, URI.file('/repo/docs/b.png')),
			createBinaryItem(undefined, URI.file('/repo/src/a.png')),
		];
		const viewModel = disposables.add(widget.createViewModel({ documents: ValueWithChangeEvent.const(documentItems) }));
		await waitForState(viewModel.items, items => items.length === documentItems.length);
		widget.setViewModel(viewModel, { preserveFocus: true });
		await waitForState(viewModel.isLoading, isLoading => !isLoading);

		const files = () => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')]
			.filter(row => row.querySelector('.multi-diff-file-list-item-status'))
			.sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index))
			.map(row => row.querySelector('.monaco-icon-name-container')?.textContent);

		try {
			const tree = files();
			viewMode.set('list', undefined);
			const list = files();

			assert.deepStrictEqual({ tree, list }, {
				tree: ['b.png', 'a.png', 'c.png', 'd.png'],
				list: ['d.png', 'b.png', 'a.png', 'c.png'],
			});
		} finally {
			widget.setViewModel(undefined);
		}
	});

	test('starts the tree at the workspace folder so files that share one folder still show it', async () => {
		instantiationService.stub(IWorkspaceContextService, new TestContextService(testWorkspace(URI.file('/repo'))));
		const { container, composite } = createComposite(constObservable(true), constObservable('tree'));
		const widget = composite.multiDiffEditorWidget;
		composite.layout(new Dimension(1000, 300));
		// Like a commit opened from the Source Control Graph, both sides use `git:` URIs.
		const gitUri = (path: string) => URI.from({ scheme: 'git', path, query: JSON.stringify({ path, ref: 'HEAD' }) });
		const documentItems = [
			createBinaryItem(gitUri('/repo/src/app/a.png'), gitUri('/repo/src/app/a.png')),
			createBinaryItem(gitUri('/repo/src/app/b.png'), undefined),
		];
		const viewModel = disposables.add(widget.createViewModel({ documents: ValueWithChangeEvent.const(documentItems) }));
		await waitForState(viewModel.items, items => items.length === documentItems.length);
		widget.setViewModel(viewModel, { preserveFocus: true });
		await waitForState(viewModel.isLoading, isLoading => !isLoading);

		try {
			const rows = [...container.querySelectorAll<HTMLElement>('.monaco-list-row')]
				.sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index))
				.map(row => row.querySelector('.monaco-icon-name-container')?.textContent);
			assert.deepStrictEqual(rows, ['src/app', 'a.png', 'b.png']);
		} finally {
			widget.setViewModel(undefined);
		}
	});

	test('shows a file and a folder that share a path in tree mode, and selects files in both', async () => {
		const { container, composite } = createComposite(constObservable(true), constObservable('tree'));
		const widget = composite.multiDiffEditorWidget;
		composite.layout(new Dimension(1000, 300));
		const settingsUri = URI.file('/repo/config/settings.json');
		const documentItems = [
			createBinaryItem(URI.file('/repo/config'), undefined),
			createBinaryItem(undefined, settingsUri),
		];
		const viewModel = disposables.add(widget.createViewModel({ documents: ValueWithChangeEvent.const(documentItems) }));
		await waitForState(viewModel.items, items => items.length === documentItems.length);
		widget.setViewModel(viewModel, { preserveFocus: true });
		await waitForState(viewModel.isLoading, isLoading => !isLoading);

		const rows = () => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')]
			.sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index))
			.map(row => {
				const status = row.querySelector('.multi-diff-file-list-item-status')?.textContent;
				return `${row.classList.contains('selected') ? '>' : ' '}${row.querySelector('.monaco-icon-name-container')?.textContent}${status ? ` ${status}` : ''}`;
			});

		try {
			const initial = rows();
			widget.reveal({ original: undefined, modified: settingsUri }, { highlight: false });
			const afterReveal = rows();

			assert.deepStrictEqual({ initial, afterReveal }, {
				initial: ['>config D', ' config', ' settings.json A'],
				afterReveal: [' config D', ' config', '>settings.json A'],
			});
		} finally {
			widget.setViewModel(undefined);
		}
	});

	test('shows the list while enabled, however narrow, using the stored width', () => {
		const storageService = instantiationService.get(IStorageService);
		const state = ({ container, composite }: ReturnType<typeof createComposite>) => ({
			fileListVisible: composite.isFileListVisible.get(),
			diffWidth: composite.multiDiffEditorWidget.getLayoutDebugState().get().scrollDimensions.width,
			hasList: container.querySelector('.monaco-list') !== null,
		});

		const withDefaultWidth = createComposite(observableValue('fileListVisible', true));
		withDefaultWidth.composite.layout(new Dimension(1000, 100));
		const defaultWidth = state(withDefaultWidth);

		storageService.store(MultiDiffEditorWithFileListWidget.FILE_LIST_WIDTH_STORAGE_KEY, 300, StorageScope.PROFILE, StorageTarget.USER);
		const enabled = observableValue('fileListVisible', false);
		const withStoredWidth = createComposite(enabled);
		withStoredWidth.composite.layout(new Dimension(1000, 100));
		const disabledInitially = state(withStoredWidth);
		enabled.set(true, undefined);
		const afterEnable = state(withStoredWidth);
		withStoredWidth.composite.layout(new Dimension(600, 100));
		const squeezed = state(withStoredWidth);
		withStoredWidth.composite.layout(new Dimension(500, 100));
		const narrow = state(withStoredWidth);
		withStoredWidth.composite.layout(new Dimension(1000, 100));
		const wideAgain = state(withStoredWidth);
		enabled.set(false, undefined);
		const afterDisable = state(withStoredWidth);

		assert.deepStrictEqual({ defaultWidth, disabledInitially, afterEnable, squeezed, narrow, wideAgain, afterDisable }, {
			defaultWidth: { fileListVisible: true, diffWidth: 740, hasList: true },
			disabledInitially: { fileListVisible: false, diffWidth: 1000, hasList: false },
			afterEnable: { fileListVisible: true, diffWidth: 700, hasList: true },
			squeezed: { fileListVisible: true, diffWidth: 400, hasList: true },
			narrow: { fileListVisible: true, diffWidth: 340, hasList: true },
			wideAgain: { fileListVisible: true, diffWidth: 700, hasList: true },
			afterDisable: { fileListVisible: false, diffWidth: 1000, hasList: false },
		});
	});

	test('fits the diffs into editor groups narrower than their minimum width, leaving a shown list its minimum width', () => {
		const enabled = observableValue('fileListVisible', false);
		const { composite } = createComposite(enabled);
		const state = () => ({
			fileListVisible: composite.isFileListVisible.get(),
			diffWidth: composite.multiDiffEditorWidget.getLayoutDebugState().get().scrollDimensions.width,
		});

		composite.layout(new Dimension(300, 100));
		const disabled = state();
		enabled.set(true, undefined);
		const enabledButNarrow = state();
		composite.layout(new Dimension(1000, 100));
		const wide = state();
		composite.layout(new Dimension(300, 100));
		const narrowAgain = state();
		composite.layout(new Dimension(600, 100));
		const squeezed = state();

		assert.deepStrictEqual({ disabled, enabledButNarrow, wide, narrowAgain, squeezed }, {
			disabled: { fileListVisible: false, diffWidth: 300 },
			enabledButNarrow: { fileListVisible: true, diffWidth: 140 },
			wide: { fileListVisible: true, diffWidth: 740 },
			narrowAgain: { fileListVisible: true, diffWidth: 140 },
			squeezed: { fileListVisible: true, diffWidth: 400 },
		});
	});

	test('moves the existing list to either edge, retaining focus and preferred width through hidden layouts', () => {
		instantiationService.get(IStorageService).store(MultiDiffEditorWithFileListWidget.FILE_LIST_WIDTH_STORAGE_KEY, 300, StorageScope.PROFILE, StorageTarget.USER);
		const visible = observableValue('visible', true);
		const position = observableValue<MultiDiffEditorFileListPosition>('position', 'left');
		const { container, composite } = createComposite(visible, constObservable('tree'), position);
		composite.layout(new Dimension(1000, 100));
		const list = container.querySelector('.monaco-list');
		const state = () => ({
			position: container.querySelector('.split-view-view')?.firstElementChild?.classList.contains('multi-diff-editor-with-file-list-files') ? 'left' : 'right',
			visible: composite.isFileListVisible.get(),
			diffWidth: composite.multiDiffEditorWidget.getLayoutDebugState().get().scrollDimensions.width,
		});
		const initiallyLeft = state();
		composite.focusFileList();
		position.set('right', undefined);
		const movedRight = { ...state(), sameList: container.querySelector('.monaco-list') === list, focused: list?.contains(document.activeElement) };
		composite.layout(new Dimension(600, 100));
		position.set('left', undefined);
		const squeezed = state();
		composite.layout(new Dimension(500, 100));
		position.set('right', undefined);
		const narrow = state();
		composite.layout(new Dimension(1000, 100));
		const restored = state();
		visible.set(false, undefined);
		position.set('left', undefined);
		const hidden = state();
		visible.set(true, undefined);
		const shown = state();
		position.set('right', undefined);
		const rightAgain = state();

		assert.deepStrictEqual({ initiallyLeft, movedRight, squeezed, narrow, restored, hidden, shown, rightAgain }, {
			initiallyLeft: { position: 'left', visible: true, diffWidth: 700 },
			movedRight: { position: 'right', visible: true, diffWidth: 700, sameList: true, focused: true },
			squeezed: { position: 'left', visible: true, diffWidth: 400 },
			narrow: { position: 'right', visible: true, diffWidth: 340 },
			restored: { position: 'right', visible: true, diffWidth: 700 },
			hidden: { position: 'left', visible: false, diffWidth: 1000 },
			shown: { position: 'left', visible: true, diffWidth: 700 },
			rightAgain: { position: 'right', visible: true, diffWidth: 700 },
		});
	});
});

suite('Multi diff editor file list of any host', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('Focus File List focuses the list of any editor that hosts one, such as the Agents window\'s Changes editor, and the hidden state of the list is shared', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const focused: string[] = [];
		const host = { focusFileList: () => { focused.push('host'); } };
		instantiationService.stub(IEditorService, new class extends mock<IEditorService>() {
			override get activeEditorPane() { return host as unknown as IVisibleEditorPane; }
		}());
		await instantiationService.invokeFunction(accessor => new FocusFileListAction().run(accessor));
		const storageService = instantiationService.get(IStorageService);
		const owner = {};
		const hidden = observableMultiDiffEditorFileListHidden(owner, storageService, disposables.add(new DisposableStore()));
		const states = [hidden.get()];
		toggleMultiDiffEditorFileList(storageService);
		states.push(hidden.get());
		toggleMultiDiffEditorFileList(storageService);

		assert.deepStrictEqual({ focused, precondition: new FocusFileListAction().desc.precondition?.serialize(), hiddenStates: states, isHost: isMultiDiffEditorFileListHost(host) }, {
			focused: ['host'],
			precondition: MultiDiffEditorFileListAvailableContext.key,
			hiddenStates: [false, true],
			isHost: true,
		});
	});
});
