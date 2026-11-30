/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { testIWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { ICellOutputViewModel, ICommonCellInfo, RenderOutputType } from '../../browser/notebookBrowser.js';
import { BackLayerWebView, INotebookDelegateForWebview } from '../../browser/view/renderers/backLayerWebView.js';
import { FromWebviewMessage, ICreationRequestMessage, IReturnOutputItemMessage, ToWebviewMessage } from '../../browser/view/renderers/webviewMessages.js';
import { CodeCellViewModel } from '../../browser/viewModel/codeCellViewModel.js';
import { CellKind, INotebookRendererInfo, IOutputDto } from '../../common/notebookCommon.js';
import { INotebookService } from '../../common/notebookService.js';
import { IWebviewElement, IWebviewService, WebviewMessageReceivedEvent } from '../../../webview/browser/webview.js';
import { setupInstantiationService, withTestNotebook } from './testNotebookEditor.js';

suite('BackLayerWebView', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('idle output serves sibling data before its initial dimension', async () => {
		const primaryMime = 'text/html';
		const siblingMime = 'application/x.notebook-sibling';
		const pendingSiblingBytes = VSBuffer.fromString('pending sibling bytes');
		const committedSiblingBytes = VSBuffer.fromString('committed sibling bytes');
		const pendingOutput: IOutputDto = {
			outputId: 'pending-output',
			outputs: [
				{ mime: primaryMime, data: VSBuffer.fromString('<b>pending</b>') },
				{ mime: siblingMime, data: pendingSiblingBytes },
			],
		};
		const committedOutput: IOutputDto = {
			outputId: 'committed-output',
			outputs: [
				{ mime: primaryMime, data: VSBuffer.fromString('<b>committed</b>') },
				{ mime: siblingMime, data: committedSiblingBytes },
			],
		};
		const queuedOutput: IOutputDto = {
			outputId: 'queued-output',
			outputs: [{ mime: primaryMime, data: VSBuffer.fromString('<b>queued</b>') }],
		};
		const removedOutput: IOutputDto = {
			outputId: 'removed-output',
			outputs: [
				{ mime: primaryMime, data: VSBuffer.fromString('<b>removed</b>') },
				{ mime: siblingMime, data: VSBuffer.fromString('removed sibling bytes') },
			],
		};
		const replacedOutput: IOutputDto = {
			outputId: 'replaced-output-old',
			outputs: [
				{ mime: primaryMime, data: VSBuffer.fromString('<b>old replacement</b>') },
				{ mime: siblingMime, data: VSBuffer.fromString('old replacement bytes') },
			],
		};
		const sameIdOutput: IOutputDto = {
			outputId: 'same-id-output',
			outputs: [
				{ mime: primaryMime, data: VSBuffer.fromString('<b>old same ID</b>') },
				{ mime: siblingMime, data: VSBuffer.fromString('old same ID bytes') },
			],
		};

		const instantiationService = setupInstantiationService(store);
		const webview = store.add(new TestWebviewElement());
		instantiationService.stub(IWebviewService, new class extends mock<IWebviewService>() {
			override createWebviewElement(): IWebviewElement { return webview; }
		});
		instantiationService.stub(INotebookService, new class extends mock<INotebookService>() {
			override getRenderers() { return []; }
			override getStaticPreloads() { return []; }
			override getNotebookProviderResourceRoots() { return []; }
		});
		const workspaceContextService = new class extends mock<IWorkspaceContextService>() {
			override getWorkspace() { return testIWorkspace({ id: 'test', folders: [] }); }
			override getWorkspaceFolder() { return null; }
		};
		instantiationService.stub(IWorkspaceContextService, workspaceContextService);
		instantiationService.stub(IOpenerService, new class extends mock<IOpenerService>() { });
		instantiationService.stub(IWorkbenchEnvironmentService, new class extends mock<IWorkbenchEnvironmentService>() { });
		instantiationService.stub(IFileDialogService, new class extends mock<IFileDialogService>() { });
		instantiationService.stub(IFileService, new class extends mock<IFileService>() { });
		instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() { });
		instantiationService.stub(IWorkspaceTrustManagementService, new class extends mock<IWorkspaceTrustManagementService>() {
			override readonly onDidChangeTrust = Event.None;
			override isWorkspaceTrusted() { return true; }
		});
		instantiationService.stub(IEditorGroupsService, new class extends mock<IEditorGroupsService>() { });
		instantiationService.stub(IEditorService, new class extends mock<IEditorService>() { });
		instantiationService.stub(IPathService, new class extends mock<IPathService>() { });
		instantiationService.stub(ITelemetryService, new class extends mock<ITelemetryService>() { });

		await withTestNotebook(
			[['output', 'plaintext', CellKind.Code, [pendingOutput, committedOutput, queuedOutput, removedOutput, replacedOutput, sameIdOutput]]],
			async (_editor, viewModel, disposables, accessor) => {
				const heightUpdates: { output: ICellOutputViewModel; height: number; isInit: boolean }[] = [];
				const heightAcks: { outputId: string; height: number }[] = [];
				const delegate = new class extends mock<INotebookDelegateForWebview>() {
					override updateOutputHeight(_cellInfo: ICommonCellInfo, output: ICellOutputViewModel, height: number, isInit: boolean): void {
						heightUpdates.push({ output, height, isInit });
					}
					override scheduleOutputHeightAck(_cellInfo: ICommonCellInfo, outputId: string, height: number): void {
						heightAcks.push({ outputId, height });
					}
				};
				const host = disposables.add(accessor.createInstance(
					BackLayerWebView,
					delegate,
					'test-back-layer',
					'notebook',
					URI.parse('test:///notebook'),
					{
						outputNodePadding: 0,
						outputNodeLeftPadding: 0,
						previewNodePadding: 0,
						markdownLeftMargin: 0,
						leftMargin: 0,
						rightMargin: 0,
						runGutter: 0,
						dragAndDropEnabled: false,
						fontSize: 14,
						outputFontSize: 14,
						fontFamily: 'monospace',
						outputFontFamily: 'monospace',
						markupFontSize: 14,
						markdownLineHeight: 20,
						outputLineHeight: 20,
						outputScrolling: false,
						outputWordWrap: false,
						outputLineLimit: 30,
						outputLinkifyFilePaths: false,
						minimalError: false,
						markupFontFamily: 'sans-serif',
					},
					undefined
				));
				mainWindow.document.body.appendChild(host.element);
				disposables.add(toDisposable(() => host.element.remove()));

				const initialized = host.createWebview(mainWindow);
				webview.receive({ __vscode_notebook_message: true, type: 'initialized' });
				await initialized;

				const cell = viewModel.viewCells[0] as CodeCellViewModel;
				const cellInfo: ICommonCellInfo = {
					cellId: cell.id,
					cellHandle: cell.handle,
					cellUri: cell.uri,
				};
				const renderer = new class extends mock<INotebookRendererInfo>() {
					override readonly id = 'test-renderer';
				};
				const pending = cell.outputsViewModels[0];
				const committed = cell.outputsViewModels[1];
				const queued = cell.outputsViewModels[2];
				const removed = cell.outputsViewModels[3];
				const replaced = cell.outputsViewModels[4];
				const sameId = cell.outputsViewModels[5];

				const committedCreation = Event.toPromise(Event.filter(webview.onDidPostMessage, isCreationMessage));
				host.createOutput(cellInfo, {
					type: RenderOutputType.Extension,
					source: committed,
					mimeType: primaryMime,
					renderer,
				}, 0, 0);
				const committedMessage = await committedCreation;

				const committedResponse = Event.toPromise(Event.filter(webview.onDidPostMessage, isReturnOutputItemMessage));
				webview.receive({
					__vscode_notebook_message: true,
					type: 'getOutputItem',
					requestId: 1,
					outputId: committedMessage.outputId,
					mime: siblingMime,
				});

				const pendingCreation = Event.toPromise(Event.filter(webview.onDidPostMessage, isCreationMessage));
				host.requestCreateOutputWhenWebviewIdle(cellInfo, {
					type: RenderOutputType.Extension,
					source: pending,
					mimeType: primaryMime,
					renderer,
				}, 0, 0);
				const pendingMessage = await pendingCreation;
				assert.strictEqual(pendingMessage.createOnIdle, true);

				const pendingResponse = Event.toPromise(Event.filter(webview.onDidPostMessage, isReturnOutputItemMessage));
				webview.receive({
					__vscode_notebook_message: true,
					type: 'getOutputItem',
					requestId: 2,
					outputId: pendingMessage.outputId,
					mime: siblingMime,
				});
				assert.deepStrictEqual({ heightUpdates, heightAcks }, { heightUpdates: [], heightAcks: [] });

				webview.receive({
					__vscode_notebook_message: true,
					type: 'dimension',
					updates: [{ id: pendingMessage.outputId, height: 40, init: true, isOutput: true }],
				});

				assert.deepStrictEqual({
					responses: [await committedResponse, await pendingResponse].map(response => ({
						requestId: response.requestId,
						mime: response.output?.mime,
						bytes: response.output && [...response.output.valueBytes],
					})),
					heightUpdates: heightUpdates.map(update => ({
						outputId: update.output.model.outputId,
						height: update.height,
						isInit: update.isInit,
					})),
					heightAcks,
				}, {
					responses: [
						{ requestId: 1, mime: siblingMime, bytes: [...committedSiblingBytes.buffer] },
						{ requestId: 2, mime: siblingMime, bytes: [...pendingSiblingBytes.buffer] },
					],
					heightUpdates: [{ outputId: pendingOutput.outputId, height: 40, isInit: true }],
					heightAcks: [{ outputId: pendingMessage.outputId, height: 40 }],
				});

				webview.receive({
					__vscode_notebook_message: true,
					type: 'dimension',
					updates: [{ id: pendingMessage.outputId, height: 45, init: false, isOutput: true }],
				});

				host.requestCreateOutputWhenWebviewIdle(cellInfo, {
					type: RenderOutputType.Extension,
					source: queued,
					mimeType: primaryMime,
					renderer,
				}, 0, 0);
				host.removeInsets([queued]);

				const removedCreation = Event.toPromise(Event.filter(webview.onDidPostMessage, isCreationMessage));
				host.requestCreateOutputWhenWebviewIdle(cellInfo, {
					type: RenderOutputType.Extension,
					source: removed,
					mimeType: primaryMime,
					renderer,
				}, 0, 0);
				const removedMessage = await removedCreation;
				host.removeInsets([removed]);

				const removedResponse = Event.toPromise(Event.filter(webview.onDidPostMessage, isReturnOutputItemMessage));
				webview.receive({
					__vscode_notebook_message: true,
					type: 'getOutputItem',
					requestId: 3,
					outputId: removedMessage.outputId,
					mime: siblingMime,
				});
				webview.receive({
					__vscode_notebook_message: true,
					type: 'dimension',
					updates: [{ id: removedMessage.outputId, height: 50, init: true, isOutput: true }],
				});

				const replacedCreation = Event.toPromise(Event.filter(webview.onDidPostMessage, isCreationMessage));
				host.requestCreateOutputWhenWebviewIdle(cellInfo, {
					type: RenderOutputType.Extension,
					source: replaced,
					mimeType: primaryMime,
					renderer,
				}, 0, 0);
				const replacedPendingMessage = await replacedCreation;
				const replacementSiblingBytes = VSBuffer.fromString('new replacement bytes');
				replaced.model.replaceData({
					outputId: 'replaced-output-new',
					outputs: [
						{ mime: primaryMime, data: VSBuffer.fromString('<b>new replacement</b>') },
						{ mime: siblingMime, data: replacementSiblingBytes },
					],
				});
				const immediateReplacementCreation = Event.toPromise(Event.filter(webview.onDidPostMessage, isCreationMessage));
				host.createOutput(cellInfo, {
					type: RenderOutputType.Extension,
					source: replaced,
					mimeType: primaryMime,
					renderer,
				}, 0, 0);
				const replacedImmediateMessage = await immediateReplacementCreation;

				const retiredReplacementResponse = Event.toPromise(Event.filter(webview.onDidPostMessage, isReturnOutputItemMessage));
				webview.receive({
					__vscode_notebook_message: true,
					type: 'getOutputItem',
					requestId: 4,
					outputId: replacedPendingMessage.outputId,
					mime: siblingMime,
				});
				webview.receive({
					__vscode_notebook_message: true,
					type: 'dimension',
					updates: [{ id: replacedPendingMessage.outputId, height: 60, init: true, isOutput: true }],
				});
				const replacementResponse = Event.toPromise(Event.filter(webview.onDidPostMessage, isReturnOutputItemMessage));
				webview.receive({
					__vscode_notebook_message: true,
					type: 'getOutputItem',
					requestId: 5,
					outputId: replacedImmediateMessage.outputId,
					mime: siblingMime,
				});

				const sameIdCreation = Event.toPromise(Event.filter(webview.onDidPostMessage, isCreationMessage));
				host.requestCreateOutputWhenWebviewIdle(cellInfo, {
					type: RenderOutputType.Extension,
					source: sameId,
					mimeType: primaryMime,
					renderer,
				}, 0, 0);
				await sameIdCreation;
				const sameIdSiblingBytes = VSBuffer.fromString('new same ID bytes');
				sameId.model.replaceData({
					outputId: sameIdOutput.outputId,
					outputs: [
						{ mime: primaryMime, data: VSBuffer.fromString('<b>new same ID</b>') },
						{ mime: siblingMime, data: sameIdSiblingBytes },
					],
				});
				const sameIdImmediateCreation = Event.toPromise(Event.filter(webview.onDidPostMessage, isCreationMessage));
				host.createOutput(cellInfo, {
					type: RenderOutputType.Extension,
					source: sameId,
					mimeType: primaryMime,
					renderer,
				}, 0, 0);
				await sameIdImmediateCreation;

				const sameIdResponse = Event.toPromise(Event.filter(webview.onDidPostMessage, isReturnOutputItemMessage));
				webview.receive({
					__vscode_notebook_message: true,
					type: 'getOutputItem',
					requestId: 6,
					outputId: sameIdOutput.outputId,
					mime: siblingMime,
				});

				assert.deepStrictEqual({
					responses: [await removedResponse, await retiredReplacementResponse, await replacementResponse, await sameIdResponse].map(response => ({
						requestId: response.requestId,
						mime: response.output?.mime,
						bytes: response.output && [...response.output.valueBytes],
					})),
					creationIds: webview.messages.filter(isCreationMessage).map(message => message.outputId),
					clearedIds: webview.messages.filter(message => message.type === 'clearOutput').map(message => message.outputId),
					heightUpdates: heightUpdates.map(update => ({
						outputId: update.output.model.outputId,
						height: update.height,
						isInit: update.isInit,
					})),
					heightAcks,
				}, {
					responses: [
						{ requestId: 3, mime: undefined, bytes: undefined },
						{ requestId: 4, mime: undefined, bytes: undefined },
						{ requestId: 5, mime: siblingMime, bytes: [...replacementSiblingBytes.buffer] },
						{ requestId: 6, mime: siblingMime, bytes: [...sameIdSiblingBytes.buffer] },
					],
					creationIds: [
						committedOutput.outputId,
						pendingOutput.outputId,
						removedOutput.outputId,
						replacedOutput.outputId,
						'replaced-output-new',
						sameIdOutput.outputId,
						sameIdOutput.outputId,
					],
					clearedIds: [removedOutput.outputId, replacedOutput.outputId],
					heightUpdates: [
						{ outputId: pendingOutput.outputId, height: 40, isInit: true },
						{ outputId: pendingOutput.outputId, height: 45, isInit: false },
					],
					heightAcks: [
						{ outputId: pendingMessage.outputId, height: 40 },
						{ outputId: pendingMessage.outputId, height: 45 },
					],
				});
			},
			instantiationService
		);
	});
});

