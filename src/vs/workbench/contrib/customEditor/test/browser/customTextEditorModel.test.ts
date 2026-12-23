/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { TextFileOperationError, TextFileOperationResult } from '../../../../services/textfile/common/textfiles.js';
import { TestServiceAccessor, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { CustomTextEditorModel } from '../../common/customTextEditorModel.js';

suite('CustomTextEditorModel', () => {

	const disposables = new DisposableStore();
	const resource = URI.file('/workspace/file.bin');
	const viewType = 'test.customTextEditor';

	/** Creates services for which every file seems to be binary. */
	function createServices(defaultBinaryEditor: string | undefined): { instantiationService: IInstantiationService; accessor: TestServiceAccessor } {
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({ workbench: { editor: { defaultBinaryEditor } } })
		}, disposables);
		const accessor = instantiationService.createInstance(TestServiceAccessor);

		const textFileService = accessor.textFileService;
		const readStream = textFileService.readStream.bind(textFileService);
		textFileService.readStream = async (resource, options) => {
			if (options?.acceptTextOnly) {
				throw new TextFileOperationError('binary', TextFileOperationResult.FILE_IS_BINARY, options);
			}
			return readStream(resource, options);
		};

		return { instantiationService, accessor };
	}

	teardown(() => {
		disposables.clear();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	test('opens a binary file when the editor is the default binary editor', async () => {
		const { instantiationService, accessor } = createServices(viewType);

		const model = await CustomTextEditorModel.create(instantiationService, viewType, resource);
		assert.strictEqual(model.textEditorModel, accessor.textFileService.files.get(resource)?.textEditorModel);
		assert.strictEqual(model.textEditorModel.getValue(), 'Hello Html');

		// The text file model is released asynchronously with its last reference
		model.dispose();
		await timeout(0);
		assert.strictEqual(accessor.textFileService.files.get(resource), undefined);
	});

	for (const defaultBinaryEditor of [undefined, 'test.otherEditor']) {
		test(`rejects a binary file when the default binary editor is ${defaultBinaryEditor}`, async () => {
			const { instantiationService, accessor } = createServices(defaultBinaryEditor);

			await assert.rejects(
				CustomTextEditorModel.create(instantiationService, viewType, resource),
				(error: TextFileOperationError) => error.textFileOperationResult === TextFileOperationResult.FILE_IS_BINARY
			);
			assert.strictEqual(accessor.textFileService.files.get(resource), undefined);
		});
	}
});
