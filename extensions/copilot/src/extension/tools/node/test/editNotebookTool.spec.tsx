/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterAll, describe, expect, test, vi } from 'vitest';
import type { ChatResponseStream, LanguageModelToolInvocationOptions, NotebookDocument } from 'vscode';
import { IEndpointProvider } from '../../../../platform/endpoint/common/endpointProvider';
import { IFileSystemService } from '../../../../platform/filesystem/common/fileSystemService';
import { ILogService } from '../../../../platform/log/common/logService';
import { IAlternativeNotebookContentService } from '../../../../platform/notebook/common/alternativeContent';
import { getCellId } from '../../../../platform/notebook/common/helpers';
import { PromptPathRepresentationService } from '../../../../platform/prompts/common/promptPathRepresentationService';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry';
import { TestWorkspaceService } from '../../../../platform/test/node/testWorkspaceService';
import { SpyChatResponseStream } from '../../../../util/common/test/mockChatResponseStream';
import { ExtHostNotebookDocumentData } from '../../../../util/common/test/shims/notebookDocument';
import { setDocText } from '../../../../util/common/test/shims/textDocument';
import { CancellationToken, CancellationTokenSource } from '../../../../util/vs/base/common/cancellation';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { ResourceSet } from '../../../../util/vs/base/common/map';
import { URI } from '../../../../util/vs/base/common/uri';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { LanguageModelError, LanguageModelTextPart, NotebookCellData, NotebookCellKind, NotebookData, NotebookEdit, NotebookRange, Range, TextEdit, Uri, WorkspaceEdit } from '../../../../vscodeTypes';
import { ChatVariablesCollection } from '../../../prompt/common/chatVariablesCollection';
import { createExtensionUnitTestingServices } from '../../../test/node/services';
import { ToolName } from '../../common/toolNames';
import { EditNotebookTool, IEditNotebookToolParams } from '../editNotebookTool';

/**
 * Applies the notebook edits passed to `applyEdit` to the in-memory notebook and fires the change
 * events, like `vscode.workspace.applyEdit` does for an open notebook.
 */
class NotebookApplyEditWorkspaceService extends TestWorkspaceService {
	readonly appliedEdits: (NotebookEdit | [Uri, TextEdit])[] = [];
	applyEditSucceeds = true;

	constructor(private readonly notebook: ExtHostNotebookDocumentData) {
		super([], [], [notebook.document]);
	}

	override async applyEdit(edit?: WorkspaceEdit): Promise<boolean> {
		if (!edit || !this.applyEditSucceeds) {
			return false;
		}
		for (const [uri, edits] of edit.entries()) {
			for (const textOrNotebookEdit of edits) {
				if (textOrNotebookEdit instanceof NotebookEdit) {
					this.applyNotebookEdit(textOrNotebookEdit);
				} else {
					this.applyCellTextEdit(uri, textOrNotebookEdit);
				}
			}
		}
		return true;
	}

	applyNotebookEdit(edit: NotebookEdit) {
		this.appliedEdits.push(edit);
		const removedCells = this.notebook.document.getCells(edit.range);
		ExtHostNotebookDocumentData.applyEdits(this.notebook, [edit]);
		const addedCells = this.notebook.document.getCells(new NotebookRange(edit.range.start, edit.range.start + edit.newCells.length));
		this.didChangeNotebookDocumentEmitter.fire({
			notebook: this.notebook.document,
			metadata: undefined,
			cellChanges: [],
			contentChanges: [{ range: edit.range, addedCells, removedCells }],
		});
	}

	private applyCellTextEdit(uri: Uri, edit: TextEdit) {
		this.appliedEdits.push([uri, edit]);
		const cell = this.notebook.document.getCells().find(c => c.document.uri.toString() === uri.toString());
		if (!cell) {
			throw new Error(`Unknown cell ${uri.toString()}`);
		}
		const previous = cell.document.getText();
		const start = cell.document.offsetAt(edit.range.start);
		const end = cell.document.offsetAt(edit.range.end);
		setDocText(this.notebook.cells[cell.index].documentData, previous.slice(0, start) + edit.newText + previous.slice(end));
		this.didChangeTextDocumentEmitter.fire({
			document: cell.document,
			contentChanges: [{ range: edit.range, rangeLength: end - start, rangeOffset: start, text: edit.newText }],
			reason: undefined,
			detailedReason: undefined,
		});
		this.didChangeNotebookDocumentEmitter.fire({
			notebook: this.notebook.document,
			metadata: undefined,
			cellChanges: [{ cell, document: cell.document, metadata: undefined, outputs: undefined, executionSummary: undefined }],
			contentChanges: [],
		});
	}
}

function registerStream(tool: EditNotebookTool, id: string, stream: Pick<ChatResponseStream, 'notebookEdit' | 'textEdit'>, allowedEditUris?: ResourceSet, token = CancellationToken.None) {
	return tool.registerInvocationContext(id, {
		query: '', history: [], chatVariables: new ChatVariablesCollection(),
		stream: Object.assign(new SpyChatResponseStream(), stream), allowedEditUris,
	}, token);
}

