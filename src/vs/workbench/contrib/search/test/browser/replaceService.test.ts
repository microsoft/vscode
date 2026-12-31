/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IBulkEditService } from '../../../../../editor/browser/services/bulkEditService.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ITextDiffEditorPane } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { INotebookEditorModelResolverService } from '../../../notebook/common/notebookEditorModelResolverService.js';
import { ReplaceService } from '../../browser/replaceService.js';
import { ISearchTreeFileMatch } from '../../browser/searchTreeModel/searchTreeCommon.js';

suite('ReplaceService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class TestReplaceService extends ReplaceService {
		override async updateReplacePreview(): Promise<void> { }
	}

	function createFileMatch() {
		let listeners = 0;
		const onDispose = store.add(new Emitter<void>({ onDidAddListener: () => listeners++, onWillRemoveListener: () => listeners-- }));
		const fileMatch = new class extends mock<ISearchTreeFileMatch>() {
			override readonly resource = URI.file('/file.txt');
			override readonly onDispose = onDispose.event;
			override name() { return 'file.txt'; }
		};
		return { fileMatch, onDispose, listenerCount: () => listeners };
	}

	function createInput(): EditorInput {
		return store.add(new class extends EditorInput {
			override readonly typeId = 'test';
			override readonly resource = undefined;
		}());
	}

	function createService(getInput: () => EditorInput) {
		return store.add(new TestReplaceService(
			new class extends mock<ITextFileService>() { },
			new class extends mock<IEditorService>() {
				override openEditor(): Promise<ITextDiffEditorPane | undefined> {
					return Promise.resolve(new class extends mock<ITextDiffEditorPane>() {
						override readonly input = getInput();
						override getControl() { return undefined; }
					});
				}
			},
			new class extends mock<ITextModelService>() { },
			new class extends mock<IBulkEditService>() { },
			new class extends mock<ILabelService>() { override getUriLabel() { return ''; } },
			new class extends mock<INotebookEditorModelResolverService>() { },
		));
	}

	test('opening the preview of a file again does not add another listener', async () => {
		const input = createInput();
		const service = createService(() => input);
		const { fileMatch, onDispose, listenerCount } = createFileMatch();

		await service.openReplacePreview(fileMatch);
		await service.openReplacePreview(fileMatch);
		const listeners = listenerCount();
		onDispose.fire();

		assert.deepStrictEqual({ listeners, inputDisposed: input.isDisposed(), listenersAfter: listenerCount() }, { listeners: 1, inputDisposed: true, listenersAfter: 0 });
	});

	test('each preview is closed with each search result that it was opened from', async () => {
		const inputs = [createInput(), createInput()];
		let input = inputs[0];
		const service = createService(() => input);
		const textResult = createFileMatch();
		const aiResult = createFileMatch();
		const listenerCounts = () => [textResult.listenerCount(), aiResult.listenerCount()];

		for (input of inputs) {
			await service.openReplacePreview(textResult.fileMatch);
			await service.openReplacePreview(aiResult.fileMatch);
		}
		const listeners = listenerCounts();
		textResult.onDispose.fire();

		assert.deepStrictEqual(
			{ listeners, inputsDisposed: inputs.map(i => i.isDisposed()), listenersAfter: listenerCounts() },
			{ listeners: [2, 2], inputsDisposed: [true, true], listenersAfter: [0, 0] });
	});

	test('closing the preview removes the listener', async () => {
		let input = createInput();
		const service = createService(() => input);
		const { fileMatch, listenerCount } = createFileMatch();

		await service.openReplacePreview(fileMatch);
		input.dispose();
		const listenersAfterClose = listenerCount();
		input = createInput();
		await service.openReplacePreview(fileMatch);

		assert.deepStrictEqual({ listenersAfterClose, listeners: listenerCount() }, { listenersAfterClose: 0, listeners: 1 });
	});

	test('a preview that is closed already is not kept', async () => {
		const input = createInput();
		input.dispose();
		const service = createService(() => input);
		const { fileMatch, listenerCount } = createFileMatch();

		await service.openReplacePreview(fileMatch);

		assert.strictEqual(listenerCount(), 0);
	});
});
