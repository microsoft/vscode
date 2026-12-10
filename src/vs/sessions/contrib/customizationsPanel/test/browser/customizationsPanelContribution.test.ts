/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { EditorsOrder } from '../../../../../workbench/common/editor.js';
import { EditorService } from '../../../../../workbench/services/editor/browser/editorService.js';
import { IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { createEditorPart, registerTestEditor, TestFileEditorInput, workbenchInstantiationService, workbenchTeardown } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { CustomizationsPanelInput } from '../../browser/customizationsPanelInput.js';
import '../../browser/customizationsPanel.contribution.js';

suite('Customizations panel contribution', () => {

	const TEST_FILE_INPUT_ID = 'customizationsPanelTestFileInput';
	const disposables = new DisposableStore();
	let instantiationService: TestInstantiationService | undefined;

	setup(() => {
		disposables.add(registerTestEditor(CustomizationsPanelInput.EDITOR_ID, [new SyncDescriptor(CustomizationsPanelInput)]));
		disposables.add(registerTestEditor('customizationsPanelTestFileEditor', [new SyncDescriptor(TestFileEditorInput)], TEST_FILE_INPUT_ID));
	});

	teardown(async () => {
		if (instantiationService) {
			await workbenchTeardown(instantiationService);
			instantiationService = undefined;
		}
		disposables.clear();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	test('opens the panel as a tab that a file opened in preview does not replace', async () => {
		const service = instantiationService = workbenchInstantiationService(undefined, disposables);
		const part = await createEditorPart(service, disposables);
		service.stub(IEditorGroupsService, part);
		service.stub(IEditorService, disposables.add(service.createInstance(EditorService, undefined)));

		await service.invokeFunction(accessor => CommandsRegistry.getCommand('sessions.customizationsPanel.open')!.handler(accessor));
		await part.activeGroup.openEditor(disposables.add(new TestFileEditorInput(URI.file('/repo/README.md'), TEST_FILE_INPUT_ID)), { pinned: false });

		const group = part.activeGroup;
		assert.deepStrictEqual(group.getEditors(EditorsOrder.SEQUENTIAL).map(editor => ({ typeId: editor.typeId, pinned: group.isPinned(editor) })), [
			{ typeId: CustomizationsPanelInput.ID, pinned: true },
			{ typeId: TEST_FILE_INPUT_ID, pinned: false },
		]);
	});
});
