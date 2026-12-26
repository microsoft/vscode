/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { suite, test } from 'vitest';
import { CancellationToken } from '../../../../util/vs/base/common/cancellation';
import { URI } from '../../../../util/vs/base/common/uri';
import { NaiveChunker, trimCommonLeadingWhitespace } from '../naiveChunker';

suite('trimCommonLeadingWhitespace', () => {
	test('should trim common leading spaces', () => {
		const { trimmedLines, shortestLeadingCommonWhitespace } = trimCommonLeadingWhitespace([
			'    const foo = 1;',
			'      const bar = 2;',
			'        const baz = 3;',
		]);

		assert.deepStrictEqual(trimmedLines, [
			'const foo = 1;',
			'  const bar = 2;',
			'    const baz = 3;',
		]);
		assert.strictEqual(shortestLeadingCommonWhitespace, '    ');
	});

	test('should trim common leading tabs', () => {
		const { trimmedLines, shortestLeadingCommonWhitespace } = trimCommonLeadingWhitespace([
			'\t\tconst foo = 1;',
			'\t\t\tconst bar = 2;',
			'\t\t\t\tconst baz = 3;',
		]);

		assert.deepStrictEqual(trimmedLines, [
			'const foo = 1;',
			'\tconst bar = 2;',
			'\t\tconst baz = 3;',
		]);
		assert.strictEqual(shortestLeadingCommonWhitespace, '\t\t');
	});

	test('should handle mixed spaces and tabs', () => {
		const { trimmedLines, shortestLeadingCommonWhitespace } = trimCommonLeadingWhitespace([
			'    const foo = 1;',
			'     \t const bar = 2;',
			'  \t      const baz = 3;',
		]);

		assert.deepStrictEqual(trimmedLines, [
			'  const foo = 1;',
			'   \t const bar = 2;',
			'\t      const baz = 3;',
		]);
		assert.strictEqual(shortestLeadingCommonWhitespace, '  ');
	});
});

function createChunker(): NaiveChunker {
	// Count one token per character so chunk boundaries are easy to predict.
	const tokenizerProvider = { acquireTokenizer: () => ({ tokenLength: async (text: string) => text.length }) };
	return new NaiveChunker({} as any, tokenizerProvider as any);
}

suite('NaiveChunker chunk boundaries', () => {
	test('keeps the first line of a new chunk whole when the next line is more indented', async () => {
		const chunks = await createChunker().chunkFile(URI.file('/a.ts'), 'aaaaaaaa\nbbbbbbbb\n    cccc', { maxTokenLength: 10 }, CancellationToken.None);
		assert.deepStrictEqual(chunks.map(c => c.text), ['aaaaaaaa', 'bbbbbbbb', 'cccc']);
	});

	test('dedents a new chunk by the indentation its own lines share', async () => {
		const chunks = await createChunker().chunkFile(URI.file('/a.ts'), 'foo()\n  barbaz\n    qux1', { maxTokenLength: 8 }, CancellationToken.None);
		assert.deepStrictEqual(chunks.map(c => c.text), ['foo()', 'barbaz', 'qux1']);
	});

	test('does not drop a whole line', async () => {
		const chunks = await createChunker().chunkFile(URI.file('/a.ts'), 'aaaaaaaa\nbbbb\n    cc11', { maxTokenLength: 10 }, CancellationToken.None);
		assert.ok(chunks.some(c => c.text.split('\n').includes('bbbb')), JSON.stringify(chunks.map(c => c.text)));
	});
});
