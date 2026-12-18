/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { isWindows } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { URI } from '../../../../../base/common/uri.js';
import { createQueryResourceFilter, getExcludeExceptionCounts, ITextSearchPreviewOptions, OneLineRange, QueryGlobTester, QueryType, resolveExcludeExceptionsForProvider, resolveExcludePatternsForProvider, TextSearchMatch, SearchRange, isFilePatternMatch } from '../../common/search.js';

suite('TextSearchResult', () => {

	const previewOptions1: ITextSearchPreviewOptions = {
		matchLines: 1,
		charsPerLine: 100
	};

	function assertOneLinePreviewRangeText(text: string, result: TextSearchMatch): void {
		assert.strictEqual(result.rangeLocations.length, 1);
		assert.strictEqual(
			result.previewText.substring((result.rangeLocations[0].preview).startColumn, (result.rangeLocations[0].preview).endColumn),
			text);
	}

	function getFirstSourceFromResult(result: TextSearchMatch): OneLineRange {
		return result.rangeLocations.map(e => e.source)[0];
	}

	ensureNoDisposablesAreLeakedInTestSuite();

	test('empty without preview options', () => {
		const range = new OneLineRange(5, 0, 0);
		const result = new TextSearchMatch('', range);
		assert.deepStrictEqual(getFirstSourceFromResult(result), range);
		assertOneLinePreviewRangeText('', result);
	});

	test('empty with preview options', () => {
		const range = new OneLineRange(5, 0, 0);
		const result = new TextSearchMatch('', range, previewOptions1);
		assert.deepStrictEqual(getFirstSourceFromResult(result), range);
		assertOneLinePreviewRangeText('', result);
	});

	test('short without preview options', () => {
		const range = new OneLineRange(5, 4, 7);
		const result = new TextSearchMatch('foo bar', range);
		assert.deepStrictEqual(getFirstSourceFromResult(result), range);
		assertOneLinePreviewRangeText('bar', result);
	});

	test('short with preview options', () => {
		const range = new OneLineRange(5, 4, 7);
		const result = new TextSearchMatch('foo bar', range, previewOptions1);
		assert.deepStrictEqual(getFirstSourceFromResult(result), range);
		assertOneLinePreviewRangeText('bar', result);
	});

	test('leading', () => {
		const range = new OneLineRange(5, 25, 28);
		const result = new TextSearchMatch('long text very long text foo', range, previewOptions1);
		assert.deepStrictEqual(getFirstSourceFromResult(result), range);
		assertOneLinePreviewRangeText('foo', result);
	});

	test('trailing', () => {
		const range = new OneLineRange(5, 0, 3);
		const result = new TextSearchMatch('foo long text very long text long text very long text long text very long text long text very long text long text very long text', range, previewOptions1);
		assert.deepStrictEqual(getFirstSourceFromResult(result), range);
		assertOneLinePreviewRangeText('foo', result);
	});

	test('middle', () => {
		const range = new OneLineRange(5, 30, 33);
		const result = new TextSearchMatch('long text very long text long foo text very long text long text very long text long text very long text long text very long text', range, previewOptions1);
		assert.deepStrictEqual(getFirstSourceFromResult(result), range);
		assertOneLinePreviewRangeText('foo', result);
	});

	test('truncating match', () => {
		const previewOptions: ITextSearchPreviewOptions = {
			matchLines: 1,
			charsPerLine: 1
		};

		const range = new OneLineRange(0, 4, 7);
		const result = new TextSearchMatch('foo bar', range, previewOptions);
		assert.deepStrictEqual(getFirstSourceFromResult(result), range);
		assertOneLinePreviewRangeText('b', result);
	});

	test('one line of multiline match', () => {
		const previewOptions: ITextSearchPreviewOptions = {
			matchLines: 1,
			charsPerLine: 10000
		};

		const range = new SearchRange(5, 4, 6, 3);
		const result = new TextSearchMatch('foo bar\nfoo bar', range, previewOptions);
		assert.deepStrictEqual(getFirstSourceFromResult(result), range);
		assert.strictEqual(result.previewText, 'foo bar\nfoo bar');
		assert.strictEqual(result.rangeLocations.length, 1);
		assert.strictEqual(result.rangeLocations[0].preview.startLineNumber, 0);
		assert.strictEqual(result.rangeLocations[0].preview.startColumn, 4);
		assert.strictEqual(result.rangeLocations[0].preview.endLineNumber, 1);
		assert.strictEqual(result.rangeLocations[0].preview.endColumn, 3);
	});

	test('compacts multiple ranges on long lines', () => {
		const previewOptions: ITextSearchPreviewOptions = {
			matchLines: 1,
			charsPerLine: 10
		};

		const range1 = new SearchRange(5, 4, 5, 7);
		const range2 = new SearchRange(5, 133, 5, 136);
		const range3 = new SearchRange(5, 141, 5, 144);
		const result = new TextSearchMatch('foo bar 123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890 foo bar baz bar', [range1, range2, range3], previewOptions);
		assert.deepStrictEqual(result.rangeLocations.map(e => e.preview), [new OneLineRange(0, 4, 7), new OneLineRange(0, 42, 45), new OneLineRange(0, 50, 53)]);
		assert.strictEqual(result.previewText, 'foo bar 123456⟪ 117 characters skipped ⟫o bar baz bar');
	});

	test('trims lines endings', () => {
		const range = new SearchRange(5, 3, 5, 5);
		const previewOptions: ITextSearchPreviewOptions = {
			matchLines: 1,
			charsPerLine: 10000
		};

		assert.strictEqual(new TextSearchMatch('foo bar\n', range, previewOptions).previewText, 'foo bar');
		assert.strictEqual(new TextSearchMatch('foo bar\r\n', range, previewOptions).previewText, 'foo bar');
	});

	// test('all lines of multiline match', () => {
	// 	const previewOptions: ITextSearchPreviewOptions = {
	// 		matchLines: 5,
	// 		charsPerLine: 10000
	// 	};

	// 	const range = new SearchRange(5, 4, 6, 3);
	// 	const result = new TextSearchResult('foo bar\nfoo bar', range, previewOptions);
	// 	assert.deepStrictEqual(result.range, range);
	// 	assertPreviewRangeText('bar\nfoo', result);
	// });
});

