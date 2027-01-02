/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import * as glob from '../../../../../base/common/glob.js';
import { FileAccess } from '../../../../../base/common/network.js';
import * as path from '../../../../../base/common/path.js';
import { isLinux, isWindows } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { flakySuite, getRandomTestPath } from '../../../../../base/test/node/testUtils.js';
import { deserializeSearchError, IFolderQuery, ISearchRange, ISerializedFileMatch, ITextQuery, ITextSearchContext, ITextSearchMatch, QueryType, SearchErrorCode } from '../../common/search.js';
import { TextSearchCompleteMessageType } from '../../common/searchExtTypes.js';
import { TextSearchEngineAdapter } from '../../node/textSearchAdapter.js';
import { createCrossLinkedFolders } from './symlinkLoopFixture.js';

const TEST_FIXTURES = path.normalize(FileAccess.asFileUri('vs/workbench/services/search/test/node/fixtures').fsPath);
const EXAMPLES_FIXTURES = path.join(TEST_FIXTURES, 'examples');
const MORE_FIXTURES = path.join(TEST_FIXTURES, 'more');
const TEST_ROOT_FOLDER: IFolderQuery = { folder: URI.file(TEST_FIXTURES) };
const ROOT_FOLDER_QUERY: IFolderQuery[] = [
	TEST_ROOT_FOLDER
];

const MULTIROOT_QUERIES: IFolderQuery[] = [
	{ folder: URI.file(EXAMPLES_FIXTURES) },
	{ folder: URI.file(MORE_FIXTURES) }
];

function doSearchTest(query: ITextQuery, expectedResultCount: number | Function): Promise<ISerializedFileMatch[]> {
	const engine = new TextSearchEngineAdapter(query);

	let c = 0;
	const results: ISerializedFileMatch[] = [];
	return engine.search(new CancellationTokenSource().token, _results => {
		if (_results) {
			c += _results.reduce((acc, cur) => acc + cur.numMatches!, 0);
			results.push(..._results);
		}
	}, () => { }).then(() => {
		if (typeof expectedResultCount === 'function') {
			assert(expectedResultCount(c));
		} else {
			assert.strictEqual(c, expectedResultCount, `rg ${c} !== ${expectedResultCount}`);
		}

		return results;
	});
}

