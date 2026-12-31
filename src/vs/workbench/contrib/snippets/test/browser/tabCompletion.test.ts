/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { withTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { ISnippetsService } from '../../browser/snippets.js';
import { Snippet, SnippetSource } from '../../browser/snippetsFile.js';
import { TabCompletionController } from '../../browser/tabCompletion.js';

suite('TabCompletionController', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('removes the completion provider when tab completion is turned off and when the editor is disposed', () => {
		const snippetsService = new class extends mock<ISnippetsService>() {
			override getSnippetsSync() {
				return ['one', 'two'].map(name => new Snippet(false, [], name, 'foo', '', name, 'test', SnippetSource.User, name));
			}
		};
		withTestCodeEditor('foo', { tabCompletion: 'onlySnippets', serviceCollection: new ServiceCollection([ISnippetsService, snippetsService]) }, (editor, _viewModel, instantiationService) => {
			const { completionProvider } = instantiationService.get(ILanguageFeaturesService);
			editor.registerAndInstantiateContribution(TabCompletionController.ID, TabCompletionController);
			const getState = () => ({
				providers: completionProvider.allNoModel().length,
				hasSnippets: editor.contextKeyService.getContextKeyValue(TabCompletionController.ContextKey.key)
			});

			editor.setPosition(new Position(1, 4));
			const active = getState();
			editor.updateOptions({ tabCompletion: 'off' });
			const off = getState();
			editor.updateOptions({ tabCompletion: 'onlySnippets' });
			const activeAgain = getState();
			editor.dispose();
			const providersAfterDispose = completionProvider.allNoModel().length;

			assert.deepStrictEqual({ active, off, activeAgain, providersAfterDispose }, {
				active: { providers: 1, hasSnippets: true },
				off: { providers: 0, hasSnippets: false },
				activeAgain: { providers: 1, hasSnippets: true },
				providersAfterDispose: 0
			});
		});
	});
});