suite('isFilePatternMatch', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('glob match is case-sensitive by default', () => {
		const candidate = { relativePath: 'src/Foo.ts', searchPath: undefined };
		assert.strictEqual(isFilePatternMatch(candidate, '**/*.ts', false), true);
		assert.strictEqual(isFilePatternMatch(candidate, '**/*.TS', false), false);
	});

	test('glob match is case-insensitive when ignoreCase is true', () => {
		const candidate = { relativePath: 'src/Foo.ts', searchPath: undefined };
		assert.strictEqual(isFilePatternMatch(candidate, '**/*.TS', false, true), true);
		assert.strictEqual(isFilePatternMatch(candidate, '**/*.Ts', false, true), true);
	});

	test('glob match with mixed case pattern', () => {
		const candidate = { relativePath: 'src/MyComponent.TSX', searchPath: undefined };
		assert.strictEqual(isFilePatternMatch(candidate, '**/*.tsx', false), false);
		assert.strictEqual(isFilePatternMatch(candidate, '**/*.tsx', false, true), true);
	});
});

suite('createQueryResourceFilter', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('folder excludes apply to open files and their ancestors without crossing roots or overriding exceptions', () => {
		const folder = URI.parse('test://one/workspace');
		const query = { folderQueries: [{ folder, excludePattern: [{ pattern: { '**/node_modules/**': true, 'out': true, '!out/keep': true } }] }] };
		const files = ['node_modules/App.JS', 'Node_Modules/App.JS', 'out/nested/app.js', 'src/out/app.js', 'out/keep/app.js'];
		const results = (ignoreGlobCase: boolean) => {
			const includes = createQueryResourceFilter(query, ignoreGlobCase);
			return files.filter(file => includes(URI.joinPath(folder, file)));
		};

		assert.deepStrictEqual({
			caseSensitive: results(false),
			caseInsensitive: results(true),
			caseInsensitiveFolder: createQueryResourceFilter({ folderQueries: [{ ...query.folderQueries[0], ignoreGlobCase: true }] })(URI.joinPath(folder, 'Node_Modules/App.JS')),
			otherAuthority: createQueryResourceFilter(query)(URI.parse('test://two/workspace/node_modules/App.JS')),
		}, {
			caseSensitive: ['Node_Modules/App.JS', 'src/out/app.js', 'out/keep/app.js'],
			caseInsensitive: ['src/out/app.js', 'out/keep/app.js'],
			caseInsensitiveFolder: false,
			otherAuthority: true,
		});
	});

	test('a based exclusion only filters files under its base and within a matching search path', () => {
		const folder = URI.file('/workspace');
		const query = {
			usingSearchPaths: true,
			folderQueries: [{ folder, includePattern: { '**/*.ts': true }, excludePattern: [{ folder: URI.joinPath(folder, 'src'), pattern: { 'generated': true } }] }]
		};
		const files = ['src/generated/app.ts', 'other/generated/app.ts', 'src/main.ts', 'src/main.js'];
		const includes = createQueryResourceFilter(query);
		assert.deepStrictEqual(files.filter(file => includes(URI.joinPath(folder, file))), ['other/generated/app.ts', 'src/main.ts']);
	});

	test('returns booleans for a global include outside the workspace', () => {
		const includes = createQueryResourceFilter({ folderQueries: [{ folder: URI.file('/workspace') }], includePattern: { '**/*.ts': true } });
		assert.deepStrictEqual(['a.ts', 'b.js'].map(file => includes(URI.file(`/outside/${file}`))), [true, false]);
	});

	(isWindows ? test : test.skip)('normalizes only the drive letter for case-sensitive scoped searches', () => {
		const root = URI.file('C:\\QaRoot');
		const includes = createQueryResourceFilter({
			usingSearchPaths: true,
			folderQueries: [{
				folder: root,
				includePattern: { '**/*.TXT': true },
				excludePattern: [{ folder: URI.file('C:\\QaRoot\\src'), pattern: { generated: true } }]
			}]
		});
		const paths = ['c:\\QaRoot\\src\\file.TXT', 'c:\\qaroot\\src\\file.TXT', 'c:\\QaRoot\\src\\file.txt', 'c:\\QaRoot\\src\\generated\\file.TXT', 'd:\\QaRoot\\src\\file.TXT'];
		assert.deepStrictEqual(paths.map(path => includes(URI.file(path))), [true, false, false, false, false]);
	});
});

