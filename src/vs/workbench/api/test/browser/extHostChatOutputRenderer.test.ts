/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as vscode from 'vscode';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ExtensionIdentifier, IExtensionDescription } from '../../../../platform/extensions/common/extensions.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { IChatOutputItemRenderer, IChatOutputRendererService } from '../../../contrib/chat/browser/chatOutputItemRenderer.js';
import { IWebview } from '../../../contrib/webview/browser/webview.js';
import { MainThreadChatOutputRenderer } from '../../browser/mainThreadChatOutputRenderer.js';
import { MainThreadWebviews } from '../../browser/mainThreadWebviews.js';
import { NullApiDeprecationService } from '../../common/extHostApiDeprecationService.js';
import { ExtHostChatOutputRenderer } from '../../common/extHostChatOutputRenderer.js';
import { ExtHostWebviews } from '../../common/extHostWebview.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('ExtHostChatOutputRenderer', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('releases the webview in the extension host when the chat output is disposed', async () => {
		let itemRenderer: IChatOutputItemRenderer | undefined;
		const rendererService = new class extends mock<IChatOutputRendererService>() {
			override registerRenderer(_viewType: string, renderer: IChatOutputItemRenderer) {
				itemRenderer = renderer;
				return { dispose() { } };
			}
		};
		const mainThreadWebviews = new class extends mock<MainThreadWebviews>() {
			override addWebview() { }
		};

		const extHostWebviews = disposables.add(new ExtHostWebviews(SingleProxyRPCProtocol({}), { authority: undefined, isRemote: false }, undefined, new NullLogService(), NullApiDeprecationService));
		const extHostRenderer = new ExtHostChatOutputRenderer(SingleProxyRPCProtocol({
			$registerChatOutputRenderer: (...args: Parameters<MainThreadChatOutputRenderer['$registerChatOutputRenderer']>) => mainThreadRenderer.$registerChatOutputRenderer(...args),
			$unregisterChatOutputRenderer: () => { },
		}), extHostWebviews);
		const mainThreadRenderer = disposables.add(new MainThreadChatOutputRenderer(SingleProxyRPCProtocol(extHostRenderer), mainThreadWebviews, rendererService, new NullLogService()));

		let disposeCount = 0;
		const extension = { identifier: new ExtensionIdentifier('test.ext'), extensionLocation: URI.file('/ext') } as IExtensionDescription;
		extHostRenderer.registerChatOutputRenderer(extension, 'test.view', {
			async renderChatOutput(_data: vscode.ChatOutputDataItem, chatOutputWebview: vscode.ChatOutputWebview) {
				disposables.add(chatOutputWebview.onDidDispose(() => disposeCount++));
			}
		});

		const onDidDispose = disposables.add(new Emitter<void>());
		const webview = new class extends mock<IWebview>() {
			override readonly onDidDispose = onDidDispose.event;
		};
		await itemRenderer!.renderOutputPart('text/plain', new Uint8Array(), webview, {}, CancellationToken.None);
		const before = { disposeCount, hasWebview: !!extHostWebviews.getWebview('chat-output-1') };
		onDidDispose.fire();
		const after = { disposeCount, hasWebview: !!extHostWebviews.getWebview('chat-output-1') };

		assert.deepStrictEqual({ before, after }, {
			before: { disposeCount: 0, hasWebview: true },
			after: { disposeCount: 1, hasWebview: false },
		});
	});
});
