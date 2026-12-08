/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { raceTimeout } from '../../../../../base/common/async.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { toAgentHostUri } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IBrowserResourceService } from '../../../../../platform/files/common/browserResourceService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ISearchService, QueryType, TextSearchCompleteMessageType } from '../../../search/common/search.js';
import { SearchService } from '../../../search/common/searchService.js';
import { AgentHostFileSystemService } from '../../common/agentHostFileSystemService.js';

suite('AgentHostFileSystemService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('ends a text search in its folders with a message instead of waiting for a provider', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IBrowserResourceService, new class extends mock<IBrowserResourceService>() {
			override registerScheme() { return Disposable.None; }
		});
		const searchService = disposables.add(instantiationService.createInstance(SearchService));
		instantiationService.stub(ISearchService, searchService);
		disposables.add(instantiationService.createInstance(AgentHostFileSystemService));

		const folder = toAgentHostUri(URI.file('/C:/Users/test/project'), 'cloudsandbox__environment');
		const result = await raceTimeout(searchService.textSearch({ type: QueryType.Text, contentPattern: { pattern: 'needle' }, folderQueries: [{ folder }] }), 1000);

		assert.deepStrictEqual(result, {
			results: [],
			limitHit: false,
			messages: [{ type: TextSearchCompleteMessageType.Warning, text: 'Searching file contents is not supported yet in folders on an agent host, such as a GitHub Environment. In those folders, only open editors were searched.' }],
		});
	});
});
