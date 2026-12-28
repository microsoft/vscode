/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual } from 'assert';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { createModelServices } from '../../../../../../editor/test/common/testTextModel.js';
import { TerminalInlineChatWidget } from '../../browser/terminalChatWidget.js';

suite('TerminalChatWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createWidget(markdown: string, renderedCodeBlocks: { uri: URI }[]) {
		const modelService = createModelServices(store.add(new DisposableStore())).get(IModelService);
		const response = { setVote: () => { }, response: { getMarkdown: () => markdown } };
		const widget: Pick<TerminalInlineChatWidget, 'getCodeBlockText'> = Object.create(TerminalInlineChatWidget.prototype, {
			chatWidget: { value: { viewModel: { getItems: () => [response] }, getCodeBlockInfosForResponse: () => renderedCodeBlocks } },
			_modelService: { value: modelService }
		});
		return { widget, modelService };
	}

	test('reads code blocks that are not rendered yet without creating models', async () => {
		const { widget, modelService } = createWidget('Text\n```sh\necho 1\necho 2\n```\n```sh\n```\n', []);

		deepStrictEqual({
			codeBlocks: [await widget.getCodeBlockText(0), await widget.getCodeBlockText(1), await widget.getCodeBlockText(2)],
			models: modelService.getModels().length
		}, {
			codeBlocks: ['echo 1\necho 2', '', undefined],
			models: 0
		});
	});

	test('reads rendered code blocks from their model', async () => {
		const uri = URI.parse('test://code-block/0');
		const { widget, modelService } = createWidget('```sh\necho 1\n```', [{ uri }]);
		const model = store.add(modelService.createModel('echo 1', null, uri));

		deepStrictEqual(await widget.getCodeBlockText(0), model.getValue());
	});
});
