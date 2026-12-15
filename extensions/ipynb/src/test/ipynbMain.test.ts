/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';

suite('ipynb extension API', () => {
	test('Exports only the supported API', async () => {
		const extension = vscode.extensions.getExtension<Record<string, unknown>>('vscode.ipynb');
		assert.ok(extension);
		const api = await extension.activate();

		assert.deepStrictEqual(Object.keys(api).sort(), ['dropCustomMetadata', 'exportNotebook']);
	});
});
