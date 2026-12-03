/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getPageColors } from '../preview-src/pageColors.ts';

test('uses editor colors only for high contrast themes', () => {
	const colors = (classes: string[], background: string, foreground: string) => getPageColors({ contains: name => classes.includes(name) }, background, foreground);
	assert.deepStrictEqual([
		colors(['vscode-dark'], '#1f1f1f', '#cccccc'),
		colors(['vscode-high-contrast'], '#000000', '#ffffff'),
		colors(['vscode-high-contrast', 'vscode-high-contrast-light'], '#ffffff', '#292929'),
	], [
		undefined,
		{ background: '#000000', foreground: '#ffffff' },
		{ background: '#ffffff', foreground: '#292929' },
	]);
});
