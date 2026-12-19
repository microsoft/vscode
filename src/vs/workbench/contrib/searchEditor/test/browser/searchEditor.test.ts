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
		const createSearch = () => ({ started: new DeferredPromise<void>(), results: new DeferredPromise<ISearchComplete>() });
		const first = createSearch();
		const second = createSearch();
		let searches = 0;
		services.stub(ISearchService, new class extends mock<ISearchService>() {
			override textSearchSplitSyncAsync() {
				const { started, results } = searches++ === 0 ? first : second;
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
		const createInput = (query: string) => store.add(services.invokeFunction(getOrMakeSearchEditorInput, { from: 'rawData', resultsContents: '', config: { query } }));
		const forecast = createInput('forecast');
		const alerts = createInput('alerts');
		const open = (input: typeof forecast) => pane.setInput(input, { preserveFocus: true }, { newInGroup: true }, CancellationToken.None);
		await open(forecast);
		// In the full macOS WebKit run the real `Date` can come back while this test runs, so stub `now` on it from a
		// sandbox of its own rather than install a fake `Date`.
		const sandbox = sinon.createSandbox();
		store.add(toDisposable(() => sandbox.restore()));
		let now = Date.now();
		sandbox.stub(Date, 'now').callsFake(() => now);
		const search = pane.triggerSearch();
		await Promise.race([first.started.p, search]);
		const forecastOperation = forecast.model.ongoingSearchOperation;
		pane.clearInput();
		now += 200;
		await open(forecast);
		await open(alerts);
		const otherSearch = pane.triggerSearch();
		await Promise.race([second.started.p, otherSearch]);
		const alertsOperation = alerts.model.ongoingSearchOperation;
		now += 400;
		await open(forecast);
		await open(alerts);
		await first.results.complete(empty);
		await search;
		await second.results.complete(empty);
		await otherSearch;
		await open(forecast);
		const delaysFor = (operation: typeof forecastOperation) => progress.filter(report => report.promise === operation).map(report => report.delay);
		assert.deepStrictEqual({
			searches,
			reports: progress.length,
			forecast: delaysFor(forecastOperation),
			alerts: delaysFor(alertsOperation),
		}, { searches: 2, reports: 5, forecast: [500, 300, 0], alerts: [500, 100] });
	});
});