suite('exclude exceptions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const folder = URI.file('/workspace');
	const excludePattern = { 'node_modules': true, '**/*.js': { when: '$(basename).ts' }, '!node_modules/@types': true, '!off': false };

	test('QueryGlobTester applies exceptions, also when evaluating sibling clauses asynchronously', async () => {
		const tester = new QueryGlobTester({ type: QueryType.File, folderQueries: [] }, { folder, excludePattern: [{ pattern: excludePattern }] });
		const hasSibling = (name: string) => Promise.resolve(name === 'a.ts');

		assert.deepStrictEqual({
			excluded: tester.matchesExcludesSync('node_modules'),
			includedAsync: await tester.includedInQuery('node_modules', 'node_modules', hasSibling),
			siblingExcludedAsync: await tester.includedInQuery('a.js', 'a.js', hasSibling),
			excepted: tester.isExcepted('node_modules/@types/node/index.d.ts'),
			leadsToException: tester.couldExceptionMatchBeneath('node_modules'),
			unrelatedFolder: tester.couldExceptionMatchBeneath('src'),
		}, {
			excluded: true,
			includedAsync: false,
			siblingExcludedAsync: false,
			excepted: true,
			leadsToException: true,
			unrelatedFolder: false,
		});
	});

	test('providers receive exclude patterns without exceptions', () => {
		assert.deepStrictEqual({
			excludes: resolveExcludePatternsForProvider({ '!gulpfile.js': true }, excludePattern),
			exceptions: resolveExcludeExceptionsForProvider({ '!gulpfile.js': true }, excludePattern),
		}, {
			excludes: ['node_modules'],
			exceptions: ['gulpfile.js', 'node_modules/@types'],
		});
	});

	test('getExcludeExceptionCounts counts distinct exceptions of a query', () => {
		assert.deepStrictEqual(getExcludeExceptionCounts({
			excludePattern: { '!**/Scripts': true },
			folderQueries: [{ folder, excludePattern: [{ pattern: excludePattern }, { pattern: excludePattern }] }],
		}), { excludeExceptionCount: 2, unanchoredExcludeExceptionCount: 1 });
	});
});
