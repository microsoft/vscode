/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getNextSessionLabelColor, parseSessionLabelColor, SESSION_LABEL_COLORS } from '../../common/sessionLabelColors.js';

suite('Session label colors', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads an entered color as a lower-case #rrggbb, and picks the first standard color that the fewest labels have', () => {
		const [first, second] = SESSION_LABEL_COLORS.map(standard => standard.color);
		assert.deepStrictEqual({
			parsed: ['#AbCdEf', 'abcdef', ' #123456 ', '#12345', 'red', '#1234567'].map(parseSessionLabelColor),
			none: getNextSessionLabelColor([]),
			unused: getNextSessionLabelColor([first, undefined, '#000000']),
			leastUsed: getNextSessionLabelColor([...SESSION_LABEL_COLORS.map(standard => standard.color), first.toUpperCase()]),
		}, {
			parsed: ['#abcdef', '#abcdef', '#123456', undefined, undefined, undefined],
			none: first,
			unused: second,
			leastUsed: second,
		});
	});
});
