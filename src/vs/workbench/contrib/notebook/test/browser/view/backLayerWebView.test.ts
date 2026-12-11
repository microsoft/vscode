/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IWebviewElement, IWebviewService } from '../../../../webview/browser/webview.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { BackLayerWebView, INotebookDelegateForWebview } from '../../../browser/view/renderers/backLayerWebView.js';
import { IMarkupCellInitialization, ToWebviewMessage } from '../../../browser/view/renderers/webviewMessages.js';
import { INotebookLoggingService } from '../../../common/notebookLoggingService.js';
import { INotebookService } from '../../../common/notebookService.js';

suite('Notebook markup preview refresh', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createWebview() {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IWebviewService, new class extends mock<IWebviewService>() { });
		instantiationService.stub(IOpenerService, new class extends mock<IOpenerService>() { });
		instantiationService.stub(INotebookService, new class extends mock<INotebookService>() { });
		instantiationService.stub(INotebookLoggingService, new NullLogService());
		const view = disposables.add(instantiationService.createInstance(BackLayerWebView,
			new class extends mock<INotebookDelegateForWebview>() { },
			'test', 'test', URI.parse('test:///notebook'),
			new class extends mock<ConstructorParameters<typeof BackLayerWebView>[4]>() { },
			undefined));
		const messages: ToWebviewMessage[] = [];
		view.webview = new class extends mock<IWebviewElement>() {
			override async postMessage(message: ToWebviewMessage): Promise<boolean> {
				messages.push(message);
				return true;
			}
			override dispose(): void { }
		};
		return { view, messages };
	}

	const cell: IMarkupCellInitialization = {
		mime: 'text/markdown', cellId: 'markdown', cellHandle: 0,
		content: '<img src="missing.png">', offset: 0, visible: true, metadata: {}
	};

	test('explicit execution resends unchanged content, including repeated executions', async () => {
		const { view, messages } = createWebview();
		await view.showMarkupPreview({ ...cell });
		messages.length = 0;

		view.invalidateMarkupPreview(cell.cellId);
		await view.showMarkupPreview({ ...cell });
		view.invalidateMarkupPreview(cell.cellId);
		await view.showMarkupPreview({ ...cell });

		assert.deepStrictEqual(messages, [0, 1].map(() => ({
			type: 'showMarkupCell', id: cell.cellId, handle: cell.cellHandle,
			content: cell.content, top: cell.offset, metadata: undefined
		})));
	});

	test('keeps a refresh pending until a hidden preview is rendered', async () => {
		const { view, messages } = createWebview();
		await view.showMarkupPreview({ ...cell });
		await view.hideMarkupPreviews([cell.cellId]);
		view.invalidateMarkupPreview(cell.cellId);
		await view.unhideMarkupPreviews([cell.cellId]);
		messages.length = 0;

		await view.showMarkupPreview({ ...cell });
		await view.showMarkupPreview({ ...cell });
		assert.deepStrictEqual(messages, [{
			type: 'showMarkupCell', id: cell.cellId, handle: cell.cellHandle,
			content: cell.content, top: cell.offset, metadata: undefined
		}]);
	});

	test('ordinary preview updates retain the unchanged-content optimization', async () => {
		const { view, messages } = createWebview();
		await view.showMarkupPreview({ ...cell });
		messages.length = 0;

		await view.showMarkupPreview({ ...cell });
		assert.deepStrictEqual(messages, []);

		await view.hideMarkupPreviews([cell.cellId]);
		messages.length = 0;
		await view.showMarkupPreview({ ...cell });
		assert.deepStrictEqual(messages, [{
			type: 'showMarkupCell', id: cell.cellId, handle: cell.cellHandle,
			content: undefined, top: cell.offset, metadata: undefined
		}]);
	});
});
