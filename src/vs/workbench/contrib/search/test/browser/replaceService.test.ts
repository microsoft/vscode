/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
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
		const onDispose = store.add(new Emitter<void>());
		let listeners = 0;
		const fileMatch = new class extends mock<ISearchTreeFileMatch>() {
			override readonly resource = URI.file('/file.txt');
			override readonly onDispose: ISearchTreeFileMatch['onDispose'] = (listener, thisArgs) => {
				listeners++;
				const registration = store.add(onDispose.event(listener, thisArgs));
				return toDisposable(() => {
					listeners--;
					registration.dispose();
				});
			};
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
		await service.openReplacePreview(fileMatch);
		const listeners = listenerCount();
		onDispose.fire();

		assert.deepStrictEqual({ listeners, inputDisposed: input.isDisposed(), listenersAfter: listenerCount() }, { listeners: 1, inputDisposed: true, listenersAfter: 0 });
	});

	test('closing the preview removes the listener', async () => {
		const inputs: EditorInput[] = [];
		const service = createService(() => {
			const input = createInput();
			inputs.push(input);
			return input;
		});
		const { fileMatch, listenerCount } = createFileMatch();

		await service.openReplacePreview(fileMatch);
		inputs[0].dispose();
		const listenersAfterClose = listenerCount();
		await service.openReplacePreview(fileMatch);

		assert.deepStrictEqual({ listenersAfterClose, listeners: listenerCount() }, { listenersAfterClose: 0, listeners: 1 });
	});
});
