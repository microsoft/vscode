/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Progress } from '../../../../../platform/progress/common/progress.js';
import { DEFAULT_MAX_SEARCH_RESULTS, IFileMatch, ITextQuery, ITextSearchMatch, QueryType } from '../../common/search.js';
import { ProviderResult, Range, TextSearchComplete2, TextSearchMatch2, TextSearchProviderOptions, TextSearchProvider2, TextSearchQuery2, TextSearchResult2 } from '../../common/searchExtTypes.js';
import { TextSearchManager } from '../../common/textSearchManager.js';
import { NativeTextSearchManager } from '../../node/textSearchManager.js';

suite('NativeTextSearchManager', () => {
	test('shares sibling lookups only while a directory read is pending', async () => {
		const query: ITextQuery = {
			type: QueryType.Text,
			contentPattern: { pattern: 'a' },
			folderQueries: [{ folder: URI.file('/folder') }],
			excludePattern: { '**/*.js': { when: '$(basename).ts' } }
		};
		let files = ['a.js', 'a.ts', 'b.js'];
		const provider: TextSearchProvider2 = {
			async provideTextSearchResults(_query, _options, progress) {
				const range = new Range(0, 0, 0, 1);
				const report = (file: string) => {
					progress.report(new TextSearchMatch2(URI.file('/folder/' + file), [{ sourceRange: range, previewRange: range }], 'a'));
				};
				report('sub/a.js');
				report('a.js');
				report('b.js');
				report('a.js');

				await Promise.resolve();
				files = ['a.js', 'b.js', 'b.ts'];
				report('a.js');
				report('b.js');
				return null;
			}
		};
		const reads: string[] = [];
		const manager = new TextSearchManager({ query, provider }, {
			readdir: async directory => {
				reads.push(directory.path);
				return directory.path === '/folder' ? files : ['a.js'];
			},
			toCanonicalName: encoding => encoding
		}, 'searchProcess');

		const matches: IFileMatch[] = [];
		await manager.search(results => matches.push(...results), CancellationToken.None);
		assert.deepStrictEqual(matches.map(match => match.resource.path).sort(), ['/folder/a.js', '/folder/b.js', '/folder/sub/a.js']);
		assert.deepStrictEqual(reads, ['/folder/sub', '/folder', '/folder']);
	});

	test('fixes encoding', async () => {
		let correctEncoding = false;
		const provider: TextSearchProvider2 = {
			provideTextSearchResults(query: TextSearchQuery2, options: TextSearchProviderOptions, progress: Progress<TextSearchResult2>, token: CancellationToken): ProviderResult<TextSearchComplete2> {
				correctEncoding = options.folderOptions[0].encoding === 'windows-1252';

				return null;
			}
		};

		const query: ITextQuery = {
			type: QueryType.Text,
			contentPattern: {
				pattern: 'a'
			},
			folderQueries: [{
				folder: URI.file('/some/folder'),
				fileEncoding: 'windows1252'
			}]
		};

		const m = new NativeTextSearchManager(query, provider);
		await m.search(() => { }, CancellationToken.None);

		assert.ok(correctEncoding);
	});

	test('handles result from unmatched folder gracefully via optional chaining', async () => {
		let receivedResults = 0;
		const provider: TextSearchProvider2 = {
			provideTextSearchResults(query: TextSearchQuery2, options: TextSearchProviderOptions, progress: Progress<TextSearchResult2>, token: CancellationToken): ProviderResult<TextSearchComplete2> {
				const range = new Range(0, 0, 0, 5);

				// Report a result from a folder that IS in the query - should be received
				progress.report(new TextSearchMatch2(
					URI.file('/folder1/test.txt'),
					[{ sourceRange: range, previewRange: range }],
					'test match'
				));

				// Report a result from a folder that is NOT in the query
				// This exercises: folderQuery?.folder?.scheme where folderQuery is undefined
				// The optional chaining should handle this gracefully without throwing
				progress.report(new TextSearchMatch2(
					URI.file('/unknown/folder/file.txt'),
					[{ sourceRange: range, previewRange: range }],
					'unmatched result'
				));

				return null;
			}
		};

		const query: ITextQuery = {
			type: QueryType.Text,
			contentPattern: {
				pattern: 'a'
			},
			folderQueries: [
				{ folder: URI.file('/folder1') }
			]
		};

		const m = new NativeTextSearchManager(query, provider);
		// This should not throw even though a result from an unmatched folder was reported
		await m.search((results) => {
			receivedResults += results.length;
		}, CancellationToken.None);

		// Should only receive 1 result (the one from /folder1)
		// The result from /unknown/folder should be silently ignored
		assert.strictEqual(receivedResults, 1);
	});

	test('limits the results to the default limit when the query does not specify one', async () => {
		const provider: TextSearchProvider2 = {
			provideTextSearchResults(query: TextSearchQuery2, options: TextSearchProviderOptions, progress: Progress<TextSearchResult2>, token: CancellationToken): ProviderResult<TextSearchComplete2> {
				const range = new Range(0, 0, 0, 1);
				progress.report(new TextSearchMatch2(URI.file('/folder/a.txt'), Array.from({ length: DEFAULT_MAX_SEARCH_RESULTS + 1 }, () => ({ sourceRange: range, previewRange: range })), 'a'));

				return null;
			}
		};

		const query: ITextQuery = {
			type: QueryType.Text,
			contentPattern: { pattern: 'a' },
			folderQueries: [{ folder: URI.file('/folder') }]
		};

		const matches: IFileMatch[] = [];
		const complete = await new NativeTextSearchManager(query, provider).search(results => matches.push(...results), CancellationToken.None);

		assert.deepStrictEqual({
			limitHit: complete.limitHit,
			resultCount: matches.flatMap(match => match.results ?? []).reduce((count, result) => count + (result as ITextSearchMatch).rangeLocations.length, 0),
		}, {
			limitHit: true,
			resultCount: DEFAULT_MAX_SEARCH_RESULTS,
		});
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});
