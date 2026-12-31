/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { nullExtensionDescription, NullExtensionService } from '../../../../services/extensions/common/extensions.js';
import { ExtensionMessageCollector, ExtensionsRegistry } from '../../../../services/extensions/common/extensionsRegistry.js';
import { IWebviewElement, IWebviewService } from '../../../webview/browser/webview.js';
import { IChatWidgetService } from '../../browser/chat.js';
import { ChatOutputRendererService } from '../../browser/chatOutputItemRenderer.js';

suite('ChatOutputRendererService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function render(renderer: () => Promise<void>) {
		const extensionPoint = ExtensionsRegistry.getExtensionPoints().find(point => point.name === 'chatOutputRenderers')!;
		store.add(toDisposable(() => extensionPoint.acceptUsers([])));
		extensionPoint.acceptUsers([{
			description: { ...nullExtensionDescription, enabledApiProposals: ['chatOutputRenderer'] },
			value: [{ viewType: 'test', mimeTypes: ['text/test'] }],
			collector: upcastPartial<ExtensionMessageCollector>({}),
		}]);

		const state = { disposed: false };
		const service = store.add(new ChatOutputRendererService(
			new MockContextKeyService(),
			new NullExtensionService(),
			upcastPartial<IWebviewService>({
				createWebviewElement: () => upcastPartial<IWebviewElement>({
					intrinsicContentSize: constObservable(undefined),
					setContextKeyService: () => { },
					mountTo: () => { },
					dispose: () => { state.disposed = true; },
				}),
			}),
			upcastPartial<IChatWidgetService>({}),
			store.add(new InMemoryStorageService()),
		));
		store.add(service.registerRenderer('test', { renderOutputPart: renderer }, {}));
		const cts = store.add(new CancellationTokenSource());
		const result = service.renderOutputPart('text/test', new Uint8Array(), document.createElement('div'), {}, cts.token);
		return { state, cts, result };
	}

	test('disposes the webview when rendering fails', async () => {
		const { state, result } = render(async () => { throw new Error('failed'); });

		await assert.rejects(result, /failed/);

		assert.strictEqual(state.disposed, true);
	});

	test('disposes the webview when rendering is cancelled', async () => {
		const started = new DeferredPromise<void>();
		const { state, cts, result } = render(() => {
			started.complete();
			return new Promise<void>(() => { });
		});
		await started.p;

		cts.cancel();

		await assert.rejects(result, CancellationError);
		assert.strictEqual(state.disposed, true);
	});

	test('keeps the webview until the rendered part is disposed', async () => {
		const { state, result } = render(async () => { });

		const part = await result;
		assert.strictEqual(state.disposed, false);

		part.dispose();
		assert.strictEqual(state.disposed, true);
	});
});
