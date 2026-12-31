/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../../base/common/map.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEditorProgressService } from '../../../../../platform/progress/common/progress.js';
import { IUserInteractionService, MockUserInteractionService } from '../../../../../platform/userInteraction/browser/userInteractionService.js';
import { ISearchService, ITextQuery, TextSearchMatch } from '../../../../services/search/common/search.js';
import { TestEditorGroupView, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { INotebookEditorService } from '../../../notebook/browser/services/notebookEditorService.js';
import { IReplaceService } from '../../../search/browser/replace.js';
import { INotebookSearchService } from '../../../search/common/notebookSearch.js';
import { SearchEditor } from '../../browser/searchEditor.js';
import { getOrMakeSearchEditorInput } from '../../browser/searchEditorInput.js';
import { SearchConfigurationModel, SearchEditorData, SearchEditorModel, searchEditorModelFactory } from '../../browser/searchEditorModel.js';
import '../../browser/media/searchEditor.css';

suite('SearchEditorModel', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const resource = URI.from({ scheme: 'search-editor', fragment: 'test' });

	teardown(() => searchEditorModelFactory.models.delete(resource));

	test('restores a hidden search after another search finishes in the same pane', async () => {
		const configurationService = new TestConfigurationService({
			editor: {},
			search: { searchOnType: false, searchEditor: { defaultNumberOfContextLines: 0 } },
		});
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const services = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		services.stub(IUserInteractionService, new MockUserInteractionService());
		services.stub(IMenuService, disposables.add(services.createInstance(MenuService)));
		services.stub(IReplaceService, new class extends mock<IReplaceService>() { }());
		services.stub(IEditorProgressService, new class extends mock<IEditorProgressService>() {
			override async showWhile(promise: Promise<unknown>) { await promise; }
		}());
		services.stub(INotebookEditorService, new class extends mock<INotebookEditorService>() {
			override onDidAddNotebookEditor = Event.None;
			override retrieveExistingWidgetFromURI() { return undefined; }
		}());
		const empty = { results: [], messages: [] };
		services.stub(INotebookSearchService, new class extends mock<INotebookSearchService>() {
			override notebookSearch() {
				return { openFilesToScan: new ResourceSet(), allScannedFiles: Promise.resolve(new ResourceSet()), completeData: Promise.resolve(empty) };
			}
		}());
		const started = new DeferredPromise<void>();
		const finish = new DeferredPromise<void>();
		services.stub(ISearchService, new class extends mock<ISearchService>() {
			override textSearchSplitSyncAsync(query: ITextQuery) {
				const text = query.contentPattern.pattern;
				const match = new TextSearchMatch(text, { startLineNumber: 0, startColumn: 0, endLineNumber: 0, endColumn: text.length });
				const results = [{ resource: URI.file('/matches.txt'), results: [match] }];
				if (text === 'river') { started.complete(); }
				return { syncResults: { results, messages: [] }, asyncResults: text === 'river' ? finish.p.then(() => empty) : Promise.resolve(empty) };
			}
		}());
		const host = append(mainWindow.document.body, $('.monaco-workbench'));
		disposables.add(toDisposable(() => host.remove()));
		const pane = disposables.add(services.createInstance(SearchEditor, new TestEditorGroupView(1)));
		pane.create(host);
		const createInput = (query: string) => disposables.add(services.invokeFunction(getOrMakeSearchEditorInput, {
			from: 'rawData', resultsContents: '', config: { query }, modelUri: resource.with({ fragment: query }),
		}));
		const river = createInput('river');
		const city = createInput('city');
		const show = (input: typeof river) => pane.setInput(input, { preserveFocus: true }, { newInGroup: true }, CancellationToken.None);
		await show(river);
		const first = pane.triggerSearch();
		await started.p;
		await show(city);
		await pane.triggerSearch();
		await finish.complete();
		await first;
		await show(river);
		const result = async (input: typeof river) => (await input.resolveModels()).resultsModel.getLineContent(4);
		assert.deepStrictEqual([await result(river), await result(city)], ['  1: river', '  1: city']);
	});

	test('match foreground preserves normal syntax colors and follows high contrast themes', () => {
		const editor = append(mainWindow.document.body, $('.monaco-editor.vs-dark'));
		disposables.add(toDisposable(() => editor.remove()));
		const stylesheet = append(editor, $('style'));
		stylesheet.textContent = '.test-search-syntax { color: rgb(180, 102, 149); }';
		const match = append(editor, $('span.test-search-syntax.search-editor-find-match-inline'));
		const colors = [mainWindow.getComputedStyle(match).color];
		for (const [theme, foreground] of [['hc-black', '#ffffff'], ['hc-light', '#000000'], ['vs', '']] as const) {
			editor.className = `monaco-editor ${theme}`;
			editor.style.setProperty('--vscode-editor-findMatchHighlightForeground', foreground);
			colors.push(mainWindow.getComputedStyle(match).color);
		}
		assert.deepStrictEqual(colors, ['rgb(180, 102, 149)', 'rgb(255, 255, 255)', 'rgb(0, 0, 0)', 'rgb(180, 102, 149)']);
	});

	test('does not delete a replacement model when disposed', () => {
		const modelReference = { resolve: () => Promise.reject(new Error('Not implemented')) };
		searchEditorModelFactory.models.set(resource, modelReference);
		const model = new SearchEditorModel(resource);

		const replacementModelReference = { resolve: () => Promise.reject(new Error('Not implemented')) };
		searchEditorModelFactory.models.set(resource, replacementModelReference);
		model.dispose();

		assert.strictEqual(searchEditorModelFactory.models.get(resource), replacementModelReference);
	});

	test('releases the previous config listener when the models are resolved again', async () => {
		const services = workbenchInstantiationService(undefined, disposables);
		let disposeCount = 0;
		const configurationModel = upcastPartial<SearchConfigurationModel>({ onConfigDidUpdate: () => ({ dispose: () => disposeCount++ }) });
		searchEditorModelFactory.models.set(resource, { resolve: () => Promise.resolve(upcastPartial<SearchEditorData>({ configurationModel })) });
		const input = services.invokeFunction(getOrMakeSearchEditorInput, { from: 'model', modelUri: resource });
		await input.resolveModels();
		await input.resolveModels();
		const beforeDispose = disposeCount;

		// Disposing the input must only dispose the current listener, not the previous one again
		input.dispose();

		assert.deepStrictEqual([beforeDispose, disposeCount], [1, 2]);
	});
});
