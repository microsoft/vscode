/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IBrowserViewLoadError } from '../../../../../platform/browserView/common/browserView.js';
import { ITelemetryData, ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IChatWidgetService } from '../../../chat/browser/chat.js';
import { IChatService } from '../../../chat/common/chatService/chatService.js';
import { IBrowserViewModel } from '../../../browserView/common/browserView.js';
import { WebContentsViewHost } from '../../../browserView/electron-browser/webContentsViewHost.js';
import { TestEditorGroupView, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { CanvasInput, ICanvasContextService, ICanvasService } from '../../common/canvas.js';
import { CanvasEditor } from '../../electron-browser/canvasEditor.js';
import { ICanvas } from '../../../../common/canvasReference.js';

suite('CanvasEditor telemetry', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createHarness(options: {
		loadGate?: Promise<void>;
		loadError?: Error;
		pageError?: IBrowserViewLoadError;
	} = {}) {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const completed = new DeferredPromise<void>();
		const events: ITelemetryData[] = [];
		const createRequests: [string, 'canvas'][] = [];
		const attached: IBrowserViewModel[] = [];
		let detachCount = 0;
		const active = observableValue('activeCanvasOwner', true);
		const canvas: ICanvas = {
			resource: URI.parse('test-canvas:/private'),
			instanceId: 'private-instance',
			title: 'Private canvas title',
			source: URI.parse('https://example.test/private-source'),
		};
		const input = store.add(instantiationService.createInstance(CanvasInput, {
			providerId: 'test-provider',
			session: URI.parse('test-session:/owner'),
			chat: URI.parse('test-chat:/owner'),
			canvas: canvas.resource,
		}, canvas));
		let modelDisposed = false;
		const createModel = () => {
			let disposed = false;
			const onWillDispose = store.add(new Emitter<void>());
			return upcastPartial<IBrowserViewModel>({
				error: options.pageError,
				onDidChangeFocus: Event.None,
				elementSelectionState: { active: false, options: {} },
				onDidSelectElement: Event.None,
				onDidChangeElementSelectionState: Event.None,
				onDidChangeLoadingState: Event.None,
				onDidNavigate: Event.None,
				onDidRequestOpenExternal: Event.None,
				onWillDispose: onWillDispose.event,
				layout: async () => { },
				dispose: () => {
					if (!disposed) {
						disposed = true;
						modelDisposed = true;
						onWillDispose.fire();
					}
				},
			});
		};
		instantiationService.stub(ITelemetryService, {
			publicLog2: (name: string, data?: ITelemetryData) => {
				if (name === 'agentCanvas.loadCompleted' && data) {
					events.push(data);
					completed.complete();
				}
			},
		});
		let retainedModel: { readonly source: string; readonly model: IBrowserViewModel } | undefined;
		const navigations: string[] = [];
		store.add(toDisposable(() => retainedModel?.model.dispose()));
		instantiationService.stub(ICanvasService, {
			enabled: observableValue('canvasesEnabled', true),
			isOwnerPresentable: (_reference, reader) => active.read(reader),
			isPresentable: (_reference, reader) => active.read(reader),
			resolveCanvasModel: async (_reference, source) => {
				const sourceKey = source.toString();
				if (retainedModel?.source === sourceKey) {
					return { model: retainedModel.model, reused: true };
				}
				if (retainedModel) {
					navigations.push(source.toString(true));
					retainedModel = { source: sourceKey, model: retainedModel.model };
					return { model: retainedModel.model, reused: false };
				}
				createRequests.push([source.toString(true), 'canvas']);
				await options.loadGate;
				if (options.loadError) {
					throw options.loadError;
				}
				const model = createModel();
				retainedModel = { source: sourceKey, model };
				return { model, reused: false };
			},
		});
		instantiationService.stub(IAccessibleViewService, {});
		instantiationService.stub(IChatService, upcastPartial<IChatService>({ onDidSubmitRequest: Event.None }));
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({}));
		instantiationService.stub(ICanvasContextService, upcastPartial<ICanvasContextService>({}));
		instantiationService.stubInstance(WebContentsViewHost, {
			screenshotElement: $('div'),
			pauseElement: $('div'),
			onContainerCreated: () => { },
			setModel: model => {
				if (model) {
					attached.push(model);
				} else {
					detachCount++;
				}
			},
			setVisible: () => { },
			layout: () => { },
			dispose: () => { },
		});
		const editor = store.add(instantiationService.createInstance(CanvasEditor, new TestEditorGroupView(1)));
		const parent = $('div');
		editor.create(parent);
		const open = () => editor.setInput(input, undefined, {}, CancellationToken.None);
		const telemetry = () => events.map(({ durationMs, ...data }) => ({
			...data,
			hasDuration: typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0,
		}));
		return {
			editor,
			input,
			canvas,
			active,
			open,
			completed,
			events,
			telemetry,
			createRequests,
			navigations,
			attached,
			isModelDisposed: () => modelDisposed,
			detachCount: () => detachCount,
			message: () => parent.querySelector('.session-canvas-message')?.textContent,
		};
	}

	test('waits for navigation and records one content-free successful load', async () => {
		const load = new DeferredPromise<void>();
		const harness = createHarness({ loadGate: load.p });
		await harness.open();
		assert.deepStrictEqual(harness.events, []);
		load.complete();
		await harness.completed.p;
		harness.input.setCanvas({ ...harness.canvas, title: 'Updated title' });

		assert.deepStrictEqual({
			telemetry: harness.telemetry(),
			createRequests: harness.createRequests,
			attached: harness.attached.length,
		}, {
			telemetry: [{ schemaVersion: 1, outcome: 'loaded', hasDuration: true }],
			createRequests: [['https://example.test/private-source', 'canvas']],
			attached: 1,
		});
	});

	test('reattaches a retained browser model without recording another load', async () => {
		const harness = createHarness();
		await harness.open();
		await harness.completed.p;
		harness.editor.clearInput();
		await harness.open();
		await Promise.resolve();
		await Promise.resolve();

		assert.deepStrictEqual({
			telemetry: harness.telemetry(),
			createRequests: harness.createRequests,
			attached: harness.attached.length,
		}, {
			telemetry: [{ schemaVersion: 1, outcome: 'loaded', hasDuration: true }],
			createRequests: [['https://example.test/private-source', 'canvas']],
			attached: 2,
		});
	});

	test('reports rejected loads and page failures without error content', async () => {
		const privateError = new Error('Private URL, path, and content');
		const results = [];
		for (const options of [
			{ loadError: privateError },
			{ pageError: { errorCode: -105, errorDescription: 'Private error', url: 'https://example.test/private' } },
		]) {
			const harness = createHarness(options);
			await harness.open();
			await harness.completed.p;
			results.push(...harness.telemetry());
			harness.editor.dispose();
		}
		assert.deepStrictEqual(results, [
			{ schemaVersion: 1, outcome: 'error', hasDuration: true },
			{ schemaVersion: 1, outcome: 'error', hasDuration: true },
		]);
	});

	test('records cancellation separately from a load failure', async () => {
		const harness = createHarness({ loadError: new CancellationError() });
		await harness.open();
		await harness.completed.p;
		assert.deepStrictEqual({
			telemetry: harness.telemetry(), attached: harness.attached.length,
		}, {
			telemetry: [{ schemaVersion: 1, outcome: 'cancelled', hasDuration: true }], attached: 0,
		});
	});

	test('keeps the attached page while its provider is unavailable and loads the fresh endpoint into it', async () => {
		const harness = createHarness();
		await harness.open();
		await harness.completed.p;
		harness.input.setCanvas({ ...harness.canvas, source: undefined }, true);
		const pendingMessage = harness.message();
		harness.input.setCanvas({ ...harness.canvas, source: undefined });
		const unavailableMessage = harness.message();
		harness.input.setCanvas({ ...harness.canvas, source: URI.parse('http://127.0.0.1:54321/?token=fresh') });
		await timeout(0);

		assert.deepStrictEqual({
			pendingMessage,
			unavailableMessage,
			reconnectedMessage: harness.message(),
			detachCount: harness.detachCount(),
			modelDisposed: harness.isModelDisposed(),
			attached: harness.attached.length,
			createRequests: harness.createRequests,
			navigations: harness.navigations,
			telemetry: harness.telemetry(),
		}, {
			pendingMessage: 'Reconnecting to the canvas provider…',
			unavailableMessage: 'Reconnecting to the canvas provider…',
			reconnectedMessage: '',
			detachCount: 0,
			modelDisposed: false,
			attached: 1,
			createRequests: [['https://example.test/private-source', 'canvas']],
			navigations: ['http://127.0.0.1:54321/?token=fresh'],
			telemetry: [
				{ schemaVersion: 1, outcome: 'loaded', hasDuration: true },
				{ schemaVersion: 1, outcome: 'loaded', hasDuration: true },
			],
		});
	});

	test('reports an unavailable provider once the kept page is gone', async () => {
		const harness = createHarness();
		await harness.open();
		await harness.completed.p;
		harness.input.setCanvas({ ...harness.canvas, source: undefined });
		harness.attached[0].dispose();

		assert.deepStrictEqual({ message: harness.message(), detachCount: harness.detachCount() }, {
			message: 'The canvas provider is temporarily unavailable.',
			detachCount: 1,
		});
	});

	for (const interruption of ['superseded', 'ownerInactive', 'disposed'] as const) {
		test(`treats ${interruption} loads as interrupted without attaching the service-owned view`, async () => {
			const gate = new DeferredPromise<void>();
			const harness = createHarness({ loadGate: gate.p });
			await harness.open();
			if (interruption === 'disposed') {
				harness.editor.dispose();
			} else if (interruption === 'ownerInactive') {
				harness.active.set(false, undefined);
			} else {
				harness.editor.clearInput();
			}
			gate.complete();
			await harness.completed.p;
			assert.deepStrictEqual({
				telemetry: harness.telemetry(), disposed: harness.isModelDisposed(), attached: harness.attached.length,
			}, {
				telemetry: [{ schemaVersion: 1, outcome: 'interrupted', hasDuration: true }], disposed: false, attached: 0,
			});
		});
	}
});
