/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ChatAIDisabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { EditorsOrder } from '../../../../../workbench/common/editor.js';
import { EditorService } from '../../../../../workbench/services/editor/browser/editorService.js';
import { IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { createEditorPart, registerTestEditor, TestFileEditorInput, workbenchInstantiationService, workbenchTeardown } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { CustomizationsPanelEnablement } from '../../browser/customizationsPanel.contribution.js';
import { CustomizationsPanelInput, CustomizationsPanelInputSerializer } from '../../browser/customizationsPanelInput.js';
import { MCP_SERVERS_PANEL_ENABLED_SETTING, OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID } from '../../common/customizationsPanelConstants.js';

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

		await service.invokeFunction(accessor => CommandsRegistry.getCommand(OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID)!.handler(accessor));
		await part.activeGroup.openEditor(disposables.add(new TestFileEditorInput(URI.file('/repo/README.md'), TEST_FILE_INPUT_ID)), { pinned: false });

		const group = part.activeGroup;
		assert.deepStrictEqual(group.getEditors(EditorsOrder.SEQUENTIAL).map(editor => ({ typeId: editor.typeId, pinned: group.isPinned(editor) })), [
			{ typeId: CustomizationsPanelInput.ID, pinned: true },
			{ typeId: TEST_FILE_INPUT_ID, pinned: false },
		]);
	});

	test('closes the panel when it or AI features are turned off, and restores it only while it is allowed', async () => {
		const service = instantiationService = workbenchInstantiationService(undefined, disposables);
		const part = await createEditorPart(service, disposables);
		service.stub(IEditorGroupsService, part);
		service.stub(IEditorService, disposables.add(service.createInstance(EditorService, undefined)));
		const configurationService = service.get(IConfigurationService) as TestConfigurationService;
		disposables.add(service.createInstance(CustomizationsPanelEnablement));
		const snapshot = () => {
			const input = new CustomizationsPanelInputSerializer().deserialize(service);
			input?.dispose();
			return { restores: !!input, editors: part.activeGroup.getEditors(EditorsOrder.SEQUENTIAL).map(editor => editor.typeId) };
		};
		const open = () => service.invokeFunction(accessor => CommandsRegistry.getCommand(OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID)!.handler(accessor));
		const change = async (key: string, value: boolean) => {
			await configurationService.setUserConfiguration(key, value);
			const closed = Event.toPromise(part.activeGroup.onDidCloseEditor);
			configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (affected: string) => affected === key }));
			await closed;
		};

		await configurationService.setUserConfiguration(MCP_SERVERS_PANEL_ENABLED_SETTING, true);
		await open();
		const on = snapshot();
		await change(MCP_SERVERS_PANEL_ENABLED_SETTING, false);
		const off = snapshot();

		await configurationService.setUserConfiguration(MCP_SERVERS_PANEL_ENABLED_SETTING, true);
		await open();
		await change(ChatAIDisabledSettingId, true);
		const aiOff = snapshot();

		assert.deepStrictEqual({ on, off, aiOff }, {
			on: { restores: true, editors: [CustomizationsPanelInput.ID] },
			off: { restores: false, editors: [] },
			aiOff: { restores: false, editors: [] },
		});
	});
});