function isCreationMessage(message: ToWebviewMessage): message is ICreationRequestMessage {
	return message.type === 'html';
}

function isReturnOutputItemMessage(message: ToWebviewMessage): message is IReturnOutputItemMessage {
	return message.type === 'returnOutputItem';
}

class TestWebviewElement extends mock<IWebviewElement>() {
	private readonly messageEmitter = new Emitter<WebviewMessageReceivedEvent>();
	private readonly didPostMessageEmitter = new Emitter<ToWebviewMessage>();
	readonly messages: ToWebviewMessage[] = [];

	override readonly onMessage = this.messageEmitter.event;
	readonly onDidPostMessage = this.didPostMessageEmitter.event;
	override readonly onFatalError = Event.None;
	override setHtml(): void { }
	override setContextKeyService(): void { }
	override mountTo(parent: HTMLElement): void {
		parent.appendChild(document.createElement('div'));
	}
	override postMessage(message: ToWebviewMessage): Promise<boolean> {
		this.messages.push(message);
		this.didPostMessageEmitter.fire(message);
		return Promise.resolve(true);
	}
	receive(message: FromWebviewMessage): void {
		this.messageEmitter.fire({ message });
	}
	override dispose(): void {
		this.messageEmitter.dispose();
		this.didPostMessageEmitter.dispose();
	}
}
