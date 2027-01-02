/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual } from 'assert';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { createModelServices } from '../../../../../../editor/test/common/testTextModel.js';
import { TerminalInlineChatWidget } from '../../browser/terminalChatWidget.js';

suite('TerminalChatWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('reads code blocks without creating models', async () => {
		const modelService = createModelServices(store.add(new DisposableStore())).get(IModelService);
		const renderedModel = store.add(modelService.createModel('rendered', null));
		const response = { setVote: () => { }, response: { getMarkdown: () => 'Text\n```sh\necho 1\n```\n```sh\necho 2\necho 3\n```\n```sh\n```' } };
		const widget: TerminalInlineChatWidget = Object.assign(Object.create(TerminalInlineChatWidget.prototype), {
			chatWidget: { viewModel: { getItems: () => [response] }, getCodeBlockInfosForResponse: () => [{ uri: renderedModel.uri }] },
			_modelService: modelService
		});

		deepStrictEqual({
			codeBlocks: [await widget.getCodeBlockText(0), await widget.getCodeBlockText(1), await widget.getCodeBlockText(2), await widget.getCodeBlockText(3)],
			models: modelService.getModels().length
		}, {
			codeBlocks: ['rendered', 'echo 2\necho 3', '', undefined],
			models: 1
		});
	});
});
