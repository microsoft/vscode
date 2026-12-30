/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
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

	const sendResults = (query: string) => {
		service.handleSearchResult({ query, kind: AiSettingsSearchResultKind.EMBEDDED, settings: [`${query}.embedded`] });
		service.handleSearchResult({ query, kind: AiSettingsSearchResultKind.LLM_RANKED, settings: [`${query}.ranked`] });
	};

	const getResults = async (query: string) => [
		await service.getEmbeddingsResults(query, CancellationToken.None),
		await service.getLLMRankedResults(query, CancellationToken.None)
	];

	test('returns results that arrive before or after they are requested', async () => {
		service.startSearch('early', CancellationToken.None);
		sendResults('early');
		assert.deepStrictEqual(await getResults('early'), [['early.embedded'], ['early.ranked']]);

		service.startSearch('late', CancellationToken.None);
		const results = getResults('late');
		sendResults('late');
		assert.deepStrictEqual(await results, [['late.embedded'], ['late.ranked']]);
	});

	test('keeps a running search when another search starts', async () => {
		service.startSearch('first', CancellationToken.None);
		service.startSearch('second', CancellationToken.None);
		sendResults('second');
		sendResults('first');
		assert.deepStrictEqual(await getResults('first'), [['first.embedded'], ['first.ranked']]);
		assert.deepStrictEqual(await getResults('second'), [['second.embedded'], ['second.ranked']]);
	});

	test('does not keep the results of finished searches', async () => {
		service.startSearch('first', CancellationToken.None);
		sendResults('first');
		await getResults('first');

		service.startSearch('second', CancellationToken.None);
		assert.deepStrictEqual(await getResults('first'), [null, null]);
	});

	test('does not keep late results of cancelled searches', async () => {
		const source = store.add(new CancellationTokenSource());
		service.startSearch('first', source.token);
		source.cancel();

		service.startSearch('second', CancellationToken.None);
		sendResults('first');
		assert.deepStrictEqual(await getResults('first'), [null, null]);
	});
});
