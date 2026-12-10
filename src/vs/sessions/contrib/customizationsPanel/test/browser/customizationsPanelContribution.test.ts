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
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IsSessionsWindowContext } from '../../../../../workbench/common/contextkeys.js';
import { EditorsOrder } from '../../../../../workbench/common/editor.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { DesktopLayoutContext, IsPhoneLayoutContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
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

	async function createWorkbench(settings: Record<string, unknown>) {
		const configurationService = new TestConfigurationService(settings);
		const contextKeyService = disposables.add(new ContextKeyService(configurationService));
		const service = instantiationService = workbenchInstantiationService({
			configurationService: () => configurationService,
			contextKeyService: () => contextKeyService,
		}, disposables);
		const chatEnabled = ChatContextKeys.enabled.bindTo(contextKeyService);
		const phoneLayout = IsPhoneLayoutContext.bindTo(contextKeyService);
		chatEnabled.set(true);
		IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		DesktopLayoutContext.bindTo(contextKeyService).set(true);
		const part = await createEditorPart(service, disposables);
		service.stub(IEditorGroupsService, part);
		service.stub(IEditorService, disposables.add(service.createInstance(EditorService, undefined)));
		const open = () => service.invokeFunction(accessor => CommandsRegistry.getCommand(OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID)!.handler(accessor));
		const set = async (key: string, value: boolean) => {
			await configurationService.setUserConfiguration(key, value);
			configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([key]), affectsConfiguration: (affected: string) => affected === key }));
		};
		return { service, part, open, set, chatEnabled, phoneLayout };
	}

	test('opens the panel as a tab that a file opened in preview does not replace', async () => {
		const { part, open } = await createWorkbench({ [MCP_SERVERS_PANEL_ENABLED_SETTING]: true });

		await open();
		await part.activeGroup.openEditor(disposables.add(new TestFileEditorInput(URI.file('/repo/README.md'), TEST_FILE_INPUT_ID)), { pinned: false });

		const group = part.activeGroup;
		assert.deepStrictEqual(group.getEditors(EditorsOrder.SEQUENTIAL).map(editor => ({ typeId: editor.typeId, pinned: group.isPinned(editor) })), [
			{ typeId: CustomizationsPanelInput.ID, pinned: true },
			{ typeId: TEST_FILE_INPUT_ID, pinned: false },
		]);
	});

	test('does not open the panel when invoked directly while it is unavailable', async () => {
		const { part, open, set, chatEnabled, phoneLayout } = await createWorkbench({});
		const openAndList = async () => {
			await open();
			return part.activeGroup.getEditors(EditorsOrder.SEQUENTIAL).map(editor => editor.typeId);
		};

		const settingOff = await openAndList();
		await set(MCP_SERVERS_PANEL_ENABLED_SETTING, true);
		chatEnabled.set(false);
		const aiOff = await openAndList();
		chatEnabled.set(true);
		phoneLayout.set(true);
		const phone = await openAndList();
		phoneLayout.set(false);
		const available = await openAndList();

		assert.deepStrictEqual({ settingOff, aiOff, phone, available }, {
			settingOff: [],
			aiOff: [],
			phone: [],
			available: [CustomizationsPanelInput.ID],
		});
	});

	test('closes the panel when it or AI features are turned off, and restores it only while it is allowed', async () => {
		const { service, part, open, set } = await createWorkbench({});
		disposables.add(service.createInstance(CustomizationsPanelEnablement));
		const snapshot = () => {
			const input = new CustomizationsPanelInputSerializer().deserialize(service);
			input?.dispose();
			return { restores: !!input, editors: part.activeGroup.getEditors(EditorsOrder.SEQUENTIAL).map(editor => editor.typeId) };
		};
		const change = async (key: string, value: boolean) => {
			const closed = Event.toPromise(part.activeGroup.onDidCloseEditor);
			await set(key, value);
			await closed;
		};

		await set(MCP_SERVERS_PANEL_ENABLED_SETTING, true);
		await open();
		const on = snapshot();
		await change(MCP_SERVERS_PANEL_ENABLED_SETTING, false);
		const off = snapshot();

		await set(MCP_SERVERS_PANEL_ENABLED_SETTING, true);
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
