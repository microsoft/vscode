/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import * as DOM from '../../../../../base/browser/dom.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IEditorProgressService } from '../../../../../platform/progress/common/progress.js';
import { ISizeService } from '../../../../../platform/theme/common/sizeService.js';
import { IEditorGroupsService, IModalEditorPart } from '../../../../services/editor/common/editorGroupsService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ICommentService } from '../../../comments/browser/commentService.js';
import { IWebviewElement, IWebviewService, WebviewMessageReceivedEvent } from '../../../webview/browser/webview.js';
import { ICellOutputViewModel, ICommonCellInfo, IDisplayOutputViewModel, IInsetRenderOutput, INotebookEditorViewState, RenderOutputType } from '../../browser/notebookBrowser.js';
import { getDefaultNotebookCreationOptions, NotebookEditorWidget } from '../../browser/notebookEditorWidget.js';
import { INotebookEditorService } from '../../browser/services/notebookEditorService.js';
import { BackLayerWebView, INotebookDelegateForWebview, IResolvedBackLayerWebview } from '../../browser/view/renderers/backLayerWebView.js';
import { IMarkupCellInitialization, IReturnOutputItemMessage, ToWebviewMessage } from '../../browser/view/renderers/webviewMessages.js';
import { CodeCellViewModel } from '../../browser/viewModel/codeCellViewModel.js';
import { NotebookCellOutputTextModel } from '../../common/model/notebookCellOutputTextModel.js';
import { NotebookTextModel } from '../../common/model/notebookTextModel.js';
import { CellEditType, CellKind, ICellDto2, INotebookRendererInfo, IOutputDto } from '../../common/notebookCommon.js';
import { NotebookPerfMarks } from '../../common/notebookPerformance.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { INotebookExecutionService } from '../../common/notebookExecutionService.js';
import { INotebookExecutionStateService } from '../../common/notebookExecutionStateService.js';
import { INotebookKernelService } from '../../common/notebookKernelService.js';
import { INotebookLoggingService } from '../../common/notebookLoggingService.js';
import { INotebookRendererMessagingService } from '../../common/notebookRendererMessagingService.js';
import { INotebookService } from '../../common/notebookService.js';
import { TestNotebookExecutionStateService } from './testNotebookEditor.js';
import { mainWindow } from '../../../../../base/browser/window.js';

interface IRecordedWebview {
	readonly webview: BackLayerWebView<ICommonCellInfo>;
	readonly element: HTMLElement;
	readonly createWebviewDeferred: DeferredPromise<void>;
	readonly initializeMarkupDeferreds: DeferredPromise<void>[];
	readonly initializeMarkupCalls: IMarkupCellInitialization[][];
	readonly showMarkupPreviewCalls: IMarkupCellInitialization[];
	readonly updateScrollTopsCalls: { id: string; top: number }[][];
	readonly visibilityAtCreateWebview: string[];
	readonly visibilityAtInitializeMarkup: string[];
	readonly postedKernelMessages: unknown[];
	createWebviewCalls: number;
	createOutputCalls: number;
	updateOutputCalls: number;
	disposed: boolean;
	resolveWebview(): void;
}

