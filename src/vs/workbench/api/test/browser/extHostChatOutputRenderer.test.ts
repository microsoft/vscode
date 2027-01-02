/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { IChatOutputItemRenderer, IChatOutputRendererService } from '../../../contrib/chat/browser/chatOutputItemRenderer.js';
import { IWebview } from '../../../contrib/webview/browser/webview.js';
import { nullExtensionDescription } from '../../../services/extensions/common/extensions.js';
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
		const rendererService = upcastPartial<IChatOutputRendererService>({
			registerRenderer(_viewType, renderer) {
				itemRenderer = renderer;
				return Disposable.None;
			}
		});
		const extHostWebviews = disposables.add(new ExtHostWebviews(SingleProxyRPCProtocol({}), { authority: undefined, isRemote: false }, undefined, new NullLogService(), NullApiDeprecationService));
		const extHostRenderer = new ExtHostChatOutputRenderer(SingleProxyRPCProtocol({ $registerChatOutputRenderer() { } }), extHostWebviews);
		const mainThreadRenderer = disposables.add(new MainThreadChatOutputRenderer(SingleProxyRPCProtocol(extHostRenderer), upcastPartial<MainThreadWebviews>({ addWebview() { } }), rendererService, new NullLogService()));

		const disposed: string[] = [];
		extHostRenderer.registerChatOutputRenderer(nullExtensionDescription, 'test.view', {
			async renderChatOutput(data, chatOutputWebview) {
				disposables.add(chatOutputWebview.onDidDispose(() => disposed.push(data.mime)));
			}
		});
		mainThreadRenderer.$registerChatOutputRenderer('test.view', nullExtensionDescription.identifier, nullExtensionDescription.extensionLocation);

		const onDidDispose = disposables.add(new Emitter<void>());
		await itemRenderer!.renderOutputPart('text/first', new Uint8Array(), upcastPartial<IWebview>({ onDidDispose: onDidDispose.event }), {}, CancellationToken.None);
		await itemRenderer!.renderOutputPart('text/second', new Uint8Array(), upcastPartial<IWebview>({ onDidDispose: Event.None }), {}, CancellationToken.None);
		onDidDispose.fire();

		const hasWebview = ['chat-output-1', 'chat-output-2'].map(handle => !!extHostWebviews.getWebview(handle));
		assert.deepStrictEqual({ disposed, hasWebview }, { disposed: ['text/first'], hasWebview: [false, true] });
	});
});
