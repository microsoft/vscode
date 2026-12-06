/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { IAuthenticationAccessService } from '../../../services/authentication/browser/authenticationAccessService.js';
import { ILanguageModelIgnoredFilesService } from '../../../contrib/chat/common/ignoredFiles.js';
import { ILanguageModelChatProvider, ILanguageModelsService, IChatMessage, IChatResponsePart } from '../../../contrib/chat/common/languageModels.js';
import { SerializableObjectWithBuffers } from '../../../services/extensions/common/proxyIdentifier.js';
import { TestExtensionService, TestProductService } from '../../../test/common/workbenchTestServices.js';
import { MainThreadLanguageModels } from '../../browser/mainThreadLanguageModels.js';
import { ExtHostLanguageModelsShape } from '../../common/extHost.protocol.js';
import { LanguageModelError, serializeLanguageModelError } from '../../common/extHostTypes.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('MainThreadLanguageModels', function () {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('bridges onDidChangeLanguageModels to $onChatModelsChange when the model id set changes', async () => {
		const store = disposables.add(new DisposableStore());
		const onDidChangeLanguageModels = store.add(new Emitter<string>());
		let onChatModelsChangeCount = 0;
		let modelIds: string[] = [];
		const proxy: Partial<ExtHostLanguageModelsShape> = {
			$onChatModelsChange: () => { onChatModelsChangeCount++; },
		};
		const languageModelsService = new class extends mock<ILanguageModelsService>() {
			override readonly onDidChangeLanguageModels = onDidChangeLanguageModels.event;
			override getLanguageModelIds(): string[] { return modelIds; }
		};

		store.add(new MainThreadLanguageModels(
			SingleProxyRPCProtocol(proxy),
			languageModelsService,
			new NullLogService(),
			TestProductService,
			new class extends mock<IAuthenticationService>() { },
			new class extends mock<IAuthenticationAccessService>() { },
			new TestExtensionService(),
			new class extends mock<ILanguageModelIgnoredFilesService>() { },
		));

		assert.strictEqual(onChatModelsChangeCount, 0);

		// New model identifier appears -> bridged
		modelIds = ['vendor-a/model-1'];
		onDidChangeLanguageModels.fire('vendor-a');
		assert.strictEqual(onChatModelsChangeCount, 1);

		// Another new identifier appears -> bridged
		modelIds = ['vendor-a/model-1', 'vendor-b/model-1'];
		onDidChangeLanguageModels.fire('vendor-b');
		assert.strictEqual(onChatModelsChangeCount, 2);

		// Identifier removed -> bridged
		modelIds = ['vendor-a/model-1'];
		onDidChangeLanguageModels.fire('vendor-b');
		assert.strictEqual(onChatModelsChangeCount, 3);
	});

	test('does not bridge metadata-only churn that keeps the model id set stable', async () => {
		const store = disposables.add(new DisposableStore());
		const onDidChangeLanguageModels = store.add(new Emitter<string>());
		let onChatModelsChangeCount = 0;
		// Same identifier set throughout: only metadata (e.g. baseCount) changes between fires.
		const modelIds = ['copilot/copilot-utility'];
		const proxy: Partial<ExtHostLanguageModelsShape> = {
			$onChatModelsChange: () => { onChatModelsChangeCount++; },
		};
		const languageModelsService = new class extends mock<ILanguageModelsService>() {
			override readonly onDidChangeLanguageModels = onDidChangeLanguageModels.event;
			override getLanguageModelIds(): string[] { return modelIds; }
		};

		store.add(new MainThreadLanguageModels(
			SingleProxyRPCProtocol(proxy),
			languageModelsService,
			new NullLogService(),
			TestProductService,
			new class extends mock<IAuthenticationService>() { },
			new class extends mock<IAuthenticationAccessService>() { },
			new TestExtensionService(),
			new class extends mock<ILanguageModelIgnoredFilesService>() { },
		));

		for (let i = 0; i < 10; i++) {
			onDidChangeLanguageModels.fire('copilot');
		}

		assert.strictEqual(onChatModelsChangeCount, 0);
	});

	test('defaults isBYOK in provideLanguageModelChatInfo for built-in and extension-contributed models', async () => {
		const store = disposables.add(new DisposableStore());
		let provider: ILanguageModelChatProvider | undefined;
		const copilotExtensionId = TestProductService.defaultChatAgent?.chatExtensionId;
		const proxy: Partial<ExtHostLanguageModelsShape> = {
			$provideLanguageModelChatInfo: async () => ([
				{
					identifier: 'explicit-true',
					metadata: {
						extension: new ExtensionIdentifier('custom.explicit-true'),
						name: 'explicit-true',
						id: 'explicit-true',
						vendor: 'test-vendor',
						version: '1',
						family: 'test-family',
						maxInputTokens: 1,
						maxOutputTokens: 1,
						isDefaultForLocation: {},
						isBYOK: true
					}
				},
				{
					identifier: 'explicit-false',
					metadata: {
						extension: new ExtensionIdentifier('custom.explicit-false'),
						name: 'explicit-false',
						id: 'explicit-false',
						vendor: 'test-vendor',
						version: '1',
						family: 'test-family',
						maxInputTokens: 1,
						maxOutputTokens: 1,
						isDefaultForLocation: {},
						isBYOK: false
					}
				},
				{
					identifier: 'builtin-default',
					metadata: {
						extension: new ExtensionIdentifier(copilotExtensionId ?? 'builtin.copilot'),
						name: 'builtin-default',
						id: 'builtin-default',
						vendor: 'test-vendor',
						version: '1',
						family: 'test-family',
						maxInputTokens: 1,
						maxOutputTokens: 1,
						isDefaultForLocation: {}
					}
				},
				{
					identifier: 'external-default',
					metadata: {
						extension: new ExtensionIdentifier('custom.external'),
						name: 'external-default',
						id: 'external-default',
						vendor: 'test-vendor',
						version: '1',
						family: 'test-family',
						maxInputTokens: 1,
						maxOutputTokens: 1,
						isDefaultForLocation: {}
					}
				}
			]),
		};
		const languageModelsService = new class extends mock<ILanguageModelsService>() {
			override readonly onDidChangeLanguageModels = store.add(new Emitter<string>()).event;
			override getLanguageModelIds(): string[] { return []; }
			override registerLanguageModelProvider(_vendor: string, value: ILanguageModelChatProvider) {
				provider = value;
				return Disposable.None;
			}
		};

		const mainThread = store.add(new MainThreadLanguageModels(
			SingleProxyRPCProtocol(proxy),
			languageModelsService,
			new NullLogService(),
			TestProductService,
			new class extends mock<IAuthenticationService>() { },
			new class extends mock<IAuthenticationAccessService>() { },
			new TestExtensionService(),
			new class extends mock<ILanguageModelIgnoredFilesService>() { },
		));
		mainThread.$registerLanguageModelProvider('test-vendor');

		const infos = await provider!.provideLanguageModelChatInfo({ silent: true }, CancellationToken.None);
		assert.deepStrictEqual(infos.map(info => ({ identifier: info.identifier, isBYOK: info.metadata.isBYOK })), [
			{ identifier: 'explicit-true', isBYOK: true },
			{ identifier: 'explicit-false', isBYOK: false },
			{ identifier: 'builtin-default', isBYOK: copilotExtensionId ? false : true },
			{ identifier: 'external-default', isBYOK: true }
		]);
	});

	test('$cancelLanguageModelChatRequest cancels the token passed to $tryStartChatRequest', async () => {
		const store = disposables.add(new DisposableStore());
		let capturedToken: CancellationToken | undefined;

		const languageModelsService = new class extends mock<ILanguageModelsService>() {
			override readonly onDidChangeLanguageModels = store.add(new Emitter<string>()).event;
			override getLanguageModelIds(): string[] { return []; }
			override sendChatRequest(_modelId: string, _from: ExtensionIdentifier, _messages: IChatMessage[], _options: unknown, token: CancellationToken) {
				capturedToken = token;
				// Return a response that never resolves so the CTS stays alive.
				return Promise.resolve({
					stream: (async function* () { })(),
					result: new Promise<void>(() => { }) // never resolves
				});
			}
		};

		const mainThread = store.add(new MainThreadLanguageModels(
			SingleProxyRPCProtocol({}),
			languageModelsService,
			new NullLogService(),
			TestProductService,
			new class extends mock<IAuthenticationService>() { },
			new class extends mock<IAuthenticationAccessService>() { },
			new TestExtensionService(),
			new class extends mock<ILanguageModelIgnoredFilesService>() { },
		));

		const requestId = 42;
		const cts = store.add(new CancellationTokenSource());

		await mainThread.$tryStartChatRequest(
			new ExtensionIdentifier('test.ext'),
			'model-1',
			requestId,
			new SerializableObjectWithBuffers<IChatMessage[]>([]),
			{},
			cts.token
		);

		assert.ok(capturedToken, 'token should have been captured by sendChatRequest');
		assert.strictEqual(capturedToken!.isCancellationRequested, false);

		mainThread.$cancelLanguageModelChatRequest(requestId);

		assert.strictEqual(capturedToken!.isCancellationRequested, true);
	});

	test('$cancelLanguageModelChatRequest is a no-op for unknown requestId', () => {
		const store = disposables.add(new DisposableStore());
		const onDidChangeLanguageModels = store.add(new Emitter<string>());
		const languageModelsService = new class extends mock<ILanguageModelsService>() {
			override readonly onDidChangeLanguageModels = onDidChangeLanguageModels.event;
			override getLanguageModelIds(): string[] { return []; }
		};

		const mainThread = store.add(new MainThreadLanguageModels(
			SingleProxyRPCProtocol({}),
			languageModelsService,
			new NullLogService(),
			TestProductService,
			new class extends mock<IAuthenticationService>() { },
			new class extends mock<IAuthenticationAccessService>() { },
			new TestExtensionService(),
			new class extends mock<ILanguageModelIgnoredFilesService>() { },
		));

		// Should not throw
		mainThread.$cancelLanguageModelChatRequest(999999);
	});

	test('disposes the provider request cancellation listener when the response completes', async () => {
		const store = disposables.add(new DisposableStore());
		let provider: ILanguageModelChatProvider | undefined;
		let requestId: number | undefined;
		let cancelCount = 0;
		const proxy: Partial<ExtHostLanguageModelsShape> = {
			$startChatRequest: async (_modelId, id) => {
				requestId = id;
			},
			$cancelLanguageModelChatRequest: () => {
				cancelCount++;
			},
		};
		const languageModelsService = new class extends mock<ILanguageModelsService>() {
			override readonly onDidChangeLanguageModels = store.add(new Emitter<string>()).event;
			override getLanguageModelIds(): string[] { return []; }
			override registerLanguageModelProvider(_vendor: string, value: ILanguageModelChatProvider) {
				provider = value;
				return Disposable.None;
			}
		};

		const mainThread = store.add(new MainThreadLanguageModels(
			SingleProxyRPCProtocol(proxy),
			languageModelsService,
			new NullLogService(),
			TestProductService,
			new class extends mock<IAuthenticationService>() { },
			new class extends mock<IAuthenticationAccessService>() { },
			new TestExtensionService(),
			new class extends mock<ILanguageModelIgnoredFilesService>() { },
		));
		mainThread.$registerLanguageModelProvider('test');

		const cts = store.add(new CancellationTokenSource());
		const response = await provider!.sendChatRequest('model-1', [], undefined, {}, cts.token);
		await mainThread.$reportResponseDone(requestId!, undefined);
		await response.result;
		cts.cancel();

		assert.strictEqual(cancelCount, 0);
	});
	suite('provider response stream', () => {
		type Chunk = IChatResponsePart | IChatResponsePart[];

		function textPart(value: string): IChatResponsePart {
			return { type: 'text', value };
		}

		function setup(start?: (part: (chunk: Chunk) => Promise<void>, done: (error?: Error) => Promise<void>) => Promise<void>) {
			const store = disposables.add(new DisposableStore());
			let provider: ILanguageModelChatProvider | undefined;
			let requestId = -1;
			let starts = 0;
			let cancellations = 0;
			const proxy: Partial<ExtHostLanguageModelsShape> = {
				$startChatRequest: async (_modelId, id) => {
					requestId = id;
					starts++;
					await start?.(part, done);
				},
				$cancelLanguageModelChatRequest: () => { cancellations++; },
			};
			const service = new class extends mock<ILanguageModelsService>() {
				override readonly onDidChangeLanguageModels = store.add(new Emitter<string>()).event;
				override getLanguageModelIds(): string[] { return []; }
				override registerLanguageModelProvider(_vendor: string, value: ILanguageModelChatProvider) {
					provider = value;
					return Disposable.None;
				}
			};
			const bridge = store.add(new MainThreadLanguageModels(
				SingleProxyRPCProtocol(proxy),
				service,
				new NullLogService(),
				TestProductService,
				new class extends mock<IAuthenticationService>() { },
				new class extends mock<IAuthenticationAccessService>() { },
				new TestExtensionService(),
				new class extends mock<ILanguageModelIgnoredFilesService>() { },
			));
			bridge.$registerLanguageModelProvider('test');
			const cts = store.add(new CancellationTokenSource());

			function part(chunk: Chunk) {
				return bridge.$reportResponsePart(requestId, new SerializableObjectWithBuffers(chunk));
			}

			function done(error?: Error) {
				return bridge.$reportResponseDone(requestId, error && serializeLanguageModelError(error));
			}

			return {
				send: () => provider!.sendChatRequest('model-1', [], undefined, {}, cts.token),
				part, done,
				cancel: () => cts.cancel(),
				calls: () => ({ starts, cancellations }),
			};
		}

		test('drains startup parts in FIFO order with their batch boundaries', async () => {
			const first = textPart('first');
			const batch = [textPart('second'), textPart('third')];
			const last = textPart('last');
			const request = setup(async (part, done) => {
				await part(first);
				await part(batch);
				await part(last);
				await done();
			});
			const response = await request.send();
			const iterator = response.stream[Symbol.asyncIterator]();
			await response.result;
			assert.deepStrictEqual(await iterator.next(), { done: false, value: first });
			assert.deepStrictEqual(await iterator.next(), { done: false, value: batch });
			assert.deepStrictEqual(await iterator.next(), { done: false, value: last });
			assert.strictEqual((await iterator.next()).done, true);
		});

		test('delivers parts and completion to multiple pending reads on one iterator', async () => {
			const request = setup();
			const response = await request.send();
			const iterator = response.stream[Symbol.asyncIterator]();
			const first = iterator.next();
			const second = iterator.next();
			const end = iterator.next();
			await request.part(textPart('first'));
			assert.deepStrictEqual(await first, { done: false, value: textPart('first') });
			await request.part(textPart('second'));
			assert.deepStrictEqual(await second, { done: false, value: textPart('second') });
			await request.done();
			assert.strictEqual((await end).done, true);
			await response.result;
		});

		test('completes an empty response', async () => {
			const request = setup();
			const response = await request.send();
			const pending = response.stream[Symbol.asyncIterator]().next();
			await request.done();
			assert.strictEqual((await pending).done, true);
			await response.result;
		});

		test('rejects before delivering unread chunks and preserves the selected chunk', async () => {
			const request = setup();
			const response = await request.send();
			const iterator = response.stream[Symbol.asyncIterator]();
			await request.part(textPart('selected'));
			await request.part([textPart('unread')]);
			const selected = iterator.next();
			await request.done(new LanguageModelError('provider failed', 'Unavailable'));
			const error: unknown = await response.result.catch(err => err);
			assert.ok(error instanceof LanguageModelError);
			assert.strictEqual(error.code, 'Unavailable');
			assert.deepStrictEqual(await selected, { done: false, value: textPart('selected') });
			await assert.rejects(iterator.next(), err => err === error);
		});

		test('rejects pending reads when emission and error are reported synchronously', async () => {
			const request = setup();
			const response = await request.send();
			const iterator = response.stream[Symbol.asyncIterator]();
			const first = iterator.next().catch(err => err);
			const second = iterator.next().catch(err => err);
			await Promise.all([request.part(textPart('unread')), request.done(new Error('provider failed'))]);
			const error: unknown = await response.result.catch(err => err);
			assert.ok(error instanceof Error);
			assert.strictEqual(error.message, 'provider failed');
			assert.strictEqual(await first, error);
			assert.strictEqual(await second, error);
		});

		test('rejects both channels when the provider reports failure during startup', async () => {
			const request = setup(async (part, done) => {
				await part(textPart('unread'));
				await done(new Error('startup response failed'));
			});
			const response = await request.send();
			const error: unknown = await response.result.catch(err => err);
			assert.ok(error instanceof Error);
			assert.strictEqual(error.message, 'startup response failed');
			await assert.rejects(response.stream[Symbol.asyncIterator]().next(), err => err === error);
		});

		test('cancels before starting the provider', async () => {
			const request = setup();
			request.cancel();
			const response = await request.send();
			const error: unknown = await response.result.catch(err => err);
			assert.ok(error instanceof CancellationError);
			await assert.rejects(response.stream[Symbol.asyncIterator]().next(), err => err === error);
			assert.strictEqual(request.calls().starts, 0);
		});

		test('forwards cancellation during consumption and uses the reported outcome', async () => {
			const request = setup();
			const response = await request.send();
			const iterator = response.stream[Symbol.asyncIterator]();
			await request.part(textPart('prefix'));
			assert.deepStrictEqual(await iterator.next(), { done: false, value: textPart('prefix') });
			const waiting = iterator.next().catch(err => err);
			request.cancel();
			assert.strictEqual(request.calls().cancellations, 1);
			await request.done(new CancellationError());
			const error: unknown = await response.result.catch(err => err);
			assert.ok(isCancellationError(error));
			assert.strictEqual(await waiting, error);
		});

		test('ignores late parts and duplicate completion reports', async () => {
			const successful = setup();
			const response = await successful.send();
			await successful.done();
			await successful.part(textPart('late'));
			await successful.done(new Error('late'));
			assert.strictEqual((await response.stream[Symbol.asyncIterator]().next()).done, true);
			await response.result;

			const failed = setup();
			const failedResponse = await failed.send();
			await failed.done(new Error('first failure'));
			await failed.part(textPart('late'));
			await failed.done();
			await assert.rejects(failedResponse.result, /first failure/);
			await assert.rejects(failedResponse.stream[Symbol.asyncIterator]().next(), /first failure/);
		});

		test('lets the provider finish when the consumer breaks early', async () => {
			const request = setup();
			const response = await request.send();
			await request.part(textPart('first'));
			const consumed: string[] = [];
			for await (const chunk of response.stream) {
				assert.ok(!Array.isArray(chunk) && chunk.type === 'text');
				consumed.push(chunk.value);
				break;
			}
			await request.part(textPart('second'));
			await request.done();
			await response.result;
			assert.deepStrictEqual(consumed, ['first']);
			assert.strictEqual(request.calls().cancellations, 0);
		});

		test('cleans up when the start RPC rejects', async () => {
			const error = new Error('start RPC failed');
			const request = setup(async part => {
				await part(textPart('unread'));
				throw error;
			});
			await assert.rejects(request.send(), err => err === error);
			request.cancel();
			await request.part(textPart('late'));
			await request.done();
			assert.strictEqual(request.calls().cancellations, 0);
		});

		test('reads only unread chunks from an iterator created after early exit', async () => {
			const request = setup();
			const response = await request.send();
			const first = response.stream[Symbol.asyncIterator]();
			await request.part(textPart('first'));
			await request.part(textPart('unread'));
			assert.deepStrictEqual(await first.next(), { done: false, value: textPart('first') });
			await first.return?.();

			const second = response.stream[Symbol.asyncIterator]();
			const next = await second.next();
			await request.done();
			await response.result;

			assert.deepStrictEqual(next, { done: false, value: textPart('unread') });
			assert.strictEqual((await second.next()).done, true);
			assert.strictEqual(request.calls().cancellations, 0);
		});

		test('releases consumed response chunks while the request remains active', async function () {
			const gc = globalThis.gc;
			if (typeof gc !== 'function') {
				this.skip(); // Run with --expose-gc.
			}
			const request = setup();
			const response = await request.send();
			const iterator = response.stream[Symbol.asyncIterator]();
			const refs: WeakRef<object>[] = [];
			async function consumeBatch(index: number): Promise<void> {
				const batch = [textPart(`part ${index}`), textPart('x'.repeat(1024))];
				refs.push(new WeakRef(batch), new WeakRef(batch[0]));
				await request.part(batch);
				assert.strictEqual((await iterator.next()).done, false);
			}

			let collected: number;
			try {
				for (let i = 0; i < 8; i++) {
					await consumeBatch(i);
				}
				await gc({ type: 'major', execution: 'async' });
				collected = refs.filter(ref => ref.deref() === undefined).length;

				const sentinel = textPart('still streaming');
				await request.part(sentinel);
				assert.deepStrictEqual(await iterator.next(), { done: false, value: sentinel });
			} finally {
				await request.done();
			}
			assert.strictEqual((await iterator.next()).done, true);
			await response.result;
			assert.strictEqual(collected, refs.length, 'consumed chunks must be collectible with the response alive');
		});
	});
});
