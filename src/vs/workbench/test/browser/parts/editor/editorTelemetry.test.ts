/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestTelemetryService } from '../../../../../platform/telemetry/test/common/testTelemetryService.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { BaseBinaryResourceEditor } from '../../../../browser/parts/editor/binaryEditor.js';
import { getEditorTelemetryId } from '../../../../browser/parts/editor/editorTelemetry.js';
import { BinaryEditorModel } from '../../../../common/editor/binaryEditorModel.js';
import { TestFileService, TestStorageService } from '../../../common/workbenchTestServices.js';
import { TestEditorGroupView, TestEditorInput } from '../../workbenchTestServices.js';

suite('EditorTelemetry', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('getEditorTelemetryId only reports known editor IDs', () => {
		assert.deepStrictEqual(
			['default', 'vscode.markdown.editor', 'mainThreadWebview-markdown.preview', 'someExtension.secret-view-type', 'mainThreadWebview-someExtension.view', undefined].map(getEditorTelemetryId),
			['default', 'vscode.markdown.editor', 'mainThreadWebview-markdown.preview', 'other', 'other', 'none']
		);
	});

	suite('Binary file warning', () => {
		class TestBinaryEditor extends BaseBinaryResourceEditor { }

		function createEditor() {
			const telemetry = new TestTelemetryService();
			const editor = store.add(new TestBinaryEditor('test.binary', new TestEditorGroupView(1), { openInternal: async () => { } }, telemetry, new TestThemeService(), store.add(new TestStorageService())));
			editor.create($('div'));
			return { editor, telemetry };
		}

		function createInput(resource: URI) {
			const input = store.add(new TestEditorInput(resource, 'test.input'));
			input.resolve = async () => store.add(new BinaryEditorModel(resource, input.getName(), store.add(new TestFileService())));
			return input;
		}

		test('reports only allowlisted extensions, never arbitrary names or URI data', async () => {
			const { editor, telemetry } = createEditor();
			editor.setVisible(true);
			for (const name of ['report.XLSX', 'archive.tar.gz', 'file.zip.private-suffix', '.hidden', 'no-extension']) {
				const resource = URI.file(`/private/${name}`).with({ query: 'secret.zip', fragment: 'private.pdf' });
				await editor.setInput(createInput(resource), {}, {}, CancellationToken.None);
			}

			assert.deepStrictEqual(telemetry.events, ['.xlsx', '.gz', 'other', 'none', 'none'].map(fileExtension => ({
				name: 'binaryFileWarningShown', data: { fileExtension }
			})));
		});

		test('reports a rendered warning once on first visibility, skipping cleared and cancelled inputs', async () => {
			const { editor, telemetry } = createEditor();
			await editor.setInput(createInput(URI.file('/file.zip')), {}, {}, CancellationToken.None);
			editor.clearInput();
			await editor.setInput(createInput(URI.file('/file.docx')), {}, {}, CancellationToken.None);
			assert.deepStrictEqual(telemetry.events, []);

			editor.setVisible(true);
			editor.setVisible(false);
			editor.setVisible(true);
			await editor.setInput(createInput(URI.file('/file.exe')), {}, {}, CancellationToken.Cancelled);
			assert.deepStrictEqual(telemetry.events, [{ name: 'binaryFileWarningShown', data: { fileExtension: '.docx' } }]);
		});
	});
});
