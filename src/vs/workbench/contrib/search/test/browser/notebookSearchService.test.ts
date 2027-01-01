/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { QueryType } from '../../../../services/search/common/search.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { CellFindMatchModel } from '../../../notebook/browser/contrib/find/findModel.js';
import { CellFindMatchWithIndex, IActiveNotebookEditorDelegate, ICellViewModel } from '../../../notebook/browser/notebookBrowser.js';
import { INotebookFindOptions } from '../../../notebook/common/notebookCommon.js';
import { NotebookEditorWidget } from '../../../notebook/browser/notebookEditorWidget.js';
import { NotebookViewModel } from '../../../notebook/browser/viewModel/notebookViewModelImpl.js';
import { INotebookEditorService } from '../../../notebook/browser/services/notebookEditorService.js';
import { NotebookSearchService } from '../../browser/notebookSearch/notebookSearchService.js';

suite('NotebookSearchService', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('removes the highlights of a search without matches from the notebook', async () => {
		const folder = URI.file('/workspace');
		const highlights = new Set<string>();
		const widget = new class extends mock<NotebookEditorWidget>() {
			override get viewModel(): NotebookViewModel | undefined { return upcastPartial<NotebookViewModel>({ uri: URI.joinPath(folder, 'test.ipynb') }); }
			override hasModel(): this is IActiveNotebookEditorDelegate { return true; }
			override async find(query: string, _options: INotebookFindOptions, _token: CancellationToken, _skipWarmup?: boolean, _preview?: boolean, ownerID?: string): Promise<CellFindMatchWithIndex[]> {
				highlights.add(ownerID!);
				return query === 'text' ? [new CellFindMatchModel(upcastPartial<ICellViewModel>({}), 0, [], [{ index: 0 }])] : [];
			}
			override findStop(ownerID?: string): void {
				highlights.delete(ownerID!);
			}
		};
		const instantiationService = workbenchInstantiationService({ configurationService: () => new TestConfigurationService({ search: {} }) }, store);
		instantiationService.stub(INotebookEditorService, { retrieveAllExistingWidgets: () => [{ value: widget }] });
		const service = instantiationService.createInstance(NotebookSearchService);
		const search = (pattern: string, searchID: string) => service.notebookSearch({ type: QueryType.Text, contentPattern: { pattern }, folderQueries: [{ folder }] }, CancellationToken.None, searchID).completeData;

		await search('text', 'search-1');
		await search('missing', 'search-2');

		// the file match of the first search still needs its highlights
		assert.deepStrictEqual([...highlights], ['search-1']);
	});
});
