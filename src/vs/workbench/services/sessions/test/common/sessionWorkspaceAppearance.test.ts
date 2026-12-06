/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ColorScheme } from '../../../../../platform/theme/common/theme.js';
import { TestColorTheme } from '../../../../../platform/theme/test/common/testThemeService.js';
import { getSessionWorkspaceCssColor } from '../../common/sessionWorkspaceAppearance.js';

suite('getSessionWorkspaceCssColor', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('draws the icon in the foreground on a long stack of layers whose rounding could paint the icon color itself', () => {
		// Pink reads on both black and white, but not on the pink that these stacks paint (or may paint once rounded)
		const theme = new TestColorTheme({ base: '#e91e63', clear: '#00000000', faint: '#00000001' }, ColorScheme.DARK);
		assert.deepStrictEqual([
			getSessionWorkspaceCssColor('#e91e63', theme, [[...Array(255).fill('clear'), 'base']]),
			getSessionWorkspaceCssColor('#e91e63', theme, [[...Array(255).fill('faint'), 'base']]),
		], ['var(--vscode-foreground)', 'var(--vscode-foreground)']);
	});
});
