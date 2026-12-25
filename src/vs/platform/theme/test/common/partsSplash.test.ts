/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ThemeTypeSelector } from '../../common/theme.js';
import { getPartsSplashToStore, IPartsSplash } from '../../common/themeService.js';

suite('Parts Splash', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const editorSplash: IPartsSplash = {
		zoomLevel: undefined,
		baseTheme: ThemeTypeSelector.VS_DARK,
		colorInfo: upcastPartial<IPartsSplash['colorInfo']>({ background: '#1F1F1F' }),
		layoutInfo: upcastPartial<NonNullable<IPartsSplash['layoutInfo']>>({ titleBarHeight: 35, activityBarWidth: 48, sideBarWidth: 300, statusBarHeight: 28, modernUI: true })
	};

	const agentsSplash: IPartsSplash = {
		zoomLevel: undefined,
		baseTheme: ThemeTypeSelector.VS,
		colorInfo: upcastPartial<IPartsSplash['colorInfo']>({ background: '#FFFFFF' }),
		layoutInfo: undefined,
		preserveLayoutInfo: true
	};

	test('keeps the stored layout info only when the saved splash asks for it', () => {
		assert.deepStrictEqual({
			editor: getPartsSplashToStore(editorSplash, undefined),
			agentsAfterEditor: getPartsSplashToStore(agentsSplash, editorSplash),
			agentsFirst: getPartsSplashToStore(agentsSplash, undefined),
			editorWithoutLayoutInfo: getPartsSplashToStore({ ...editorSplash, layoutInfo: undefined }, editorSplash),
		}, {
			editor: editorSplash,
			agentsAfterEditor: { zoomLevel: undefined, baseTheme: ThemeTypeSelector.VS, colorInfo: agentsSplash.colorInfo, layoutInfo: editorSplash.layoutInfo },
			agentsFirst: { zoomLevel: undefined, baseTheme: ThemeTypeSelector.VS, colorInfo: agentsSplash.colorInfo, layoutInfo: undefined },
			editorWithoutLayoutInfo: { ...editorSplash, layoutInfo: undefined },
		});
	});
});
