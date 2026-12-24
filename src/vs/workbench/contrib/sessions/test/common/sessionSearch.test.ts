/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { ISession } from '../../../../services/sessions/common/session.js';
import { focusSessionSearchExcerpt, rankSessionSearchResults } from '../../common/sessionSearch.js';
import type { ISessionSearchResult } from '../../common/sessionsProvider.js';

suite('rankSessionSearchResults', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function result(sessionId: string, score: number, matchInTitle: boolean): ISessionSearchResult {
		return { session: { sessionId } as ISession, score, match: sessionId, highlights: [], matchInTitle };
	}

	test('ranks title matches first and interleaves hosts by their own rank, not by their scores', () => {
		const ranked = rankSessionSearchResults([
			[result('a-msg', 900, false), result('a-title-2', 10, true), result('a-title-1', 20, true)],
			[result('b-title-1', 0.5, true), result('b-msg-1', 0.9, false), result('b-msg-2', 0.1, false), result('a-title-1', 0.3, true)],
		]);

		assert.deepStrictEqual(ranked.map(r => r.session.sessionId), ['a-title-1', 'b-title-1', 'a-title-2', 'a-msg', 'b-msg-1', 'b-msg-2']);
	});

	test('focusSessionSearchExcerpt starts an excerpt shortly before its first match, at a word boundary', () => {
		const text = 'We have a long preamble before the Rust CLI in ./cli is mentioned';
		const start = text.indexOf('Rust');
		const focused = focusSessionSearchExcerpt(text, [{ start, end: start + 8 }]);
		assert.deepStrictEqual({
			text: focused.text,
			match: focused.text.slice(focused.highlights[0].start, focused.highlights[0].end),
			early: focusSessionSearchExcerpt('the Rust CLI', [{ start: 4, end: 12 }]).text,
		}, { text: '\u2026the Rust CLI in ./cli is mentioned', match: 'Rust CLI', early: 'the Rust CLI' });
	});
});