flakySuite('TextSearch-integration', function () {

	test('Text: GameOfLife', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'GameOfLife' },
		};

		return doSearchTest(config, 4);
	});

	test('Text: GameOfLife (RegExp)', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'Game.?fL\\w?fe', isRegExp: true }
		};

		return doSearchTest(config, 4);
	});

	test('Text: GameOfLife (unicode escape sequences)', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'G\\u{0061}m\\u0065OfLife', isRegExp: true }
		};

		return doSearchTest(config, 4);
	});

	test('Text: GameOfLife (PCRE2 lookbehind)', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: '(?<!a)G\\u{0061}m\\u0065OfLife', isRegExp: true }
		};

		return doSearchTest(config, 4);
	});

	test('Text: GameOfLife (PCRE2 RegExp)', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'Life(?!P)', isRegExp: true }
		};

		return doSearchTest(config, 8);
	});

	test('Text: GameOfLife (RegExp to EOL)', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'GameOfLife.*', isRegExp: true }
		};

		return doSearchTest(config, 4);
	});

	test('Text: GameOfLife (Word Match, Case Sensitive)', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'GameOfLife', isWordMatch: true, isCaseSensitive: true }
		};

		return doSearchTest(config, 4);
	});

	test('Text: GameOfLife (Word Match, Spaces)', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: ' GameOfLife ', isWordMatch: true }
		};

		return doSearchTest(config, 1);
	});

	test('Text: GameOfLife (Word Match, Punctuation and Spaces)', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: ', as =', isWordMatch: true }
		};

		return doSearchTest(config, 1);
	});

	test('Text: Helvetica (UTF 16)', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'Helvetica' }
		};

		return doSearchTest(config, 3);
	});

	test('Text: e', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'e' }
		};

		return doSearchTest(config, 785);
	});

	test('Text: e (with excludes)', () => {
		const config: any = {
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'e' },
			excludePattern: { '**/examples': true }
		};

		return doSearchTest(config, 391);
	});

	test('Text: e (with exclude exception)', () => {
		const config: any = {
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'e' },
			excludePattern: { '**/examples': true, '!examples/small.js': true }
		};

		return doSearchTest(config, 414);
	});

	test('Text: exclude exception results only include paths that the exception matches', () => {
		// ripgrep matches `**.js` at any depth, VS Code only at the top level
		return doSearchTest({
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'e' },
			excludePattern: { 'examples': true, '!**.js': true }
		}, 391);
	});

	test('Text: exclude exception results skip folders of the query that are inside the folder', () => {
		return doSearchTest({
			type: QueryType.Text,
			folderQueries: [TEST_ROOT_FOLDER, { folder: URI.file(EXAMPLES_FIXTURES) }],
			contentPattern: { pattern: 'e' },
			excludePattern: { 'examples': true, '!**/small.js': true }
		}, 785);
	});

	(isLinux ? test.skip : test)('Text: exclude exception results skip folders of the query that are inside the folder with different casing', () => {
		return doSearchTest({
			type: QueryType.Text,
			folderQueries: [{ folder: URI.file(path.join(path.dirname(TEST_FIXTURES), 'Fixtures')) }, { folder: URI.file(EXAMPLES_FIXTURES) }],
			contentPattern: { pattern: 'e' },
			ignoreGlobCase: true,
			excludePattern: { 'examples': true, '!**/small.js': true }
		}, 785);
	});

	test('Text: exclude exception results that are filtered out do not use up the result limit', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'e' },
			includePattern: { 'examples/employee.js': true },
			excludePattern: { 'examples': true, '!examples': true },
			maxResults: 1
		};

		return doSearchTest(config, 1);
	});

	test('Text: exclude exception re-includes gitignored and excluded files once', async () => {
		const root = getRandomTestPath(tmpdir(), 'vsctests', 'textsearch-exclude-exceptions');
		try {
			await fs.promises.mkdir(path.join(root, 'build'), { recursive: true });
			await fs.promises.mkdir(path.join(root, 'node_modules', '@types'), { recursive: true });
			await fs.promises.writeFile(path.join(root, '.gitignore'), 'build/\n');
			await fs.promises.writeFile(path.join(root, 'build', 'keep.txt'), 'needle');
			await fs.promises.writeFile(path.join(root, 'build', 'drop.txt'), 'needle');
			await fs.promises.writeFile(path.join(root, 'node_modules', '@types', 'index.d.ts'), 'needle');
			await fs.promises.writeFile(path.join(root, 'node_modules', 'other.txt'), 'needle');
			await fs.promises.writeFile(path.join(root, 'a.txt'), 'needle');

			const results = await doSearchTest({
				type: QueryType.Text,
				folderQueries: [{ folder: URI.file(root), disregardIgnoreFiles: false }],
				contentPattern: { pattern: 'needle' },
				excludePattern: { 'node_modules': true, '!node_modules/@types': true, '!build/keep.txt': true, '!a.txt': true }
			}, 3);

			assert.deepStrictEqual(results.map(result => path.relative(root, result.path!).replace(/\\/g, '/')).sort(), ['a.txt', 'build/keep.txt', 'node_modules/@types/index.d.ts']);
		} finally {
			await fs.promises.rm(root, { recursive: true, force: true });
		}
	});

	test('Text: exclude exception with a parent folder segment does not search outside the folder', async () => {
		const root = getRandomTestPath(tmpdir(), 'vsctests', 'textsearch-exclude-exception-parent');
		try {
			await fs.promises.mkdir(path.join(root, 'folder'), { recursive: true });
			await fs.promises.writeFile(path.join(root, 'folder', 'a.txt'), 'needle');
			await fs.promises.writeFile(path.join(root, 'secret.txt'), 'needle');

			const results = await doSearchTest({
				type: QueryType.Text,
				folderQueries: [{ folder: URI.file(path.join(root, 'folder')) }],
				contentPattern: { pattern: 'needle' },
				excludePattern: { '!../secret.txt': true }
			}, 1);

			assert.deepStrictEqual(results.map(result => path.relative(root, result.path!).replace(/\\/g, '/')), ['folder/a.txt']);
		} finally {
			await fs.promises.rm(root, { recursive: true, force: true });
		}
	});

	test('Text: e (with includes)', () => {
		const config: any = {
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'e' },
			includePattern: { '**/examples/**': true }
		};

		return doSearchTest(config, 394);
	});

	// TODO
	// test('Text: e (with absolute path excludes)', () => {
	// 	const config: any = {
	// 		folderQueries: ROOT_FOLDER_QUERY,
	// 		contentPattern: { pattern: 'e' },
	// 		excludePattern: makeExpression(path.join(TEST_FIXTURES, '**/examples'))
	// 	};

	// 	return doSearchTest(config, 394);
	// });

	// test('Text: e (with mixed absolute/relative path excludes)', () => {
	// 	const config: any = {
	// 		folderQueries: ROOT_FOLDER_QUERY,
	// 		contentPattern: { pattern: 'e' },
	// 		excludePattern: makeExpression(path.join(TEST_FIXTURES, '**/examples'), '*.css')
	// 	};

	// 	return doSearchTest(config, 310);
	// });

	test('Text: sibling exclude', () => {
		const config: any = {
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'm' },
			includePattern: makeExpression('**/site*'),
			excludePattern: { '*.css': { when: '$(basename).less' } }
		};

		return doSearchTest(config, 1);
	});

	test('Text: e (with includes and exclude)', () => {
		const config: any = {
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'e' },
			includePattern: { '**/examples/**': true },
			excludePattern: { '**/examples/small.js': true }
		};

		return doSearchTest(config, 371);
	});

	test('Text: a (capped)', () => {
		const maxResults = 520;
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'a' },
			maxResults
		};

		return doSearchTest(config, maxResults);
	});

	test('Text: a (no results)', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'ahsogehtdas' }
		};

		return doSearchTest(config, 0);
	});

	test('Text: -size', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: '-size' }
		};

		return doSearchTest(config, 9);
	});

	test('Multiroot: Conway', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: MULTIROOT_QUERIES,
			contentPattern: { pattern: 'conway' }
		};

		return doSearchTest(config, 8);
	});

	test('Multiroot: e with partial global exclude', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: MULTIROOT_QUERIES,
			contentPattern: { pattern: 'e' },
			excludePattern: makeExpression('**/*.txt')
		};

		return doSearchTest(config, 394);
	});

	test('Multiroot: e with global excludes', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: MULTIROOT_QUERIES,
			contentPattern: { pattern: 'e' },
			excludePattern: makeExpression('**/*.txt', '**/*.js')
		};

		return doSearchTest(config, 0);
	});

	test('Multiroot: e with folder exclude', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: [
				{
					folder: URI.file(EXAMPLES_FIXTURES), excludePattern: [{
						pattern: makeExpression('**/e*.js')
					}]
				},
				{ folder: URI.file(MORE_FIXTURES) }
			],
			contentPattern: { pattern: 'e' }
		};

		return doSearchTest(config, 298);
	});

	test('Text: 语', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: '语' }
		};

		return doSearchTest(config, 1).then(results => {
			const matchRange = (<ITextSearchMatch>results[0].results![0]).rangeLocations.map(e => e.source);
			assert.deepStrictEqual(matchRange, [{
				startLineNumber: 0,
				startColumn: 1,
				endLineNumber: 0,
				endColumn: 2
			}]);
		});
	});

	test('Multiple matches on line: h\\d,', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'h\\d,', isRegExp: true }
		};

		return doSearchTest(config, 15).then(results => {
			assert.strictEqual(results.length, 3);
			assert.strictEqual(results[0].results!.length, 1);
			const match = <ITextSearchMatch>results[0].results![0];
			assert.strictEqual((<ISearchRange[]>match.rangeLocations.map(e => e.source)).length, 5);
		});
	});

	test('Search with context matches', () => {
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'compiler.typeCheck();' },
			surroundingContext: 1,
		};

		return doSearchTest(config, 3).then(results => {
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].results!.length, 3);
			assert.strictEqual((<ITextSearchContext>results[0].results![0]).lineNumber, 24);
			assert.strictEqual((<ITextSearchContext>results[0].results![0]).text, '        compiler.addUnit(prog,"input.ts");');
			assert.strictEqual((<ITextSearchContext>results[0].results![2]).lineNumber, 26);
			assert.strictEqual((<ITextSearchContext>results[0].results![2]).text, '        compiler.emit();');
		});
	});

	// Creating symbolic links requires elevated privileges on Windows
	(isWindows ? test.skip : test)('Text: stops following symbolic links that form too many loops #143060', async () => {
		const root = getRandomTestPath(tmpdir(), 'vsctests', 'textsearch-symlink-loops');
		try {
			const files = await createCrossLinkedFolders(root, 8, 'needle');
			const engine = new TextSearchEngineAdapter({
				type: QueryType.Text,
				folderQueries: [{ folder: URI.file(root) }],
				contentPattern: { pattern: 'needle' }
			});

			const paths: string[] = [];
			const complete = await engine.search(new CancellationTokenSource().token, matches => paths.push(...matches.map(match => match.path!)), () => { });

			assert.deepStrictEqual({
				hasDuplicates: new Set(paths).size !== paths.length,
				missingFiles: files.filter(file => !paths.includes(file)),
				messageTypes: complete.messages.map(message => message.type)
			}, {
				hasDuplicates: false,
				missingFiles: [],
				messageTypes: [TextSearchCompleteMessageType.Warning]
			});
		} finally {
			await fs.promises.rm(root, { recursive: true, force: true });
		}
	});

	test('Text: more includes and excludes than fit on a command line', async () => {
		const many = (prefix: string) => Array.from({ length: 2000 }, (_, i) => `${prefix}-${i}.js`);
		const config: ITextQuery = {
			type: QueryType.Text,
			folderQueries: ROOT_FOLDER_QUERY,
			contentPattern: { pattern: 'e' },
			includePattern: makeExpression('**/examples/**', ...many('**/missing-include')),
			excludePattern: makeExpression(...many('**/missing-exclude'), '**/NullPoinderException.js')
		};

		const results = await doSearchTest(config, (count: number) => count > 0);

		assert.deepStrictEqual(
			[...new Set(results.map(result => path.basename(result.path!)))].sort(),
			['company.js', 'employee.js', 'small.js']);
	});

	suite('error messages', () => {
		test('invalid encoding', () => {
			const config: ITextQuery = {
				type: QueryType.Text,
				folderQueries: [
					{
						...TEST_ROOT_FOLDER,
						fileEncoding: 'invalidEncoding'
					}
				],
				contentPattern: { pattern: 'test' },
			};

			return doSearchTest(config, 0).then(() => {
				throw new Error('expected fail');
			}, err => {
				const searchError = deserializeSearchError(err);
				assert.strictEqual(searchError.message, 'Unknown encoding: invalidEncoding');
				assert.strictEqual(searchError.code, SearchErrorCode.unknownEncoding);
			});
		});

		test('invalid regex case 1', () => {
			const config: ITextQuery = {
				type: QueryType.Text,
				folderQueries: ROOT_FOLDER_QUERY,
				contentPattern: { pattern: ')', isRegExp: true },
			};

			return doSearchTest(config, 0).then(() => {
				throw new Error('expected fail');
			}, err => {
				const searchError = deserializeSearchError(err);
				const regexParseErrorForUnclosedParenthesis = 'Regex parse error: unmatched closing parenthesis';
				assert.strictEqual(searchError.message, regexParseErrorForUnclosedParenthesis);
				assert.strictEqual(searchError.code, SearchErrorCode.regexParseError);
			});
		});

		test('invalid regex case 2', () => {
			const config: ITextQuery = {
				type: QueryType.Text,
				folderQueries: ROOT_FOLDER_QUERY,
				contentPattern: { pattern: '(?<!a.*)', isRegExp: true },
			};

			return doSearchTest(config, 0).then(() => {
				throw new Error('expected fail');
			}, err => {
				const searchError = deserializeSearchError(err);
				const regexParseErrorForLookAround = 'Regex parse error: length of lookbehind assertion is not limited';
				assert.strictEqual(searchError.message, regexParseErrorForLookAround);
				assert.strictEqual(searchError.code, SearchErrorCode.regexParseError);
			});
		});
	});
});

function makeExpression(...patterns: string[]): glob.IExpression {
	return patterns.reduce((glob, pattern) => {
		// glob.ts needs forward slashes
		pattern = pattern.replace(/\\/g, '/');
		glob[pattern] = true;
		return glob;
	}, Object.create(null));
}
