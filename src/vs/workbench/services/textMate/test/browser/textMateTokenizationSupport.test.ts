/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { IGrammar, StateStack } from 'vscode-textmate';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TextMateTokenizationSupport } from '../../browser/tokenizationSupport/textMateTokenizationSupport.js';

suite('TextMateTokenizationSupport', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('ignores scopes from stopped-early tokenization even when the prefix covers the offset', () => {
		const state = new (mock<StateStack>())();
		const scopes = ['source.test', 'meta.excluded'];
		const tokens = [
			{ startIndex: 0, endIndex: 1, scopes },
			{ startIndex: 1, endIndex: 2, scopes: ['source.test'] },
		];
		const timeLimits: (number | undefined)[] = [];
		let stoppedEarly = false;
		const grammar = new class extends mock<IGrammar>() {
			override tokenizeLine(_line: string, _state: StateStack | null, timeLimit?: number) {
				timeLimits.push(timeLimit);
				return { tokens: stoppedEarly ? tokens.slice(0, 1) : tokens, ruleStack: state, fonts: [], stoppedEarly };
			}
		}();
		const support = store.add(new TextMateTokenizationSupport(grammar, state, false, undefined, () => false, () => { }, false));

		const complete = support.getTokenScopes('<x', 0, state, 5);
		stoppedEarly = true;
		const partial = support.getTokenScopes('<x', 0, state, 2);
		assert.deepStrictEqual([complete, partial], [scopes, undefined]);
		assert.deepStrictEqual(timeLimits, [5, 2]);
	});
});
