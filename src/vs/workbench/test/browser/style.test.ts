/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { isWeb } from '../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { Registry } from '../../../platform/registry/common/platform.js';
import { ColorScheme } from '../../../platform/theme/common/theme.js';
import { Extensions, IThemingRegistry } from '../../../platform/theme/common/themeService.js';
import { TestColorTheme } from '../../../platform/theme/test/common/testThemeService.js';
import '../../browser/style.js';
import { generateColorThemeCSS } from '../../services/themes/browser/colorThemeCss.js';
import { TestEnvironmentService } from './workbenchTestServices.js';

suite('Workbench Style', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('sets the browser color scheme from the active workbench theme', function () {
		if (!isWeb) {
			this.skip();
		}

		const participants = Registry.as<IThemingRegistry>(Extensions.ThemingContribution).getThemingParticipants();
		const iframe = document.createElement('iframe');
		document.body.appendChild(iframe);
		try {
			const frameDocument = iframe.contentDocument!;
			const style = frameDocument.createElement('style');
			frameDocument.head.appendChild(style);
			const schemes = [ColorScheme.LIGHT, ColorScheme.DARK, ColorScheme.HIGH_CONTRAST_LIGHT, ColorScheme.HIGH_CONTRAST_DARK];
			const renderedSchemes = schemes.map(scheme => {
				style.textContent = generateColorThemeCSS(new TestColorTheme({}, scheme), '.monaco-workbench', participants, TestEnvironmentService).code;
				return iframe.contentWindow!.getComputedStyle(frameDocument.documentElement).colorScheme;
			});
			assert.deepStrictEqual(renderedSchemes, ['light only', 'dark only', 'light only', 'dark only']);
		} finally {
			iframe.remove();
		}
	});
});
