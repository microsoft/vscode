/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SearchEditorModel, searchEditorModelFactory } from '../../browser/searchEditorModel.js';
import '../../browser/media/searchEditor.css';

suite('SearchEditorModel', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const resource = URI.from({ scheme: 'search-editor', fragment: 'test' });

	teardown(() => searchEditorModelFactory.models.delete(resource));

	test('match foreground preserves normal syntax colors and follows high contrast themes', () => {
		const editor = append(mainWindow.document.body, $('.monaco-editor.vs-dark'));
		disposables.add(toDisposable(() => editor.remove()));
		const stylesheet = append(editor, $('style'));
		stylesheet.textContent = '.test-search-syntax { color: rgb(180, 102, 149); }';
		const match = append(editor, $('span.test-search-syntax.search-editor-find-match-inline'));
		const colors = [mainWindow.getComputedStyle(match).color];
		for (const [theme, foreground] of [['hc-black', '#ffffff'], ['hc-light', '#000000'], ['vs', '']] as const) {
			editor.className = `monaco-editor ${theme}`;
			editor.style.setProperty('--vscode-editor-findMatchHighlightForeground', foreground);
			colors.push(mainWindow.getComputedStyle(match).color);
		}
		assert.deepStrictEqual(colors, ['rgb(180, 102, 149)', 'rgb(255, 255, 255)', 'rgb(0, 0, 0)', 'rgb(180, 102, 149)']);
	});

	test('does not delete a replacement model when disposed', () => {
		const modelReference = { resolve: () => Promise.reject(new Error('Not implemented')) };
		searchEditorModelFactory.models.set(resource, modelReference);
		const model = new SearchEditorModel(resource);

		const replacementModelReference = { resolve: () => Promise.reject(new Error('Not implemented')) };
		searchEditorModelFactory.models.set(resource, replacementModelReference);
		model.dispose();

		assert.strictEqual(searchEditorModelFactory.models.get(resource), replacementModelReference);
	});
});
