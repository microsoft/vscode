/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { ColorScheme } from '../../../platform/theme/common/theme.js';
import { ACTIVITY_BAR_BADGE_BACKGROUND, ACTIVITY_BAR_BADGE_FOREGROUND, PROFILE_BADGE_BACKGROUND, PROFILE_BADGE_FOREGROUND } from '../../common/theme.js';
import { ColorThemeData } from '../../services/themes/common/colorThemeData.js';

suite('Profile Badge Colors', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('matches activity badge colors in high contrast themes', () => {
		const colors = [ColorScheme.HIGH_CONTRAST_DARK, ColorScheme.HIGH_CONTRAST_LIGHT].map(scheme => {
			const theme = ColorThemeData.createUnloadedThemeForThemeType(scheme);
			return {
				profile: {
					background: theme.getColor(PROFILE_BADGE_BACKGROUND)?.toString(),
					foreground: theme.getColor(PROFILE_BADGE_FOREGROUND)?.toString(),
				},
				activity: {
					background: theme.getColor(ACTIVITY_BAR_BADGE_BACKGROUND)?.toString(),
					foreground: theme.getColor(ACTIVITY_BAR_BADGE_FOREGROUND)?.toString(),
				},
			};
		});

		assert.deepStrictEqual(colors.map(({ profile }) => profile), colors.map(({ activity }) => activity));
	});
});
