/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { $, append } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../../base/common/map.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEditorProgressService } from '../../../../../platform/progress/common/progress.js';
import { IUserInteractionService, MockUserInteractionService } from '../../../../../platform/userInteraction/browser/userInteractionService.js';
import { ISearchComplete, ISearchService } from '../../../../services/search/common/search.js';
import { TestEditorGroupView, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { INotebookEditorService } from '../../../notebook/browser/services/notebookEditorService.js';
import { IReplaceService } from '../../../search/browser/replace.js';
import { INotebookSearchService } from '../../../search/common/notebookSearch.js';
import { SearchEditor } from '../../browser/searchEditor.js';
import { getOrMakeSearchEditorInput } from '../../browser/searchEditorInput.js';

suite('SearchEditor', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	test('returning to a pending search preserves the original progress deadline without running it again', async () => {
		const config = new TestConfigurationService({ editor: { wordSeparators: ' ' }, search: { searchOnType: false, searchEditor: { defaultNumberOfContextLines: 1 } } });
		store.add(config.onDidChangeConfigurationEmitter);
		const services = workbenchInstantiationService({ configurationService: () => config }, store);
		services.stub(IUserInteractionService, new MockUserInteractionService());
		services.stub(IMenuService, store.add(services.createInstance(MenuService)));
		services.stub(IReplaceService, new class extends mock<IReplaceService>() { }());
		services.stub(INotebookEditorService, new class extends mock<INotebookEditorService>() {
			override onDidAddNotebookEditor = Event.None;
		}());
		const empty = { results: [], messages: [] };
		services.stub(INotebookSearchService, new class extends mock<INotebookSearchService>() {
			override notebookSearch() {
				return { openFilesToScan: new ResourceSet(), completeData: Promise.resolve(empty), allScannedFiles: Promise.resolve(new ResourceSet()) };
			}
		}());
		const started = new DeferredPromise<void>();
		const results = new DeferredPromise<ISearchComplete>();
		let searches = 0;
		services.stub(ISearchService, new class extends mock<ISearchService>() {
			override textSearchSplitSyncAsync() {
				searches++;
				started.complete();
				return { syncResults: empty, asyncResults: results.p };
			}
		}());
		const progress: { promise: Promise<unknown>; delay: number | undefined }[] = [];
		services.stub(IEditorProgressService, new class extends mock<IEditorProgressService>() {
			override async showWhile(promise: Promise<unknown>, delay?: number) {
				progress.push({ promise, delay });
				await promise;
			}
		}());

		const host = append(mainWindow.document.body, $('.monaco-workbench'));
		store.add(toDisposable(() => host.remove()));
		const pane = store.add(services.createInstance(SearchEditor, new TestEditorGroupView(1)));
		pane.create(host);
		const input = store.add(services.invokeFunction(getOrMakeSearchEditorInput, { from: 'rawData', resultsContents: '', config: { query: 'forecast' } }));
		const open = () => pane.setInput(input, { preserveFocus: true }, { newInGroup: true }, CancellationToken.None);
		await open();
		const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
		const search = pane.triggerSearch();
		await Promise.race([started.p, search]);
		pane.clearInput();
		clock.tick(200);
		await open();
		pane.clearInput();
		clock.tick(400);
		await open();
		pane.clearInput();
		await results.complete(empty);
		await search;
		await open();
		assert.deepStrictEqual({
			searches,
			delays: progress.map(report => report.delay),
			sameSearch: progress.every(report => report.promise === progress[0].promise),
		}, { searches: 1, delays: [500, 300, 0], sameSearch: true });
	});
});
