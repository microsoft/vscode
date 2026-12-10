/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../../base/test/common/utils.js';
import { findSessionTitleTokens, ISessionTitleCandidate, matchSessionByTitle, normalizeSessionTitle, SessionTitleMatchKind } from '../../../../../browser/widget/input/editor/sessionTitleMatcher.js';

suite('sessionTitleMatcher', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const uri = (id: string): URI => URI.from({ scheme: 'vscode-chat', path: `/${id}` });
	const candidate = (title: string, id: string): ISessionTitleCandidate => ({ title, resource: uri(id) });

	test('normalizeSessionTitle folds case and collapses whitespace', () => {
		assert.strictEqual(normalizeSessionTitle('  Fix   The  BUILD  '), 'fix the build');
	});

	test('exact normalized match resolves', () => {
		const candidates = [candidate('Fix the build', 'a'), candidate('Refactor parser', 'b')];
		const result = matchSessionByTitle('Fix the build', candidates);
		assert.strictEqual(result.kind, SessionTitleMatchKind.Resolved);
		assert.strictEqual(result.resource?.toString(), uri('a').toString());
	});

	test('match ignores case and extra whitespace', () => {
		const candidates = [candidate('Fix The   Build', 'a')];
		const result = matchSessionByTitle('  fix the  build ', candidates);
		assert.strictEqual(result.kind, SessionTitleMatchKind.Resolved);
		assert.strictEqual(result.resource?.toString(), uri('a').toString());
	});

	test('duplicate titles are ambiguous', () => {
		const candidates = [candidate('Fix the build', 'a'), candidate('fix the build', 'b')];
		const result = matchSessionByTitle('Fix the build', candidates);
		assert.strictEqual(result.kind, SessionTitleMatchKind.Ambiguous);
		assert.strictEqual(result.resource, undefined);
	});

	test('unique whole-word prefix resolves', () => {
		const candidates = [candidate('Fix the build', 'a'), candidate('Refactor parser', 'b')];
		const result = matchSessionByTitle('Fix the', candidates);
		assert.strictEqual(result.kind, SessionTitleMatchKind.Resolved);
		assert.strictEqual(result.resource?.toString(), uri('a').toString());
	});

	test('shared prefix is ambiguous', () => {
		const candidates = [candidate('Fix the build', 'a'), candidate('Fix the tests', 'b')];
		const result = matchSessionByTitle('Fix the', candidates);
		assert.strictEqual(result.kind, SessionTitleMatchKind.Ambiguous);
	});

	test('mid-word prefix does not match', () => {
		const candidates = [candidate('Fix the build', 'a')];
		const result = matchSessionByTitle('Fix th', candidates);
		assert.strictEqual(result.kind, SessionTitleMatchKind.NotFound);
	});

	test('unknown title is not found', () => {
		const candidates = [candidate('Fix the build', 'a')];
		assert.strictEqual(matchSessionByTitle('Deploy staging', candidates).kind, SessionTitleMatchKind.NotFound);
	});

	test('empty typed title is not found', () => {
		const candidates = [candidate('Fix the build', 'a')];
		assert.strictEqual(matchSessionByTitle('   ', candidates).kind, SessionTitleMatchKind.NotFound);
	});

	test('exact match wins over another title having it as prefix', () => {
		const candidates = [candidate('Fix the', 'a'), candidate('Fix the build', 'b')];
		const result = matchSessionByTitle('Fix the', candidates);
		assert.strictEqual(result.kind, SessionTitleMatchKind.Resolved);
		assert.strictEqual(result.resource?.toString(), uri('a').toString());
	});

	test('findSessionTitleTokens finds one token per line to end of line', () => {
		const text = 'please continue #session:Fix the build\nand #session:Refactor parser then stop';
		const tokens = findSessionTitleTokens(text);
		assert.strictEqual(tokens.length, 2);
		assert.strictEqual(tokens[0].rawTitle, 'Fix the build');
		assert.strictEqual(tokens[1].rawTitle, 'Refactor parser then stop');
		assert.strictEqual(text.substring(tokens[0].start, tokens[0].end), '#session:Fix the build');
	});

	test('findSessionTitleTokens skips empty titles and is case-insensitive on the prefix', () => {
		const tokens = findSessionTitleTokens('a #session:   \n#SESSION:Real title');
		assert.strictEqual(tokens.length, 1);
		assert.strictEqual(tokens[0].rawTitle, 'Real title');
	});
});