describe('Edit Notebook Tool', () => {
	const disposables = new DisposableStore();
	afterAll(() => {
		disposables.clear();
	});
	function initialize(notebook: NotebookDocument, workspaceService: TestWorkspaceService = new TestWorkspaceService([], [], [notebook])) {
		const accessor = disposables.add(createExtensionUnitTestingServices()).createTestingAccessor();
		disposables.add(workspaceService);
		const editTool = new EditNotebookTool(
			new PromptPathRepresentationService(new TestWorkspaceService()),
			accessor.get(IInstantiationService),
			workspaceService,
			accessor.get(IAlternativeNotebookContentService),
			accessor.get(ILogService),
			accessor.get(ITelemetryService),
			accessor.get(IEndpointProvider),
			accessor.get(IFileSystemService),
		);
		return [editTool, workspaceService] as const;
	}
	async function waitForEditCount(count: number, notebookEdits: (NotebookEdit | [Uri, TextEdit])[]) {
		await new Promise<void>((resolve) => {
			const check = () => {
				if (notebookEdits.length >= count) {
					resolve();
				} else {
					setTimeout(check, 100);
				}
			};
			check();
		});
	}
	async function invokeOneTool(notebook: ExtHostNotebookDocumentData, editTool: EditNotebookTool, editsToPerform: IEditNotebookToolParams, notebookEdits: (NotebookEdit | [Uri, TextEdit])[]) {
		const chatInteractionId = 'local-call';
		const options: LanguageModelToolInvocationOptions<IEditNotebookToolParams> = { input: editsToPerform, toolInvocationToken: undefined, chatInteractionId };
		const stream: Pick<ChatResponseStream, 'notebookEdit' | 'textEdit'> = {
			notebookEdit(target: Uri, edits: NotebookEdit | NotebookEdit[] | true) {
				if (edits === true) {
					return;
				}
				edits = Array.isArray(edits) ? edits : [edits];
				if (edits.length === 0) {
					return;
				}
				notebookEdits.push(...edits);
				ExtHostNotebookDocumentData.applyEdits(notebook, edits);
			},
			textEdit(target: Uri, edits: TextEdit | TextEdit[] | true) {
				if (edits === true) {
					return;
				}
				edits = Array.isArray(edits) ? edits : [edits];
				if (edits.length === 0) {
					return;
				}
				for (const edit of edits) {
					notebookEdits.push([target, edit]);
				}
			}
		};
		const invocationContext = registerStream(editTool, chatInteractionId, stream);
		try {
			return await editTool.invoke(options, CancellationToken.None);
		} finally {
			invocationContext.dispose();
		}
	}
	async function invokeTool(notebook: ExtHostNotebookDocumentData, editTool: EditNotebookTool, editsToPerform: IEditNotebookToolParams[], notebookEdits: (NotebookEdit | [Uri, TextEdit])[]) {
		// all all editsToPerformn in sequence
		for (const edit of editsToPerform) {
			await invokeOneTool(notebook, editTool, edit, notebookEdits);
		}
	}
	function createNotebook() {
		const cells = [
			new NotebookCellData(NotebookCellKind.Markup, '# This is a sample notebook', 'markdown'),
			new NotebookCellData(NotebookCellKind.Code, '# Imports\nimport sys\nimport os\nimport pandas as pd', 'python'),
			new NotebookCellData(NotebookCellKind.Code, '', 'python'),
			new NotebookCellData(NotebookCellKind.Code, '', 'python'),
			new NotebookCellData(NotebookCellKind.Code, '', 'python'),
			new NotebookCellData(NotebookCellKind.Code, 'print("Hello World")', 'python'),
			new NotebookCellData(NotebookCellKind.Code, '', 'python'),
			new NotebookCellData(NotebookCellKind.Code, `data = {'Name': ['Tom', 'nick', 'krish', 'jack'],'Age': [20, 21, 19, 18]}\ndf = pd.DataFrame(data)\nprint(df)`, 'python'),
		];
		const notebook = ExtHostNotebookDocumentData.fromNotebookData(URI.file('notebook.ipynb'), new NotebookData(cells), 'jupyter-notebook');
		return notebook;
	}
	test(`Insert a cell at the top`, async () => {
		const notebookEdits: (NotebookEdit | [Uri, TextEdit])[] = [];
		const notebook = createNotebook();
		const [editTool, workspaceService] = initialize(notebook.document);

		const promise = invokeTool(notebook, editTool,
			[{ filePath: notebook.uri.toString(), editType: 'insert', newCode: 'print(1)', language: 'python', cellId: 'top' }]
			, notebookEdits);
		await waitForEditCount(1, notebookEdits);
		workspaceService.didChangeNotebookDocumentEmitter.fire({
			cellChanges: [],
			contentChanges: [{
				addedCells: [
					{ index: 0 } as any,
				],
				removedCells: [],
				range: new NotebookRange(0, 0),
			}
			],
			metadata: undefined,
			notebook: notebook.document,
		});
		await promise;

		expect(notebookEdits.length).to.equal(1);
		expect(notebookEdits[0]).to.be.instanceOf(NotebookEdit);
		const edit = notebookEdits[0] as NotebookEdit;
		expect(edit.range.start).to.equal(0);
		expect(edit.range.end).to.equal(0);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal(`print(1)`);
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Code);
	});
	test(`Insert 3 cells at the bottom`, async () => {
		const notebookEdits: (NotebookEdit | [Uri, TextEdit])[] = [];
		const notebook = createNotebook();
		const [editTool, workspaceService] = initialize(notebook.document);
		const cellCount = notebook.document.cellCount;

		const cellEdits = [
			{ editType: 'insert' as const, newCode: '# header', language: 'markdown', filePath: notebook.uri.toString(), explanation: 'Insert markdown header cell at the bottom', cellId: 'bottom' },
			{ editType: 'insert' as const, newCode: 'print(1)', language: 'python', filePath: notebook.uri.toString(), explanation: 'Insert first Python code cell at the bottom', cellId: 'bottom' },
			{ editType: 'insert' as const, newCode: 'print(2)', language: 'python', filePath: notebook.uri.toString(), explanation: 'Insert second Python code cell at the bottom', cellId: 'bottom' }
		];

		for (let i = 0; i < cellEdits.length; i++) {
			const promise = invokeTool(notebook, editTool, [cellEdits[i]], notebookEdits);
			await waitForEditCount(i + 1, notebookEdits);

			// Fire event for the added cell
			workspaceService.didChangeNotebookDocumentEmitter.fire({
				cellChanges: [],
				contentChanges: [{
					addedCells: [
						{ index: cellCount + i } as any,
					],
					removedCells: [],
					range: new NotebookRange(0, 0),
				}],
				metadata: undefined,
				notebook: notebook.document,
			});

			await promise;
		}

		expect(notebookEdits.length).to.equal(3);
		expect(notebookEdits[0]).to.be.instanceOf(NotebookEdit);
		let edit = notebookEdits[0] as NotebookEdit;
		expect(edit.range.start).to.equal(cellCount);
		expect(edit.range.end).to.equal(cellCount);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('# header');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Markup);

		expect(notebookEdits[1]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[1] as NotebookEdit;
		expect(edit.range.start).to.equal(cellCount + 1);
		expect(edit.range.end).to.equal(cellCount + 1);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('print(1)');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Code);

		expect(notebookEdits[2]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[2] as NotebookEdit;
		expect(edit.range.start).to.equal(cellCount + 2);
		expect(edit.range.end).to.equal(cellCount + 2);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('print(2)');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Code);
	});
	test(`Insert 3 cells at the bottom (BOTTOM id)`, async () => {
		const notebookEdits: (NotebookEdit | [Uri, TextEdit])[] = [];
		const notebook = createNotebook();
		const [editTool, workspaceService] = initialize(notebook.document);
		const cellCount = notebook.document.cellCount;

		const cellEdits = [
			{ editType: 'insert' as const, newCode: '# header', language: 'markdown', filePath: notebook.uri.toString(), explanation: '', cellId: 'BOTTOM' },
			{ editType: 'insert' as const, newCode: 'print(1)', language: 'python', filePath: notebook.uri.toString(), explanation: '', cellId: 'BOTTOM' },
			{ editType: 'insert' as const, newCode: 'print(2)', language: 'python', filePath: notebook.uri.toString(), explanation: '', cellId: 'BOTTOM' },
		];

		for (let i = 0; i < cellEdits.length; i++) {
			const promise = invokeTool(notebook, editTool, [cellEdits[i]], notebookEdits);
			await waitForEditCount(i + 1, notebookEdits);

			// Fire event for the added cell
			workspaceService.didChangeNotebookDocumentEmitter.fire({
				cellChanges: [],
				contentChanges: [{
					addedCells: [
						{ index: cellCount + i } as any,
					],
					removedCells: [],
					range: new NotebookRange(0, 0),
				}],
				metadata: undefined,
				notebook: notebook.document,
			});

			await promise;
		}

		expect(notebookEdits.length).to.equal(3);
		expect(notebookEdits[0]).to.be.instanceOf(NotebookEdit);
		let edit = notebookEdits[0] as NotebookEdit;
		expect(edit.range.start).to.equal(cellCount);
		expect(edit.range.end).to.equal(cellCount);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('# header');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Markup);

		expect(notebookEdits[1]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[1] as NotebookEdit;
		expect(edit.range.start).to.equal(cellCount + 1);
		expect(edit.range.end).to.equal(cellCount + 1);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('print(1)');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Code);

		expect(notebookEdits[2]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[2] as NotebookEdit;
		expect(edit.range.start).to.equal(cellCount + 2);
		expect(edit.range.end).to.equal(cellCount + 2);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('print(2)');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Code);
	});
	test(`Insert 1 cells at the bottom (with cell id for first insertion)`, async () => {
		const notebookEdits: (NotebookEdit | [Uri, TextEdit])[] = [];
		const notebook = createNotebook();
		const [editTool, workspaceService] = initialize(notebook.document);
		const cellCount = notebook.document.cellCount;

		const cellEdits = [
			{ editType: 'insert' as const, newCode: '# header', language: 'markdown', filePath: notebook.uri.toString(), explanation: '', cellId: getCellId(notebook.document.cellAt(cellCount - 1)) },
		];

		for (let i = 0; i < cellEdits.length; i++) {
			const promise = invokeTool(notebook, editTool, [cellEdits[i]], notebookEdits);
			await waitForEditCount(i + 1, notebookEdits);

			// Fire event for the added cell
			workspaceService.didChangeNotebookDocumentEmitter.fire({
				cellChanges: [],
				contentChanges: [{
					addedCells: [
						{ index: cellCount + i } as any,
					],
					removedCells: [],
					range: new NotebookRange(0, 0),
				}],
				metadata: undefined,
				notebook: notebook.document,
			});

			await promise;
		}

		expect(notebookEdits.length).to.equal(1);
		expect(notebookEdits[0]).to.be.instanceOf(NotebookEdit);
		const edit = notebookEdits[0] as NotebookEdit;
		expect(edit.range.start).to.equal(cellCount);
		expect(edit.range.end).to.equal(cellCount);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('# header');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Markup);
	});
	test(`Insert 3 cells at the bottom (with cell id for all insertions)`, async () => {
		const notebookEdits: (NotebookEdit | [Uri, TextEdit])[] = [];
		const notebook = createNotebook();
		const [editTool, workspaceService] = initialize(notebook.document);
		const cellCount = notebook.document.cellCount;

		const cellEdits = [
			{ editType: 'insert' as const, newCode: '# header', language: 'markdown', filePath: notebook.uri.toString(), explanation: '', cellId: '' },
			{ editType: 'insert' as const, newCode: 'print(1)', language: 'python', filePath: notebook.uri.toString(), explanation: '', cellId: '' },
			{ editType: 'insert' as const, newCode: 'print(2)', language: 'python', filePath: notebook.uri.toString(), explanation: '', cellId: '' }
		];

		for (let i = 0; i < cellEdits.length; i++) {
			cellEdits[i].cellId = getCellId(notebook.document.cellAt(cellCount - 1 + i));
			const promise = invokeTool(notebook, editTool, [cellEdits[i]], notebookEdits);
			await waitForEditCount(i + 1, notebookEdits);

			// Fire event for the added cell
			workspaceService.didChangeNotebookDocumentEmitter.fire({
				cellChanges: [],
				contentChanges: [{
					addedCells: [
						{ index: cellCount + i } as any,
					],
					removedCells: [],
					range: new NotebookRange(0, 0),
				}],
				metadata: undefined,
				notebook: notebook.document,
			});

			await promise;
		}

		expect(notebookEdits.length).to.equal(3);
		expect(notebookEdits[0]).to.be.instanceOf(NotebookEdit);
		let edit = notebookEdits[0] as NotebookEdit;
		expect(edit.range.start).to.equal(cellCount);
		expect(edit.range.end).to.equal(cellCount);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('# header');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Markup);

		expect(notebookEdits[1]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[1] as NotebookEdit;
		expect(edit.range.start).to.equal(cellCount + 1);
		expect(edit.range.end).to.equal(cellCount + 1);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('print(1)');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Code);

		expect(notebookEdits[2]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[2] as NotebookEdit;
		expect(edit.range.start).to.equal(cellCount + 2);
		expect(edit.range.end).to.equal(cellCount + 2);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('print(2)');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Code);
	});
	test(`Insert a cell after the first cell`, async () => {
		const notebookEdits: (NotebookEdit | [Uri, TextEdit])[] = [];
		const notebook = createNotebook();
		const [editTool, workspaceService] = initialize(notebook.document);

		const promise = invokeTool(notebook, editTool,
			[{ filePath: notebook.uri.toString(), editType: 'insert', newCode: 'print(1234)', language: 'python', cellId: getCellId(notebook.document.cellAt(0)) }]
			, notebookEdits);
		await waitForEditCount(1, notebookEdits);
		workspaceService.didChangeNotebookDocumentEmitter.fire({
			cellChanges: [],
			contentChanges: [{
				addedCells: [
					{ index: 1 } as any,
				],
				removedCells: [],
				range: new NotebookRange(0, 0),
			}
			],
			metadata: undefined,
			notebook: notebook.document,
		});
		await promise;

		expect(notebookEdits.length).to.equal(1);
		expect(notebookEdits[0]).to.be.instanceOf(NotebookEdit);
		const edit = notebookEdits[0] as NotebookEdit;
		expect(edit.range.start).to.equal(1);
		expect(edit.range.end).to.equal(1);
		expect(edit.newCells.length).to.equal(1);
	});
	test(`Insert 3 cells after the first cell`, async () => {
		const notebookEdits: (NotebookEdit | [Uri, TextEdit])[] = [];
		const notebook = createNotebook();
		const [editTool, workspaceService] = initialize(notebook.document);

		const cellEdits = [
			{ editType: 'insert' as const, newCode: '# header', language: 'markdown', filePath: notebook.uri.toString(), explanation: '', cellId: '' },
			{ editType: 'insert' as const, newCode: 'print(1)', language: 'python', filePath: notebook.uri.toString(), explanation: '', cellId: '' },
			{ editType: 'insert' as const, newCode: 'print(2)', language: 'python', filePath: notebook.uri.toString(), explanation: '', cellId: '' }
		];

		for (let i = 0; i < cellEdits.length; i++) {
			cellEdits[i].cellId = getCellId(notebook.document.cellAt(i));
			const promise = invokeTool(notebook, editTool, [cellEdits[i]], notebookEdits);
			await waitForEditCount(i + 1, notebookEdits);

			// Fire event for the added cell
			workspaceService.didChangeNotebookDocumentEmitter.fire({
				cellChanges: [],
				contentChanges: [{
					addedCells: [
						{ index: i + 1 } as any,
					],
					removedCells: [],
					range: new NotebookRange(0, 0),
				}],
				metadata: undefined,
				notebook: notebook.document,
			});

			await promise;
		}

		expect(notebookEdits.length).to.equal(3);
		expect(notebookEdits[0]).to.be.instanceOf(NotebookEdit);
		let edit = notebookEdits[0] as NotebookEdit;
		expect(edit.range.start).to.equal(1);
		expect(edit.range.end).to.equal(1);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('# header');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Markup);

		expect(notebookEdits[1]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[1] as NotebookEdit;
		expect(edit.range.start).to.equal(2);
		expect(edit.range.end).to.equal(2);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('print(1)');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Code);

		expect(notebookEdits[2]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[2] as NotebookEdit;
		expect(edit.range.start).to.equal(3);
		expect(edit.range.end).to.equal(3);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('print(2)');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Code);
	});
	test(`Insert 3 cells after the third cell`, async () => {
		const notebookEdits: (NotebookEdit | [Uri, TextEdit])[] = [];
		const notebook = createNotebook();
		const [editTool, workspaceService] = initialize(notebook.document);

		const cellEdits = [
			{ editType: 'insert' as const, newCode: '# header', language: 'markdown', filePath: notebook.uri.toString(), explanation: '', cellId: '' },
			{ editType: 'insert' as const, newCode: 'print(1)', language: 'python', filePath: notebook.uri.toString(), explanation: '', cellId: '' },
			{ editType: 'insert' as const, newCode: 'print(2)', language: 'python', filePath: notebook.uri.toString(), explanation: '', cellId: '' }
		];

		for (let i = 0; i < cellEdits.length; i++) {
			cellEdits[i].cellId = getCellId(notebook.document.cellAt(2 + i));
			const promise = invokeTool(notebook, editTool, [cellEdits[i]], notebookEdits);
			await waitForEditCount(i + 1, notebookEdits);

			// Fire event for the added cell
			workspaceService.didChangeNotebookDocumentEmitter.fire({
				cellChanges: [],
				contentChanges: [{
					addedCells: [
						{ index: 3 + i } as any,
					],
					removedCells: [],
					range: new NotebookRange(0, 0),
				}],
				metadata: undefined,
				notebook: notebook.document,
			});

			await promise;
		}

		expect(notebookEdits.length).to.equal(3);
		expect(notebookEdits[0]).to.be.instanceOf(NotebookEdit);
		let edit = notebookEdits[0] as NotebookEdit;
		expect(edit.range.start).to.equal(3);
		expect(edit.range.end).to.equal(3);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('# header');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Markup);

		expect(notebookEdits[1]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[1] as NotebookEdit;
		expect(edit.range.start).to.equal(4);
		expect(edit.range.end).to.equal(4);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('print(1)');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Code);

		expect(notebookEdits[2]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[2] as NotebookEdit;
		expect(edit.range.start).to.equal(5);
		expect(edit.range.end).to.equal(5);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('print(2)');
		expect(edit.newCells[0].kind).to.equal(NotebookCellKind.Code);
	});
	test(`Insert 3 cells after the last cell`, async () => {
		const notebookEdits: (NotebookEdit | [Uri, TextEdit])[] = [];
		const notebook = createNotebook();
		const [editTool, workspaceService] = initialize(notebook.document);

		const count = notebook.document.cellCount;
		const cellEdits = [
			{ editType: 'insert' as const, newCode: '# header', language: 'markdown', filePath: notebook.uri.toString(), explanation: '', cellId: '' },
			{ editType: 'insert' as const, newCode: 'print(1)', language: 'python', filePath: notebook.uri.toString(), explanation: '', cellId: '' },
			{ editType: 'insert' as const, newCode: 'print(2)', language: 'python', filePath: notebook.uri.toString(), explanation: '', cellId: '' }
		];
		for (let i = 0; i < cellEdits.length; i++) {
			cellEdits[i].cellId = getCellId(notebook.document.cellAt(notebook.document.cellCount - 1));
			const promise = invokeTool(notebook, editTool, [cellEdits[i]], notebookEdits);
			await waitForEditCount(i + 1, notebookEdits);
			// Fire event for the added cell
			workspaceService.didChangeNotebookDocumentEmitter.fire({
				cellChanges: [],
				contentChanges: [{
					addedCells: [
						{ index: count + i } as any,
					],
					removedCells: [],
					range: new NotebookRange(0, 0)
				}],
				metadata: undefined,
				notebook: notebook.document,
			});
			await promise;
		}

		expect(notebookEdits.length).to.equal(3);
		expect(notebookEdits[0]).to.be.instanceOf(NotebookEdit);
		let edit = notebookEdits[0] as NotebookEdit;
		expect(edit.range.start).to.equal(count);
		expect(edit.range.end).to.equal(count);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('# header');

		expect(notebookEdits[1]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[1] as NotebookEdit;
		expect(edit.range.start).to.equal(count + 1);
		expect(edit.range.end).to.equal(count + 1);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('print(1)');

		expect(notebookEdits[2]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[2] as NotebookEdit;
		expect(edit.range.start).to.equal(count + 2);
		expect(edit.range.end).to.equal(count + 2);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal('print(2)');
	});
	test(`Insert a cell after the first cell (use notebook cell Uri)`, async () => {
		const notebookEdits: (NotebookEdit | [Uri, TextEdit])[] = [];
		const notebook = createNotebook();
		const [editTool, workspaceService] = initialize(notebook.document);

		const promise = invokeTool(notebook, editTool,
			[{ filePath: notebook.document.cellAt(0).document.uri.toString(), editType: 'insert', newCode: 'print(1234)', language: 'python', cellId: getCellId(notebook.document.cellAt(0)) }]
			, notebookEdits);
		await waitForEditCount(1, notebookEdits);
		workspaceService.didChangeNotebookDocumentEmitter.fire({
			cellChanges: [],
			contentChanges: [{
				addedCells: [
					{ index: 1 } as any,
				],
				removedCells: [],
				range: new NotebookRange(0, 0),
			}
			],
			metadata: undefined,
			notebook: notebook.document,
		});
		await promise;

		expect(notebookEdits.length).to.equal(1);
		expect(notebookEdits[0]).to.be.instanceOf(NotebookEdit);
		const edit = notebookEdits[0] as NotebookEdit;
		expect(edit.range.start).to.equal(1);
		expect(edit.range.end).to.equal(1);
		expect(edit.newCells.length).to.equal(1);
	});
	test(`Insert 3 cells after the first cell (use notebook cell Uri)`, async () => {
		const notebookEdits: (NotebookEdit | [Uri, TextEdit])[] = [];
		const notebook = createNotebook();
		const [editTool, workspaceService] = initialize(notebook.document);

		const cellEdits = [
			{ editType: 'insert' as const, newCode: 'print(1)', language: 'python', filePath: notebook.document.cellAt(0).document.uri.toString(), explanation: '', cellId: '' },
			{ editType: 'insert' as const, newCode: 'print(2)', language: 'python', filePath: notebook.document.cellAt(0).document.uri.toString(), explanation: '', cellId: '' },
			{ editType: 'insert' as const, newCode: 'print(3)', language: 'python', filePath: notebook.document.cellAt(0).document.uri.toString(), explanation: '', cellId: '' },
		];

		for (let i = 0; i < cellEdits.length; i++) {
			cellEdits[i].cellId = getCellId(notebook.document.cellAt(i));
			cellEdits[i].filePath = notebook.document.cellAt(i).document.uri.toString();

			const promise = invokeTool(notebook, editTool, [cellEdits[i]], notebookEdits);
			await waitForEditCount(i + 1, notebookEdits);
			// Fire event for the added cell
			workspaceService.didChangeNotebookDocumentEmitter.fire({
				cellChanges: [],
				contentChanges: [{
					addedCells: [
						{ index: i + 1 } as any,
					],
					removedCells: [],
					range: new NotebookRange(0, 0),
				}],
				metadata: undefined,
				notebook: notebook.document,
			});
			await promise;
		}

		expect(notebookEdits.length).to.equal(3);
		expect(notebookEdits[0]).to.be.instanceOf(NotebookEdit);
		let edit = notebookEdits[0] as NotebookEdit;
		expect(edit.range.start).to.equal(1);
		expect(edit.range.end).to.equal(1);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal(`print(1)`);

		expect(notebookEdits[1]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[1] as NotebookEdit;
		expect(edit.range.start).to.equal(2);
		expect(edit.range.end).to.equal(2);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal(`print(2)`);

		expect(notebookEdits[2]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[2] as NotebookEdit;
		expect(edit.range.start).to.equal(3);
		expect(edit.range.end).to.equal(3);
		expect(edit.newCells.length).to.equal(1);
		expect(edit.newCells[0].value).to.equal(`print(3)`);
	});
	test(`Delete 4 cells`, async () => {
		const notebookEdits: (NotebookEdit | [Uri, TextEdit])[] = [];
		const notebook = createNotebook();
		const [editTool, workspaceService] = initialize(notebook.document);

		const removedCells = [
			notebook.document.cellAt(2),
			notebook.document.cellAt(3),
			notebook.document.cellAt(4),
			notebook.document.cellAt(6),
		];

		const cellEdits = [
			{ editType: 'delete' as const, filePath: notebook.uri.toString(), explanation: '', cellId: getCellId(notebook.document.cellAt(2)) },
			{ editType: 'delete' as const, filePath: notebook.uri.toString(), explanation: '', cellId: getCellId(notebook.document.cellAt(3)) },
			{ editType: 'delete' as const, filePath: notebook.uri.toString(), explanation: '', cellId: getCellId(notebook.document.cellAt(4)) },
			{ editType: 'delete' as const, filePath: notebook.uri.toString(), explanation: '', cellId: getCellId(notebook.document.cellAt(6)) },
		];

		for (let i = 0; i < cellEdits.length; i++) {
			const promise = invokeTool(notebook, editTool, [cellEdits[i]], notebookEdits);
			await waitForEditCount(i + 1, notebookEdits);

			// Fire event for the added cell
			workspaceService.didChangeNotebookDocumentEmitter.fire({
				cellChanges: [],
				contentChanges: [{
					addedCells: [],
					removedCells: [
						removedCells[i],
					],
					range: new NotebookRange(0, 0),
				}],
				metadata: undefined,
				notebook: notebook.document,
			});

			await promise;
		}

		expect(notebookEdits.length).to.equal(4);
		expect(notebookEdits[0]).to.be.instanceOf(NotebookEdit);
		let edit = notebookEdits[0] as NotebookEdit;
		expect(edit.range.start).to.equal(2);
		expect(edit.range.end).to.equal(3);
		expect(edit.newCells.length).to.equal(0);

		expect(notebookEdits[1]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[1] as NotebookEdit;
		expect(edit.range.start).to.equal(2);
		expect(edit.range.end).to.equal(3);
		expect(edit.newCells.length).to.equal(0);

		expect(notebookEdits[2]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[2] as NotebookEdit;
		expect(edit.range.start).to.equal(2);
		expect(edit.range.end).to.equal(3);
		expect(edit.newCells.length).to.equal(0);

		expect(notebookEdits[3]).to.be.instanceOf(NotebookEdit);
		edit = notebookEdits[3] as NotebookEdit;
		expect(edit.range.start).to.equal(3);
		expect(edit.range.end).to.equal(4);
		expect(edit.newCells.length).to.equal(0);
	});
	test(`Update empty cell`, async () => {
		const notebookEdits: (NotebookEdit | [Uri, TextEdit])[] = [];
		const notebook = createNotebook();
		const [editTool, workspaceService] = initialize(notebook.document);

		const cell2 = notebook.document.cellAt(2);
		const promise = invokeTool(notebook, editTool, [
			{ filePath: notebook.uri.toString(), editType: 'edit', cellId: getCellId(cell2), newCode: 'print("Foo Bar")' }
		], notebookEdits);
		await waitForEditCount(1, notebookEdits);
		workspaceService.didChangeTextDocumentEmitter.fire({
			document: cell2.document,
			contentChanges: [
				{
					range: new Range(0, 0, 0, 0),
					rangeLength: 0,
					rangeOffset: 0,
					text: 'print("Foo Bar")',
				}
			],
			reason: undefined,
			detailedReason: undefined,
		});
		workspaceService.didChangeNotebookDocumentEmitter.fire({
			cellChanges: [
				{
					cell: cell2,
					document: cell2.document,
					metadata: undefined,
					outputs: [],
					executionSummary: undefined,
				}
			],
			contentChanges: [{
				addedCells: [],
				removedCells: [],
				range: new NotebookRange(0, 0),
			}],
			metadata: undefined,
			notebook: notebook.document,
		});
		await promise;

		expect(notebookEdits.length).to.equal(1);
		const edit = notebookEdits[0] as [Uri, TextEdit];
		expect(edit[0].toString()).to.equal(cell2.document.uri.toString());
		expect(edit[1].newText).to.include('print("Foo Bar")');
	});

	describe('without a chat response stream', () => {
		function invokeWithoutStream(editTool: EditNotebookTool, input: IEditNotebookToolParams) {
			return editTool.invoke({ input, toolInvocationToken: undefined }, CancellationToken.None);
		}

		test('Insert a cell applies the edit to the open notebook', async () => {
			const notebook = createNotebook();
			const cellCount = notebook.document.cellCount;
			const workspaceService = new NotebookApplyEditWorkspaceService(notebook);
			const [editTool] = initialize(notebook.document, workspaceService);

			const result = await invokeWithoutStream(editTool, { filePath: notebook.uri.toString(), editType: 'insert', newCode: 'print(1)', language: 'python', cellId: 'bottom' });

			expect(workspaceService.appliedEdits).toHaveLength(1);
			expect(notebook.document.cellCount).toBe(cellCount + 1);
			expect(notebook.document.cellAt(cellCount).document.getText()).toBe('print(1)');
			expect(notebook.document.cellAt(cellCount).kind).toBe(NotebookCellKind.Code);
			const text = result?.content.filter(part => part instanceof LanguageModelTextPart).map(part => part.value).join('\n');
			expect(text).toContain('applied to the notebook open in VS Code');
		});

		test('A throwing optional model getter does not change a successful edit outcome', async () => {
			const notebook = createNotebook();
			const cellCount = notebook.document.cellCount;
			const workspaceService = new NotebookApplyEditWorkspaceService(notebook);
			const [editTool] = initialize(notebook.document, workspaceService);
			const options: LanguageModelToolInvocationOptions<IEditNotebookToolParams> = {
				input: { filePath: notebook.uri.toString(), editType: 'insert', newCode: 'print(1)', language: 'python', cellId: 'bottom' },
				toolInvocationToken: undefined,
			};
			const getModel = vi.fn(() => { throw LanguageModelError.NotFound(); });
			Object.defineProperty(options, 'model', { get: getModel });

			const result = await editTool.invoke(options, CancellationToken.None);

			expect(workspaceService.appliedEdits).toHaveLength(1);
			expect(notebook.document.cellCount).toBe(cellCount + 1);
			expect(result?.content).toContainEqual(expect.objectContaining({ value: expect.stringContaining('may not be saved to disk') }));
			expect(getModel).toHaveBeenCalledTimes(1);
		});

		test('Edit a cell applies the text edit to the cell', async () => {
			const notebook = createNotebook();
			const workspaceService = new NotebookApplyEditWorkspaceService(notebook);
			const [editTool] = initialize(notebook.document, workspaceService);
			const cell = notebook.document.cellAt(5);

			await invokeWithoutStream(editTool, { filePath: notebook.uri.toString(), editType: 'edit', cellId: getCellId(cell), newCode: 'print("Foo Bar")' });

			expect(workspaceService.appliedEdits).toHaveLength(1);
			const [uri, edit] = workspaceService.appliedEdits[0] as [Uri, TextEdit];
			expect(uri.toString()).toBe(cell.document.uri.toString());
			expect(edit.range.isEqual(new Range(0, 0, 0, 'print("Hello World")'.length))).toBe(true);
			expect(edit.newText).toBe('print("Foo Bar")');
			expect(cell.document.getText()).toBe('print("Foo Bar")');
		});

		test('Delete a cell applies the edit to the open notebook', async () => {
			const notebook = createNotebook();
			const cellCount = notebook.document.cellCount;
			const workspaceService = new NotebookApplyEditWorkspaceService(notebook);
			const [editTool] = initialize(notebook.document, workspaceService);
			const cell = notebook.document.cellAt(5);

			await invokeWithoutStream(editTool, { filePath: notebook.uri.toString(), editType: 'delete', cellId: getCellId(cell) });

			expect(workspaceService.appliedEdits).toHaveLength(1);
			expect(notebook.document.cellCount).toBe(cellCount - 1);
			expect(notebook.document.getCells()).not.toContain(cell);
		});

		test('Fails when the edit cannot be applied', async () => {
			const notebook = createNotebook();
			const cellCount = notebook.document.cellCount;
			const workspaceService = new NotebookApplyEditWorkspaceService(notebook);
			workspaceService.applyEditSucceeds = false;
			const [editTool] = initialize(notebook.document, workspaceService);

			await expect(invokeWithoutStream(editTool, { filePath: notebook.uri.toString(), editType: 'insert', newCode: 'print(1)', language: 'python', cellId: 'bottom' }))
				.rejects.toThrow('None of the edits were applied');
			expect(notebook.document.cellCount).toBe(cellCount);
		});

		test('A throwing optional model getter does not hide an apply failure', async () => {
			const notebook = createNotebook();
			const workspaceService = new NotebookApplyEditWorkspaceService(notebook);
			workspaceService.applyEditSucceeds = false;
			const [editTool] = initialize(notebook.document, workspaceService);
			const options: LanguageModelToolInvocationOptions<IEditNotebookToolParams> = {
				input: { filePath: notebook.uri.toString(), editType: 'insert', newCode: 'print(1)', language: 'python', cellId: 'bottom' },
				toolInvocationToken: undefined,
			};
			Object.defineProperty(options, 'model', { get: () => { throw LanguageModelError.NotFound(); } });

			await expect(editTool.invoke(options, CancellationToken.None)).rejects.toThrow('None of the edits were applied');
			expect(workspaceService.appliedEdits).toHaveLength(0);
		});

		test('Reports an unconfirmed submitted edit without claiming success', async () => {
			vi.useFakeTimers();
			try {
				const notebook = createNotebook();
				const [editTool] = initialize(notebook.document);
				const result = expect(invokeWithoutStream(editTool, { filePath: notebook.uri.toString(), editType: 'insert', newCode: 'print(1)', language: 'python', cellId: 'bottom' })).rejects.toMatchObject({
					reason: 'edit_not_confirmed',
					message: expect.stringContaining(ToolName.GetNotebookSummary),
				});
				await vi.advanceTimersByTimeAsync(10_000);
				await result;
			} finally {
				vi.useRealTimers();
			}
		});

		test('Keeps overlapping Local invocation contexts isolated and clears them', async () => {
			const notebook = createNotebook();
			const workspaceService = new NotebookApplyEditWorkspaceService(notebook);
			const [editTool] = initialize(notebook.document, workspaceService);
			const directApply = vi.spyOn(workspaceService, 'applyEdit');
			const editsA: NotebookEdit[] = [];
			const editsB: NotebookEdit[] = [];
			const stream = (target: NotebookEdit[]) => ({
				notebookEdit(_uri: Uri, edits: NotebookEdit | NotebookEdit[] | true) {
					if (edits !== true) {
						for (const edit of Array.isArray(edits) ? edits : [edits]) {
							target.push(edit);
							workspaceService.applyNotebookEdit(edit);
						}
					}
				},
				textEdit() { },
			});
			const registrationA = disposables.add(registerStream(editTool, 'local-a', stream(editsA)));
			const registrationB = disposables.add(registerStream(editTool, 'local-b', stream(editsB)));
			const inputA: IEditNotebookToolParams = { filePath: notebook.uri.toString(), editType: 'insert', newCode: 'A', language: 'python', cellId: 'bottom' };
			const inputB: IEditNotebookToolParams = { filePath: notebook.uri.toString(), editType: 'insert', newCode: 'B', language: 'python', cellId: 'top' };

			const invocationA = editTool.invoke({ input: inputA, toolInvocationToken: undefined, chatInteractionId: 'local-a' }, CancellationToken.None);
			const invocationB = editTool.invoke({ input: inputB, toolInvocationToken: undefined, chatInteractionId: 'local-b' }, CancellationToken.None);
			await Promise.all([invocationA, invocationB]);

			expect(editsA.map(edit => edit.newCells[0].value)).toEqual(['A']);
			expect(editsB.map(edit => edit.newCells[0].value)).toEqual(['B']);
			expect(directApply).not.toHaveBeenCalled();

			registrationA.dispose();
			registrationB.dispose();
			await editTool.invoke({ input: inputA, toolInvocationToken: undefined, chatInteractionId: 'local-a' }, CancellationToken.None);
			expect(directApply).toHaveBeenCalledTimes(1);
		});

		test('Preparation uses only the allowed edit URIs for this invocation', async () => {
			const notebook = createNotebook();
			const [editTool] = initialize(notebook.document);
			const target = Uri.parse('test:/outside-workspace/sample.ipynb');
			const cts = disposables.add(new CancellationTokenSource());
			disposables.add(registerStream(editTool, 'local', new SpyChatResponseStream(), new ResourceSet([target]), cts.token));
			const input: IEditNotebookToolParams = { filePath: target.toString(), editType: 'insert', cellId: 'top', newCode: 'A' };
			const needsConfirmation = async (chatInteractionId?: string) =>
				!!(await editTool.prepareInvocation({ input, chatInteractionId }, CancellationToken.None)).confirmationMessages;
			expect(await needsConfirmation('local')).toBe(false);
			expect(await needsConfirmation()).toBe(true);
			cts.cancel();
			expect(await needsConfirmation('local')).toBe(true);
		});

		for (const [caller, chatRequestId] of [['an agent session', undefined], ['another chat request', 'chat-request-2']] as const) {
			test(`Ignores a stream left over from an earlier chat request when invoked from ${caller}`, async () => {
				const notebook = createNotebook();
				const cellCount = notebook.document.cellCount;
				const workspaceService = new NotebookApplyEditWorkspaceService(notebook);
				const [editTool] = initialize(notebook.document, workspaceService);
				const staleStreamCalls: string[] = [];
				const staleStream: Pick<ChatResponseStream, 'notebookEdit' | 'textEdit'> = {
					notebookEdit() {
						staleStreamCalls.push('notebookEdit');
						throw new Error('Response stream has been closed');
					},
					textEdit() {
						staleStreamCalls.push('textEdit');
						throw new Error('Response stream has been closed');
					},
				};
				const input: IEditNotebookToolParams = { filePath: notebook.uri.toString(), editType: 'insert', newCode: 'print(1)', language: 'python', cellId: 'bottom' };
				disposables.add(registerStream(editTool, 'other-local-call', staleStream));

				await editTool.invoke({ input, toolInvocationToken: undefined, chatRequestId }, CancellationToken.None);

				expect(staleStreamCalls).toEqual([]);
				expect(workspaceService.appliedEdits).toHaveLength(1);
				expect(notebook.document.cellCount).toBe(cellCount + 1);
				expect(notebook.document.cellAt(cellCount).document.getText()).toBe('print(1)');
			});
		}
	});
});
