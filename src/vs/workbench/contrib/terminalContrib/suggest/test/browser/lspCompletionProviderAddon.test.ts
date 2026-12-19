/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { IReference } from '../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CompletionItemProvider, CompletionList } from '../../../../../../editor/common/languages.js';
import { IResolvedTextEditorModel } from '../../../../../../editor/common/services/resolverService.js';
import { createTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { LspCompletionProviderAddon } from '../../browser/lspCompletionProviderAddon.js';
import { LspTerminalModelContentProvider } from '../../browser/lspTerminalModelContentProvider.js';

suite('LspCompletionProviderAddon', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps only the latest completion list and releases it on dispose', async () => {
		const textModel = store.add(createTextModel('print'));
		const textVirtualModel = { object: { textEditorModel: textModel }, dispose() { } } as unknown as IReference<IResolvedTextEditorModel>;
		const disposed: number[] = [];
		let requests = 0;
		const provider: CompletionItemProvider = {
			_debugDisplayName: 'test',
			provideCompletionItems: (): CompletionList => {
				const id = ++requests;
				return { suggestions: [], dispose: () => disposed.push(id) };
			}
		};
		const contentProvider = { trackPromptInputToVirtualFile() { } } as unknown as LspTerminalModelContentProvider;
		const addon = new LspCompletionProviderAddon(provider, textVirtualModel, contentProvider);

		await addon.provideCompletions('print', 5, CancellationToken.None);
		await addon.provideCompletions('print', 5, CancellationToken.None);
		const afterSecondRequest = [...disposed];
		const cancelled = store.add(new CancellationTokenSource());
		cancelled.cancel();
		await addon.provideCompletions('print', 5, cancelled.token);
		const afterCancelledRequest = [...disposed];
		addon.dispose();

		assert.deepStrictEqual({ afterSecondRequest, afterCancelledRequest, afterDispose: disposed }, {
			afterSecondRequest: [1],
			afterCancelledRequest: [1, 3],
			afterDispose: [1, 3, 2]
		});
	});
});