function createFakeBackLayerWebView(disposables: Pick<DisposableStore, 'add'>, autoResolve = false, autoCompleteMarkup = false): IRecordedWebview {
	const element = document.createElement('div');
	element.style.height = '1400px';
	const createWebviewDeferred = new DeferredPromise<void>();
	const initializeMarkupDeferreds: DeferredPromise<void>[] = [];
	const initializeMarkupCalls: IMarkupCellInitialization[][] = [];
	const showMarkupPreviewCalls: IMarkupCellInitialization[] = [];
	const updateScrollTopsCalls: { id: string; top: number }[][] = [];
	const visibilityAtCreateWebview: string[] = [];
	const visibilityAtInitializeMarkup: string[] = [];
	const postedKernelMessages: unknown[] = [];
	const markupPreviewMapping = new Map<string, IMarkupCellInitialization>();
	const insetMapping = new Map();

	const onDidBlur = disposables.add(new Emitter<void>());
	const onDidFocus = disposables.add(new Emitter<void>());
	const onMessage = disposables.add(new Emitter<never>());
	const innerWebview = new class extends mock<IWebviewElement>() {
		override readonly onDidBlur = onDidBlur.event;
		override readonly onDidFocus = onDidFocus.event;
	};

	let resolved = false;
	const record: IRecordedWebview = {
		webview: undefined!,
		element,
		createWebviewDeferred,
		initializeMarkupDeferreds,
		initializeMarkupCalls,
		showMarkupPreviewCalls,
		updateScrollTopsCalls,
		visibilityAtCreateWebview,
		visibilityAtInitializeMarkup,
		postedKernelMessages,
		createWebviewCalls: 0,
		createOutputCalls: 0,
		updateOutputCalls: 0,
		disposed: false,
		resolveWebview() {
			if (!record.disposed) {
				resolved = true;
				createWebviewDeferred.complete();
			}
		},
	};

	const fakeWebview = new class extends mock<BackLayerWebView<ICommonCellInfo>>() {
		override readonly element = element;
		override readonly webview = innerWebview;
		override readonly onMessage = onMessage.event;
		override readonly markupPreviewMapping = markupPreviewMapping;
		override readonly insetMapping = insetMapping;

		override isResolved(): this is IResolvedBackLayerWebview {
			return resolved && !record.disposed;
		}

		override createWebview(): Promise<void> {
			record.createWebviewCalls++;
			visibilityAtCreateWebview.push(element.style.visibility);
			if (autoResolve) {
				resolved = true;
				createWebviewDeferred.complete();
			}
			return createWebviewDeferred.p;
		}

		override initializeMarkup(cells: readonly IMarkupCellInitialization[]): Promise<void> {
			visibilityAtInitializeMarkup.push(element.style.visibility);
			initializeMarkupCalls.push([...cells]);
			for (const cell of cells) {
				markupPreviewMapping.set(cell.cellId, cell);
			}
			const deferred = new DeferredPromise<void>();
			initializeMarkupDeferreds.push(deferred);
			if (autoCompleteMarkup) {
				deferred.complete();
			}
			return deferred.p;
		}

		override async showMarkupPreview(cell: IMarkupCellInitialization): Promise<void> {
			markupPreviewMapping.set(cell.cellId, cell);
			showMarkupPreviewCalls.push(cell);
		}

		override updateScrollTops(_outputs: unknown[], markupPreviews: { id: string; top: number }[]): void {
			updateScrollTopsCalls.push(markupPreviews);
		}

		override createOutput(): void { record.createOutputCalls++; }
		override updateOutput(): void { record.updateOutputCalls++; }
		override removeInsets(): void { }
		override async deleteMarkupPreviews(): Promise<void> { }
		override async hideMarkupPreviews(): Promise<void> { }
		override async unhideMarkupPreviews(): Promise<void> { }
		override async updateKernelPreloads(): Promise<void> { }
		override postKernelMessage(message: unknown): void { postedKernelMessages.push(message); }
		override updateOptions(): void { }
		override updateMarkupPreviewSelections(): Promise<void> { return Promise.resolve(); }

		override dispose(): void {
			record.disposed = true;
			resolved = false;
			createWebviewDeferred.complete();
		}
	};

	(record as { webview: BackLayerWebView<ICommonCellInfo> }).webview = fakeWebview;
	return record;
}

class TestNotebookEditorWidget extends NotebookEditorWidget {
	webviewFactory?: () => BackLayerWebView<ICommonCellInfo>;

	protected override _createWebview(id: string, viewType: string, resource: URI): BackLayerWebView<ICommonCellInfo> {
		if (this.webviewFactory) {
			return this.webviewFactory();
		}
		return super._createWebview(id, viewType, resource);
	}
}

/** Warmup places the first cell at zero; live layout translates it by the webview boundary. */
function preAttachScrollTopUpdates(recorded: IRecordedWebview): { id: string; top: number }[] {
	return recorded.updateScrollTopsCalls.flat().filter(update => update.top === 0);
}

