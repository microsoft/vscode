/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AiSettingsSearchResultKind } from '../../common/aiSettingsSearch.js';
import { AiSettingsSearchService } from '../../common/aiSettingsSearchService.js';

suite('AiSettingsSearchService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let service: AiSettingsSearchService;

	setup(() => {
		service = store.add(new AiSettingsSearchService());
		store.add(service.registerSettingsSearchProvider({ searchSettings: () => { } }));
	});

	const sendEmbeddings = (query: string) => service.handleSearchResult({ query, kind: AiSettingsSearchResultKind.EMBEDDED, settings: ['embedded'] });
	const sendRanked = (query: string) => service.handleSearchResult({ query, kind: AiSettingsSearchResultKind.LLM_RANKED, settings: ['ranked'] });
	const getResults = (query: string) => Promise.all([
		service.getEmbeddingsResults(query, CancellationToken.None),
		service.getLLMRankedResults(query, CancellationToken.None)
	]);

	test('returns results that arrive after they are requested', async () => {
		service.startSearch('first', CancellationToken.None);
		const results = getResults('first');
		sendEmbeddings('first');
		sendRanked('first');
		assert.deepStrictEqual(await results, [['embedded'], ['ranked']]);
	});

	test('keeps a running search when another search starts', async () => {
		service.startSearch('first', CancellationToken.None);
		sendEmbeddings('first');
		service.startSearch('second', CancellationToken.None);
		sendRanked('first');
		assert.deepStrictEqual(await getResults('first'), [['embedded'], ['ranked']]);
	});

	test('does not keep the results of finished searches', async () => {
		service.startSearch('first', CancellationToken.None);
		sendEmbeddings('first');
		sendRanked('first');
		await getResults('first');
		service.startSearch('second', CancellationToken.None);
		assert.deepStrictEqual(await getResults('first'), [null, null]);
	});

	test('keeps the ranked results until they are requested when another search starts', async () => {
		service.startSearch('first', CancellationToken.None);
		sendEmbeddings('first');
		sendRanked('first');
		const embeddings = await service.getEmbeddingsResults('first', CancellationToken.None);
		service.startSearch('second', CancellationToken.None);
		const ranked = await service.getLLMRankedResults('first', CancellationToken.None);
		assert.deepStrictEqual([embeddings, ranked], [['embedded'], ['ranked']]);
	});

	test('does not keep late results of cancelled searches', async () => {
		service.startSearch('first', CancellationToken.Cancelled);
		service.startSearch('second', CancellationToken.None);
		sendEmbeddings('first');
		sendRanked('first');
		assert.deepStrictEqual(await getResults('first'), [null, null]);
	});
});
