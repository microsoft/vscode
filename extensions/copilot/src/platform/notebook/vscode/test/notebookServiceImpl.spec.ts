/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { NotebookCell, NotebookDocument, NotebookDocumentChangeEvent } from 'vscode';
import { mock } from '../../../../util/common/test/simpleMock';
import { Emitter } from '../../../../util/vs/base/common/event';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { URI } from '../../../../util/vs/base/common/uri';
import { DefaultsOnlyConfigurationService } from '../../../configuration/common/defaultsOnlyConfigurationService';
import { NullExperimentationService } from '../../../telemetry/common/nullExperimentationService';
import { TestLogService } from '../../../testing/common/testLogService';
import { NullWorkspaceService } from '../../../workspace/common/workspaceService';
import { NotebookService } from '../notebookServiceImpl';

const vscodeWorkspace = vi.hoisted(() => ({} as Record<string, unknown>));

vi.mock('vscode', async importOriginal => ({
	...await importOriginal<typeof import('vscode')>(),
	ChatHookType: undefined,
	ChatRequest: undefined,
	LanguageModelToolInformation: undefined,
	Extension: undefined,
	ChatMcpToolInvocationData: undefined,
	workspace: vscodeWorkspace,
}));

describe('NotebookService', () => {
	const store = new DisposableStore();
	let onDidChangeNotebookDocument: Emitter<NotebookDocumentChangeEvent>;
	let onDidCloseNotebookDocument: Emitter<NotebookDocument>;
	let service: NotebookService;

	beforeEach(() => {
		onDidChangeNotebookDocument = store.add(new Emitter<NotebookDocumentChangeEvent>());
		onDidCloseNotebookDocument = store.add(new Emitter<NotebookDocument>());
		vscodeWorkspace.onDidChangeNotebookDocument = onDidChangeNotebookDocument.event;
		vscodeWorkspace.onDidCloseNotebookDocument = onDidCloseNotebookDocument.event;
		service = store.add(new NotebookService(
			store.add(new DefaultsOnlyConfigurationService()),
			new NullExperimentationService(),
			store.add(new NullWorkspaceService()),
			new TestLogService(),
		));
	});

	afterEach(() => store.clear());

	test('forgets the executed cells of a closed notebook', () => {
		const executeCell = (path: string) => {
			const notebook = new class extends mock<NotebookDocument>() {
				override readonly uri = URI.file(path);
			};
			const cell = new class extends mock<NotebookCell>() {
				override readonly notebook = notebook;
			};
			onDidChangeNotebookDocument.fire({
				notebook,
				metadata: undefined,
				cellChanges: [{ cell, document: undefined, metadata: undefined, outputs: undefined, executionSummary: { success: true } }],
				contentChanges: [],
			});
			return notebook;
		};
		const closed = executeCell('/closed.ipynb');
		const open = executeCell('/open.ipynb');
		const getExecutionCounts = () => [closed, open].map(notebook => service.getCellExecutions(notebook.uri).length);
		const before = getExecutionCounts();

		onDidCloseNotebookDocument.fire(closed);

		expect({ before, after: getExecutionCounts() }).toEqual({ before: [1, 1], after: [0, 1] });
	});
});