suite('NotebookEditorWidget markdown renderer warmup', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let clock: sinon.SinonFakeTimers;
	let services: TestInstantiationService;
	let widget: TestNotebookEditorWidget;

	setup(() => {
		clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		services = createServices();
		widget = disposables.add(services.createInstance(TestNotebookEditorWidget, {
			...getDefaultNotebookCreationOptions(),
			contributions: [],
			cellEditorContributions: [],
		}, undefined));
	});

	teardown(() => {
		clock.restore();
	});

	function createServices(): TestInstantiationService {
		const configurationService = new TestConfigurationService({ editor: { fontFamily: 'monospace', fontSize: 14 } });
		const instantiationService = workbenchInstantiationService({
			configurationService: () => configurationService,
		}, disposables);
		instantiationService.stub(IContextKeyService, disposables.add(instantiationService.createInstance(ContextKeyService)));
		instantiationService.stub(ISizeService, {
			_serviceBrand: undefined,
			onDidChangeSizes: Event.None,
			getSize: () => undefined,
		});
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() { });
		instantiationService.stub(IEditorProgressService, new class extends mock<IEditorProgressService>() { });
		instantiationService.stub(INotebookRendererMessagingService, new class extends mock<INotebookRendererMessagingService>() { });
		instantiationService.stub(INotebookExecutionService, new class extends mock<INotebookExecutionService>() { });
		instantiationService.stub(INotebookExecutionStateService, new TestNotebookExecutionStateService());
		instantiationService.stub(INotebookLoggingService, new NullLogService());
		instantiationService.stub(INotebookEditorService, new class extends mock<INotebookEditorService>() {
			override addNotebookEditor(): void { }
			override removeNotebookEditor(): void { }
		});
		instantiationService.stub(INotebookService, new class extends mock<INotebookService>() {
			override onDidChangeOutputRenderers = Event.None;
			override getNotebookProviderResourceRoots() { return []; }
			override getRenderers() { return []; }
			override getStaticPreloads() { return []; }
			override getContributedNotebookType() { return undefined; }
			override getOutputMimeTypeInfo() { return []; }
		});
		instantiationService.stub(INotebookKernelService, new class extends mock<INotebookKernelService>() {
			override onDidAddKernel = Event.None;
			override onDidChangeSelectedNotebooks = Event.None;
			override onDidChangeSourceActions = Event.None;
			override getMatchingKernel() {
				return { selected: undefined, suggestions: [], all: [], hidden: [] };
			}
			override getSelectedOrSuggestedKernel() { return undefined; }
			override getSourceActions() { return []; }
			override getRunningSourceActions() { return []; }
			override getKernelDetectionTasks() { return []; }
		});
		instantiationService.stub(ICommentService, new class extends mock<ICommentService>() {
			override onDidUpdateCommentThreads = Event.None;
			override async getNotebookComments() { return []; }
		});
		instantiationService.stub(ITextModelService, new class extends mock<ITextModelService>() {
			override createModelReference() {
				// Keep code-cell text model resolution pending so warmup tests don't spin up full Monaco Views.
				return new Promise<never>(() => { });
			}
		});
		return instantiationService;
	}

	function createTextModel(instantiationService: TestInstantiationService, uri: string, cells: [source: string, language: string, cellKind: CellKind, outputs?: IOutputDto[]][]): NotebookTextModel {
		return disposables.add(instantiationService.createInstance(NotebookTextModel, 'notebook', URI.parse(uri), cells.map((cell): ICellDto2 => ({
			source: cell[0],
			mime: undefined,
			language: cell[1],
			cellKind: cell[2],
			outputs: cell[3] ?? [],
			metadata: undefined,
		})), {}, { transientCellMetadata: {}, transientDocumentMetadata: {}, cellContentMetadata: {}, transientOutputs: false }));
	}

	function viewStateWithHeights(heights: { [key: number]: number }): INotebookEditorViewState {
		return {
			editingCells: {},
			collapsedInputCells: {},
			collapsedOutputCells: {},
			cellLineNumberStates: {},
			editorViewStates: {},
			cellTotalHeights: heights,
		};
	}

	test('keeps the notebook and its overflow widgets above their modal when another window is active', () => {
		const modal = new class extends mock<IModalEditorPart>() {
			override readonly modalElement = DOM.$('div');
		}();
		const anchor = DOM.append(modal.modalElement, DOM.$('div'));
		services.stub(IEditorGroupsService, 'getPart', () => modal);
		widget.layout(new DOM.Dimension(800, 600), anchor);

		const overlay = widget.getDomNode();
		assert.deepStrictEqual({
			modal: overlay.classList.contains('notebook-overlay-modal'),
			overflow: widget.getOverflowContainerDomNode().style.zIndex,
		}, { modal: true, overflow: overlay.style.zIndex });
	});

	test('attaches immediately without waiting for webview when viewport has no markdown cells', async () => {
		const recorded = createFakeBackLayerWebView(disposables);
		widget.webviewFactory = () => recorded.webview;
		const textModel = createTextModel(services, 'test://code-only', [
			['print(1)', 'python', CellKind.Code],
			['# below fold', 'markdown', CellKind.Markup],
		]);

		let attachCount = 0;
		disposables.add(widget.onDidAttachViewModel(() => attachCount++));

		await widget.setModel(textModel, viewStateWithHeights({ 0: 1500, 1: 100 }));
		const stateBeforeResolve = {
			attachCount,
			initializeMarkupCalls: recorded.initializeMarkupCalls.length,
			visibility: recorded.element.style.visibility,
			heightBeforeResolve: recorded.element.style.height,
		};

		recorded.resolveWebview();
		await clock.tickAsync(0);

		assert.deepStrictEqual(
			{
				...stateBeforeResolve,
				heightUpdatedAfterResolve: parseInt(recorded.element.style.height, 10) >= 10000,
			},
			{
				attachCount: 1,
				initializeMarkupCalls: 0,
				visibility: 'visible',
				heightBeforeResolve: '1400px',
				heightUpdatedAfterResolve: true,
			}
		);
	});

	test('keeps webview visible while booting and hides only during active markdown warmup', async () => {
		const recorded = createFakeBackLayerWebView(disposables, true, true);
		widget.webviewFactory = () => recorded.webview;
		const textModel = createTextModel(services, 'test://happy', [
			['# title', 'markdown', CellKind.Markup],
			['print(1)', 'python', CellKind.Code],
		]);

		let attachCount = 0;
		disposables.add(widget.onDidAttachViewModel(() => attachCount++));

		await widget.setModel(textModel, undefined);

		assert.deepStrictEqual(
			{
				attachCount,
				visibilityAtCreateWebview: recorded.visibilityAtCreateWebview,
				visibilityAtInitializeMarkup: recorded.visibilityAtInitializeMarkup,
				visibilityAfterAttach: recorded.element.style.visibility,
				initializeMarkupCellCounts: recorded.initializeMarkupCalls.map(c => c.length),
				updateScrollTopsCount: preAttachScrollTopUpdates(recorded).length,
			},
			{
				attachCount: 1,
				visibilityAtCreateWebview: [''],
				visibilityAtInitializeMarkup: ['hidden'],
				visibilityAfterAttach: 'visible',
				initializeMarkupCellCounts: [1],
				updateScrollTopsCount: 1,
			}
		);
	});

	test('times out waiting on slow webview without letting late warmup overwrite live previews', async () => {
		const recorded = createFakeBackLayerWebView(disposables);
		widget.webviewFactory = () => recorded.webview;
		const textModel = createTextModel(services, 'test://slow-webview', [
			['# title', 'markdown', CellKind.Markup],
			['print(1)', 'python', CellKind.Code],
		]);

		let attachCount = 0;
		disposables.add(widget.onDidAttachViewModel(() => attachCount++));

		const setModelPromise = widget.setModel(textModel, undefined);
		await clock.tickAsync(1999);
		const attachedBeforeTimeout = attachCount;

		await clock.tickAsync(1);
		await setModelPromise;
		const attachedAfterTimeout = attachCount;

		// Webview resolves AFTER timeout; cancelled warmup must not send initializeMarkup(visible: false).
		recorded.resolveWebview();
		await clock.tickAsync(0);

		assert.deepStrictEqual(
			{
				attachedBeforeTimeout,
				attachedAfterTimeout,
				visibilityAtCreateWebview: recorded.visibilityAtCreateWebview,
				initializeMarkupCallsAfterLateResolve: recorded.initializeMarkupCalls.length,
				updateScrollTopsCallsAfterLateResolve: preAttachScrollTopUpdates(recorded).length,
				visibilityAfterLateResolve: recorded.element.style.visibility,
			},
			{
				attachedBeforeTimeout: 0,
				attachedAfterTimeout: 1,
				visibilityAtCreateWebview: [''],
				initializeMarkupCallsAfterLateResolve: 0,
				updateScrollTopsCallsAfterLateResolve: 0,
				visibilityAfterLateResolve: 'visible',
			}
		);
	});

	test('times out waiting on slow initializeMarkup without applying stale pre-attach offsets later', async () => {
		const recorded = createFakeBackLayerWebView(disposables, true, false);
		widget.webviewFactory = () => recorded.webview;
		const textModel = createTextModel(services, 'test://slow-markup', [
			['# title', 'markdown', CellKind.Markup],
			['print(1)', 'python', CellKind.Code],
		]);

		let attachCount = 0;
		disposables.add(widget.onDidAttachViewModel(() => attachCount++));

		const setModelPromise = widget.setModel(textModel, undefined);
		await clock.tickAsync(2000);
		await setModelPromise;
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));

		const visibilityAfterTimeout = recorded.element.style.visibility;

		// Late initializedMarkup ack arrives after attach; stale offset=0 updateScrollTops must not run.
		recorded.initializeMarkupDeferreds[0].complete();
		await clock.tickAsync(0);

		assert.deepStrictEqual(
			{
				attachCount,
				visibilityAfterTimeout,
				initializeMarkupCalls: recorded.initializeMarkupCalls.length,
				updateScrollTopsCallsAfterLateAck: preAttachScrollTopUpdates(recorded).length,
			},
			{
				attachCount: 1,
				visibilityAfterTimeout: 'visible',
				initializeMarkupCalls: 1,
				updateScrollTopsCallsAfterLateAck: 0,
			}
		);
	});

	test('cancels warmup immediately on dispose and resets webview promise on model switch', async () => {
		const createdWebviews: IRecordedWebview[] = [];
		widget.webviewFactory = () => {
			const recorded = createFakeBackLayerWebView(disposables);
			createdWebviews.push(recorded);
			return recorded.webview;
		};
		const model1 = createTextModel(services, 'test://nb1', [['# first', 'markdown', CellKind.Markup]]);
		const model2 = createTextModel(services, 'test://nb2', [['# second', 'markdown', CellKind.Markup]]);

		// Start model1 (pending webview), then switch to model2 before timeout.
		const firstSetModel = widget.setModel(model1, undefined);
		await clock.tickAsync(0);

		const secondSetModel = widget.setModel(model2, undefined);
		await clock.tickAsync(0);
		createdWebviews[1].resolveWebview();
		await clock.tickAsync(0);
		createdWebviews[1].initializeMarkupDeferreds[0].complete();

		await Promise.all([firstSetModel, secondSetModel]);

		// Now start a third pending model and dispose immediately — setModel must settle without throwing.
		const model3 = createTextModel(services, 'test://nb3', [['# third', 'markdown', CellKind.Markup]]);
		const thirdSetModel = widget.setModel(model3, undefined);
		await clock.tickAsync(0);
		widget.dispose();
		await thirdSetModel;

		assert.deepStrictEqual(
			{
				webviewsCreated: createdWebviews.length,
				firstWebviewDisposed: createdWebviews[0].disposed,
				secondWebviewInitialized: createdWebviews[1].initializeMarkupCalls.length,
				thirdWebviewDisposed: createdWebviews[2].disposed,
			},
			{
				webviewsCreated: 3,
				firstWebviewDisposed: true,
				secondWebviewInitialized: 1,
				thirdWebviewDisposed: true,
			}
		);
	});

	function createBackLayer(postMessage?: (message: ToWebviewMessage) => void) {
		const onMessage = disposables.add(new Emitter<WebviewMessageReceivedEvent>());
		const onFatalError = disposables.add(new Emitter<{ readonly message: string }>());
		const fakeWebviewElement = new class extends mock<IWebviewElement>() {
			override readonly onMessage = onMessage.event;
			override readonly onFatalError = onFatalError.event;
			override setHtml(): void { }
			override setContextKeyService(): void { }
			override mountTo(): void { }
			override async postMessage(message: ToWebviewMessage): Promise<boolean> {
				postMessage?.(message);
				return true;
			}
			override dispose(): void { }
		};
		services.stub(IWebviewService, new class extends mock<IWebviewService>() {
			override createWebviewElement() { return fakeWebviewElement; }
		});

		const delegate = new class extends mock<INotebookDelegateForWebview>() {
			override readonly creationOptions = getDefaultNotebookCreationOptions();
			override updateOutputHeight(): void { }
			override scheduleOutputHeightAck(): void { }
		};
		const backLayer = disposables.add(services.createInstance(
			BackLayerWebView,
			delegate,
			'test-id',
			'notebook',
			URI.parse('test://nb.ipynb'),
			{ fontFamily: 'monospace', fontSize: 14, lineHeight: 20, outputLineHeight: 20, outputFontSize: 14, outputFontFamily: 'monospace', outputWordWrap: false, outputScrolling: true, outputLineLimit: 30, linkifyFilePaths: true, minimalError: false, markupFontSize: 14, markdownLineHeight: 20, markupFontFamily: 'sans-serif', customCss: '', dragAndDropEnabled: false, outputMaxHeight: 400, outputNodePadding: 8, outputNodeLeftPadding: 8, cellTopMargin: 6, cellBottomMargin: 6, cellRightMargin: 16, cellRunGutter: 32, leftMargin: 32, sideMargin: 32, fontSizeInfo: 14 } as never,
			undefined
		));

		document.body.appendChild(backLayer.element);
		disposables.add({ dispose: () => backLayer.element.remove() });
		return { backLayer, onMessage };
	}

	test('BackLayerWebView.isResolved stays false until initialized message arrives and resets on dispose', async () => {
		const { backLayer, onMessage } = createBackLayer();
		const createPromise = backLayer.createWebview(mainWindow);
		const resolvedBeforeInit = backLayer.isResolved();

		onMessage.fire({ message: { __vscode_notebook_message: true, type: 'initialized' } });
		await createPromise;
		const resolvedAfterInit = backLayer.isResolved();

		backLayer.dispose();
		const resolvedAfterDispose = backLayer.isResolved();

		assert.deepStrictEqual(
			{ resolvedBeforeInit, resolvedAfterInit, resolvedAfterDispose },
			{ resolvedBeforeInit: false, resolvedAfterInit: true, resolvedAfterDispose: false }
		);
	});

	test('BackLayerWebView supplies fallback data before an idle output reports its initial height', async () => {
		const created = new DeferredPromise<void>();
		const responses: IReturnOutputItemMessage[] = [];
		const { backLayer, onMessage } = createBackLayer(message => {
			if (message.type === 'html') {
				created.complete();
			} else if (message.type === 'returnOutputItem') {
				responses.push(message);
			}
		});
		const ready = backLayer.createWebview(mainWindow);
		onMessage.fire({ message: { __vscode_notebook_message: true, type: 'initialized' } });
		await ready;

		const mimeType = 'application/vnd.jupyter.widget-view+json';
		const text = VSBuffer.fromString('0/100');
		const source = new class extends mock<IDisplayOutputViewModel>() {
			override model = disposables.add(new NotebookCellOutputTextModel({
				outputId: 'widget',
				outputs: [{ mime: mimeType, data: VSBuffer.fromString('{}') }, { mime: 'text/plain', data: text }]
			}));
		};
		const renderer = new class extends mock<INotebookRendererInfo>() {
			override readonly id = 'widget-renderer';
		};
		backLayer.requestCreateOutputWhenWebviewIdle(
			{ cellId: 'cell', cellHandle: 0, cellUri: URI.parse('test://cell') },
			{ type: RenderOutputType.Extension, source, mimeType, renderer }, 0, 0
		);
		await clock.tickAsync(0);
		await created.p;

		const request = (requestId: number, outputId: string, mime: string) => onMessage.fire({
			message: { __vscode_notebook_message: true, type: 'getOutputItem', requestId, outputId, mime }
		});
		request(1, 'widget', 'text/plain');
		request(2, 'widget', 'image/png');
		request(3, 'missing', 'text/plain');
		const activeBeforeHeight = backLayer.insetMapping.has(source);
		onMessage.fire({ message: { __vscode_notebook_message: true, type: 'dimension', updates: [{ id: 'widget', isOutput: true, init: true, height: 20 }] } });
		request(4, 'widget', 'text/plain');

		const output = { mime: 'text/plain', valueBytes: text.buffer };
		assert.deepStrictEqual({ activeBeforeHeight, initialized: backLayer.insetMapping.get(source)?.initialized, responses }, {
			activeBeforeHeight: false,
			initialized: true,
			responses: [
				{ type: 'returnOutputItem', requestId: 1, output },
				{ type: 'returnOutputItem', requestId: 2, output: undefined },
				{ type: 'returnOutputItem', requestId: 3, output: undefined },
				{ type: 'returnOutputItem', requestId: 4, output }
			]
		});
	});

	test('memory leak: BackLayerWebView does not keep a hidden output after it is removed', async () => {
		const createdWhenIdle = new DeferredPromise<void>();
		const initiallyHidden: (boolean | undefined)[] = [];
		const { backLayer, onMessage } = createBackLayer(message => {
			if (message.type === 'html') {
				initiallyHidden.push(message.initiallyHidden);
				if (message.createOnIdle) {
					createdWhenIdle.complete();
				}
			}
		});
		const ready = backLayer.createWebview(mainWindow);
		onMessage.fire({ message: { __vscode_notebook_message: true, type: 'initialized' } });
		await ready;

		const source = new class extends mock<ICellOutputViewModel>() {
			override model = disposables.add(new NotebookCellOutputTextModel({
				outputId: 'output',
				outputs: [{ mime: 'text/plain', data: VSBuffer.fromString('text') }]
			}));
		};
		const renderer = new class extends mock<INotebookRendererInfo>() {
			override readonly id = 'renderer';
		};
		const cellInfo: ICommonCellInfo = { cellId: 'cell', cellHandle: 0, cellUri: URI.parse('test://cell') };
		const content: IInsetRenderOutput = { type: RenderOutputType.Extension, source, mimeType: 'text/plain', renderer };
		backLayer.createOutput(cellInfo, content, 0, 0);
		backLayer.hideInset(source);
		backLayer.removeInsets([source]);

		// The same output is added again while the webview is idle. After a reload of the webview,
		// it would be hidden if the webview still knew it as a hidden output.
		backLayer.requestCreateOutputWhenWebviewIdle(cellInfo, content, 0, 0);
		await clock.tickAsync(0);
		await createdWhenIdle.p;
		onMessage.fire({ message: { __vscode_notebook_message: true, type: 'dimension', updates: [{ id: 'output', isOutput: true, init: true, height: 20 }] } });
		initiallyHidden.length = 0;
		onMessage.fire({ message: { __vscode_notebook_message: true, type: 'initialized' } });

		assert.deepStrictEqual(initiallyHidden, [false]);
	});

	test('propagates webview creation failure during warmup before timeout', async () => {
		const recorded = createFakeBackLayerWebView(disposables);
		widget.webviewFactory = () => recorded.webview;
		const textModel = createTextModel(services, 'test://fail', [['# title', 'markdown', CellKind.Markup]]);

		let attachCount = 0;
		disposables.add(widget.onDidAttachViewModel(() => attachCount++));

		const setModelPromise = widget.setModel(textModel, undefined);
		await clock.tickAsync(0);
		recorded.createWebviewDeferred.error(new Error('webview init failed'));

		await assert.rejects(setModelPromise, /webview init failed/);
		assert.strictEqual(attachCount, 0);
	});

	test('queues postMessage while webview initializes and handles post-attach webview failure without unhandled rejection', async () => {
		const recorded = createFakeBackLayerWebView(disposables);
		widget.webviewFactory = () => recorded.webview;
		const textModel = createTextModel(services, 'test://post-message', [['print(1)', 'python', CellKind.Code]]);

		await widget.setModel(textModel, undefined);
		widget.postMessage({ type: 'ping' });
		const beforeResolve = [...recorded.postedKernelMessages];

		recorded.resolveWebview();
		await clock.tickAsync(0);

		// Now switch to a second code-only model whose webview fails after attach.
		const failing = createFakeBackLayerWebView(disposables);
		widget.webviewFactory = () => failing.webview;
		const failingModel = createTextModel(services, 'test://post-attach-fail', [['print(2)', 'python', CellKind.Code]]);
		await widget.setModel(failingModel, undefined);
		widget.postMessage({ type: 'dropped-on-error' });
		failing.createWebviewDeferred.error(new Error('late webview failure'));
		await clock.tickAsync(0);

		assert.deepStrictEqual(
			{
				beforeResolve,
				afterResolve: recorded.postedKernelMessages,
				failingMessages: failing.postedKernelMessages,
			},
			{
				beforeResolve: [],
				afterResolve: [{ type: 'ping' }],
				failingMessages: [],
			}
		);
	});

	test('skips queued createOutput and updateOutput when cell is deleted while webview initializes', async () => {
		const recorded = createFakeBackLayerWebView(disposables);
		widget.webviewFactory = () => recorded.webview;
		const outputDto: IOutputDto = {
			outputId: 'out-1',
			outputs: [{ mime: 'text/plain', data: VSBuffer.fromString('hello') }],
		};
		const textModel = createTextModel(services, 'test://delete-during-init', [
			['print("hello")', 'python', CellKind.Code, [outputDto]],
		]);

		await widget.setModel(textModel, undefined);
		const cell = widget.cellAt(0) as CodeCellViewModel;
		const renderOutput: IInsetRenderOutput = {
			type: RenderOutputType.Html,
			source: cell.outputsViewModels[0],
			htmlContent: '<div>hello</div>',
		};

		const createPromise = widget.createOutput(cell, renderOutput, 0, false);
		const updatePromise = widget.updateOutput(cell, renderOutput, 0);

		// Delete the cell before the webview finishes initializing.
		textModel.applyEdits([{
			editType: CellEditType.Replace,
			index: 0,
			count: 1,
			cells: [],
		}], true, undefined, () => undefined, undefined, false);

		recorded.resolveWebview();
		await Promise.all([createPromise, updatePromise]);

		assert.deepStrictEqual(
			{
				createOutputCalls: recorded.createOutputCalls,
				updateOutputCalls: recorded.updateOutputCalls,
			},
			{
				createOutputCalls: 0,
				updateOutputCalls: 0,
			}
		);
	});

	test('excludes editing and input-collapsed markdown cells from deferred background rendering', async () => {
		const recorded = createFakeBackLayerWebView(disposables);
		widget.webviewFactory = () => recorded.webview;
		const textModel = createTextModel(services, 'test://bg-md-state', [
			['# editing cell', 'markdown', CellKind.Markup],
			['# collapsed cell', 'markdown', CellKind.Markup],
			['# visible preview', 'markdown', CellKind.Markup],
		]);

		const viewState: INotebookEditorViewState = {
			editingCells: { 0: true },
			collapsedInputCells: { 1: true },
			collapsedOutputCells: {},
			cellLineNumberStates: {},
			editorViewStates: {},
			cellTotalHeights: { 0: 100, 1: 100, 2: 100 },
		};

		const setModelPromise = widget.setModel(textModel, viewState);
		await clock.tickAsync(2000);
		await setModelPromise;

		// Webview resolves after timeout; background idle rendering should only create a preview for cell 2.
		const waitForIdle = () => new Promise<void>(resolve => {
			const idle = DOM.runWhenWindowIdle(mainWindow, () => {
				idle.dispose();
				resolve();
			});
		});
		recorded.resolveWebview();
		await clock.tickAsync(0);
		await waitForIdle();
		await waitForIdle();

		const renderedCellIds = recorded.showMarkupPreviewCalls.map(c => c.cellId);
		assert.deepStrictEqual(renderedCellIds, [widget.cellAt(2)!.id]);
	});

	test('bounds cold-open warmup to initial viewport and marks customMarkdownLoaded only on completed warmup', async () => {
		// Cold open (no cached heights): many code cells pushing the only markdown cell past the 1080px initial viewport.
		const manyCodeCells: [string, string, CellKind][] = Array.from({ length: 20 }, (_, i) => [`x = ${i}\ny = ${i}\nz = ${i}`, 'python', CellKind.Code]);
		manyCodeCells.push(['# far below fold', 'markdown', CellKind.Markup]);

		const skippedWebview = createFakeBackLayerWebView(disposables);
		widget.webviewFactory = () => skippedWebview.webview;
		const codeHeavyModel = createTextModel(services, 'test://cold-below-fold', manyCodeCells);
		const skippedPerf = new NotebookPerfMarks();
		await widget.setModel(codeHeavyModel, undefined, skippedPerf);

		// Timed-out open: markdown in initial viewport, webview never resolves within 2s.
		const timedOutWebview = createFakeBackLayerWebView(disposables);
		widget.webviewFactory = () => timedOutWebview.webview;
		const mdModel = createTextModel(services, 'test://cold-timeout', [['# top', 'markdown', CellKind.Markup]]);
		const timedOutPerf = new NotebookPerfMarks();
		const timedOutSetModel = widget.setModel(mdModel, undefined, timedOutPerf);
		await clock.tickAsync(2000);
		await timedOutSetModel;

		// Completed warmup: markdown in initial viewport, webview + initializeMarkup complete quickly.
		const completedWebview = createFakeBackLayerWebView(disposables, true, true);
		widget.webviewFactory = () => completedWebview.webview;
		const completedModel = createTextModel(services, 'test://cold-complete', [['# top', 'markdown', CellKind.Markup]]);
		const completedPerf = new NotebookPerfMarks();
		await widget.setModel(completedModel, undefined, completedPerf);

		assert.deepStrictEqual(
			{
				skippedInitializeCalls: skippedWebview.initializeMarkupCalls.length,
				skippedCustomMarkdownMark: skippedPerf.value.customMarkdownLoaded !== undefined,
				timedOutCustomMarkdownMark: timedOutPerf.value.customMarkdownLoaded !== undefined,
				completedCustomMarkdownMark: completedPerf.value.customMarkdownLoaded !== undefined,
			},
			{
				skippedInitializeCalls: 0,
				skippedCustomMarkdownMark: false,
				timedOutCustomMarkdownMark: false,
				completedCustomMarkdownMark: true,
			}
		);
	});
});
