/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { LanguageFeaturesService } from '../../../../../editor/common/services/languageFeaturesService.js';
import { withTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ISnippetsService } from '../../browser/snippets.js';
import { Snippet, SnippetSource } from '../../browser/snippetsFile.js';
import { TabCompletionController } from '../../browser/tabCompletion.js';

suite('TabCompletionController', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createSnippet(name: string): Snippet {
		return new Snippet(false, [], name, 'foo', '', name, 'test', SnippetSource.User, name);
	}

	const snippetService = new class extends mock<ISnippetsService>() {
		override getSnippetsSync(): Snippet[] {
			return [createSnippet('one'), createSnippet('two')];
		}
	};

	test('removes the completion provider when the controller is disposed', () => {
		withTestCodeEditor('foo', { tabCompletion: 'onlySnippets' }, editor => {
			const languageFeaturesService = new LanguageFeaturesService();
			const contextKeyService = store.add(new MockContextKeyService());
			const controller = new TabCompletionController(editor, snippetService, new class extends mock<IClipboardService>() { }, languageFeaturesService, contextKeyService);
			const providerCount = () => languageFeaturesService.completionProvider.allNoModel().length;

			editor.setPosition(new Position(1, 4));
			const whileActive = providerCount();
			controller.dispose();

			assert.deepStrictEqual({ whileActive, afterDispose: providerCount() }, { whileActive: 1, afterDispose: 0 });
		});
	});

	test('removes the completion provider and resets the context key when tab completion is turned off', () => {
		withTestCodeEditor('foo', { tabCompletion: 'onlySnippets' }, editor => {
			const languageFeaturesService = new LanguageFeaturesService();
			const contextKeyService = store.add(new MockContextKeyService());
			const controller = new TabCompletionController(editor, snippetService, new class extends mock<IClipboardService>() { }, languageFeaturesService, contextKeyService);
			const getState = () => ({
				providers: languageFeaturesService.completionProvider.allNoModel().length,
				hasSnippets: contextKeyService.getContextKeyValue(TabCompletionController.ContextKey.key)
			});

			editor.setPosition(new Position(1, 4));
			const whileActive = getState();
			editor.updateOptions({ tabCompletion: 'off' });
			const afterOff = getState();
			controller.dispose();

			assert.deepStrictEqual({ whileActive, afterOff }, {
				whileActive: { providers: 1, hasSnippets: true },
				afterOff: { providers: 0, hasSnippets: false }
			});
		});
	});
});
