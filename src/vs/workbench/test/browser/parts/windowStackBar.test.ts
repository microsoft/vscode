/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { getWindowStackInitials } from '../../../browser/parts/windowStackBar/windowStackBar.js';

suite('WindowStackBar', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('tiles show the first letters of the first two words of the name', () => {
		assert.deepStrictEqual(
			['real-pomo-app', 'vscode', 'vscode.worktrees', 'myProject', 'docs (Workspace)', 'x', ''].map(getWindowStackInitials),
			['RP', 'VS', 'VW', 'MP', 'DO', 'X', '']
		);
	});
});
