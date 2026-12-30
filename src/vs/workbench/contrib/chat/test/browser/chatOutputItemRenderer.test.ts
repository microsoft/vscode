/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IExtensionService, nullExtensionDescription } from '../../../../services/extensions/common/extensions.js';
import { ExtensionMessageCollector, ExtensionPoint, ExtensionsRegistry } from '../../../../services/extensions/common/extensionsRegistry.js';
import { IWebviewElement, IWebviewService } from '../../../webview/browser/webview.js';
import { IChatWidgetService } from '../../browser/chat.js';
import { ChatOutputRendererService } from '../../browser/chatOutputItemRenderer.js';

suite('ChatOutputRendererService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function render(renderer: () => Promise<void>) {
		const extensionPoint = ExtensionsRegistry.getExtensionPoints().find(point => point.name === 'chatOutputRenderers') as ExtensionPoint<unknown>;
		extensionPoint.acceptUsers([{
			description: { ...nullExtensionDescription, enabledApiProposals: ['chatOutputRenderer'] },
			value: [{ viewType: 'test', codeBlockLanguageIdentifiers: ['diagram'] }],
			collector: new class extends mock<ExtensionMessageCollector>() { },
		}]);
		store.add(toDisposable(() => extensionPoint.acceptUsers([])));

		const state = { disposed: false };
		const service = store.add(new ChatOutputRendererService(
			store.add(new MockContextKeyService()),
			new class extends mock<IExtensionService>() {
				override async whenInstalledExtensionsRegistered() { return true; }
				override async activateByEvent() { }
			},
			new class extends mock<IWebviewService>() {
				override createWebviewElement() {
					return new class extends mock<IWebviewElement>() {
						override readonly intrinsicContentSize = constObservable(undefined);
						override readonly onDidWheel = Event.None;
						override setContextKeyService() { }
						override mountTo() { }
						override dispose() { state.disposed = true; }
					};
				}
			},
			new class extends mock<IChatWidgetService>() { },
			store.add(new InMemoryStorageService()),
		));
		store.add(service.registerRenderer('test', { renderOutputPart: renderer }, {}));
		const cts = store.add(new CancellationTokenSource());
		const result = service.renderCodeBlock('diagram', new Uint8Array(), document.createElement('div'), { chatSessionResource: URI.parse('test:session') }, cts.token);
		return { state, cts, result };
	}

	test('disposes the webview when rendering fails', async () => {
		const { state, result } = render(async () => { throw new Error('failed'); });

		await assert.rejects(result, /failed/);

		assert.strictEqual(state.disposed, true);
	});

	test('disposes the webview when rendering is cancelled', async () => {
		const started = new DeferredPromise<void>();
		const finish = new DeferredPromise<void>();
		const { state, cts, result } = render(() => {
			started.complete();
			return finish.p;
		});
		await started.p;

		cts.cancel();
		finish.complete();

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
