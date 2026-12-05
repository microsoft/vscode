/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../base/browser/dom.js';
import { renderMarkdown } from '../../../base/browser/markdownRenderer.js';
import { mainWindow } from '../../../base/browser/window.js';
import { Color } from '../../../base/common/color.js';
import { MarkdownString } from '../../../base/common/htmlContent.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { isWeb } from '../../../base/common/platform.js';
import { Registry } from '../../../platform/registry/common/platform.js';
import { ColorScheme } from '../../../platform/theme/common/theme.js';
import { Extensions, IThemingRegistry } from '../../../platform/theme/common/themeService.js';
import { TestColorTheme } from '../../../platform/theme/test/common/testThemeService.js';
import '../../browser/style.js';
import { generateColorThemeCSS } from '../../services/themes/browser/colorThemeCss.js';
import { TestEnvironmentService } from './workbenchTestServices.js';

suite('Workbench focus styles', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	setup(function () {
		// Hidden Electron windows do not match focus pseudo-classes; run these tests in a browser.
		if (!mainWindow.document.hasFocus()) {
			this.skip();
		}
	});

	for (const { theme, focusBorder, background } of [
		{ theme: 'vs', focusBorder: '#0069CC', background: '#FAFAFD' },
		{ theme: 'vs-dark', focusBorder: '#007FD4', background: '#1E1E1E' },
		{ theme: 'hc-black', focusBorder: '#F38518', background: '#000000' },
		{ theme: 'hc-light', focusBorder: '#006BBD', background: '#FFFFFF' },
	]) {
		test(`markdown links without an explicit tab index have a themed focus outline in ${theme}`, () => {
			const container = append(mainWindow.document.body, $(`.monaco-workbench.${theme}`));
			store.add(toDisposable(() => container.remove()));
			container.style.setProperty('--vscode-focusBorder', focusBorder);
			container.style.backgroundColor = background;
			const markdown = store.add(renderMarkdown(new MarkdownString('[Model Context Protocol (MCP) servers](https://code.visualstudio.com/docs/agent-customization/mcp-servers)')));
			append(container, markdown.element);
			const link = markdown.element.querySelector('a')!;
			link.focus();

			const style = mainWindow.getComputedStyle(link);
			const outlineColor = Color.Format.CSS.parse(style.outlineColor)!;
			const backgroundColor = Color.Format.CSS.parse(mainWindow.getComputedStyle(container).backgroundColor)!;
			assert.deepStrictEqual({
				focused: mainWindow.document.activeElement === link,
				focusVisible: link.matches(':focus-visible'),
				tabIndex: link.getAttribute('tabindex'),
				outlineStyle: style.outlineStyle,
				outlineWidth: style.outlineWidth,
				outlineColor: outlineColor.toString(),
				outlineOffset: style.outlineOffset,
				sufficientContrast: outlineColor.getContrastRatio(backgroundColor) >= 3,
			}, {
				focused: true,
				focusVisible: true,
				tabIndex: null,
				outlineStyle: 'solid',
				outlineWidth: '1px',
				outlineColor: Color.fromHex(focusBorder).toString(),
				outlineOffset: '-1px',
				sufficientContrast: true,
			});
		});
	}
});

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
