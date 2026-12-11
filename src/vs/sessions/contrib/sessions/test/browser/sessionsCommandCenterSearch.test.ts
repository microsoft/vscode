/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import type { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { createCommandCenterSessionSearches } from '../../browser/sessionsCommandCenterSearch.js';

suite('createCommandCenterSessionSearches', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('searches the session titles of a provider whose host cannot search', () => {
		const session = (sessionId: string, title: string) => upcastPartial<ISession>({ sessionId, title: constObservable(title) });
		const provider = upcastPartial<ISessionsProvider>({
			onDidChangeSessions: Event.None,
			getSessions: () => [session('a', 'Fix the Rust CLI build'), session('b', 'Write the docs'), session('c', 'Rust docs')],
		});
		const disposables = store.add(new DisposableStore());
		const [search] = createCommandCenterSessionSearches([provider]).map(search => disposables.add(search));

		search.setQuery('rust cli');

		assert.deepStrictEqual(search.results.get().map(result => ({ id: result.session.sessionId, highlights: result.highlights, matchInTitle: result.matchInTitle })), [
			{ id: 'a', highlights: [{ start: 8, end: 12 }, { start: 13, end: 16 }], matchInTitle: true },
		]);
	});
});
