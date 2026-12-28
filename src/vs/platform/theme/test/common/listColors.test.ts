/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Color } from '../../../../base/common/color.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { Registry } from '../../../registry/common/platform.js';
import { ColorIdentifier, Extensions, IColorRegistry, listDropOverBackground, listHoverBackground } from '../../common/colorRegistry.js';
import { ColorScheme } from '../../common/theme.js';
import { IColorTheme } from '../../common/themeService.js';

const colorRegistry = Registry.as<IColorRegistry>(Extensions.ColorContribution);

function getMockTheme(type: ColorScheme): IColorTheme {
	const theme = {
		selector: '',
		label: '',
		type,
		getColor: (colorId: ColorIdentifier): Color | undefined => colorRegistry.resolveDefaultColor(colorId, theme),
		defines: () => true,
		getTokenStyleMetadata: () => undefined,
		tokenColorMap: [],
		tokenFontMap: [],
		semanticHighlighting: false
	};
	return theme;
}

suite('List Colors', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('list.dropBackground uses the hover background in high contrast themes', () => {
		const dropBackgrounds = [
			ColorScheme.HIGH_CONTRAST_DARK,
			ColorScheme.HIGH_CONTRAST_LIGHT,
		].map(type => colorRegistry.resolveDefaultColor(listDropOverBackground, getMockTheme(type))?.toString());
		const hoverBackgrounds = [
			ColorScheme.HIGH_CONTRAST_DARK,
			ColorScheme.HIGH_CONTRAST_LIGHT,
		].map(type => colorRegistry.resolveDefaultColor(listHoverBackground, getMockTheme(type))?.toString());

		assert.ok(hoverBackgrounds.every(color => color !== undefined));
		assert.deepStrictEqual(dropBackgrounds, hoverBackgrounds);
	});
});
