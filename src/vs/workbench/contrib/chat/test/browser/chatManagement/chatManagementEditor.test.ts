/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Disposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { MockScopableContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import { MoveModalEditorToMainWindowAction } from '../../../../../browser/parts/editor/editorCommands.js';
import { EditorExtensions, IEditorFactoryRegistry } from '../../../../../common/editor.js';
import { IAuxiliaryWindowService } from '../../../../../services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { IEditorGroupsService } from '../../../../../services/editor/common/editorGroupsService.js';
import { createEditorParts, TestEditorGroupView, workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import '../../../browser/chatManagement/chatManagement.contribution.js';
import { ModelsManagementEditor } from '../../../browser/chatManagement/chatManagementEditor.js';
import { ModelsManagementEditorInput } from '../../../browser/chatManagement/chatManagementEditorInput.js';
import { ChatModelsWidget } from '../../../browser/chatManagement/chatModelsWidget.js';
import { SessionType } from '../../../common/chatSessionsService.js';

class TestModelsWidget extends Disposable {

	readonly element = document.createElement('div');
	sessionType: string | undefined;
	renderedSessionType: string | undefined;

	setSessionType(sessionType: string | undefined): void {
		this.sessionType = sessionType;
	}

	render(): void {
		this.renderedSessionType = this.sessionType;
	}

	layout(): void { }
	focusSearch(): void { }
}

suite('ModelsManagementEditor', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let instantiationService: ReturnType<typeof workbenchInstantiationService>;

	setup(() => {
		instantiationService = workbenchInstantiationService({ contextKeyService: service => service.createInstance(MockScopableContextKeyService) }, store);
		instantiationService.invokeFunction(accessor => Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).start(accessor));
	});

	function stubWidget(): TestModelsWidget {
		const widget = store.add(new TestModelsWidget());
		instantiationService.stubInstance(ChatModelsWidget, widget);
		return widget;
	}

	test('transfers the updated harness scope to the main editor pane when docking', async () => {
		instantiationService.stub(IAuxiliaryWindowService, new class extends mock<IAuxiliaryWindowService>() { override getWindow() { return undefined; } }());
		const parts = await createEditorParts(instantiationService, store.add(new DisposableStore()));
		instantiationService.stub(IEditorGroupsService, parts);
		const modal = await parts.createModalEditorPart();
		const input = store.add(new ModelsManagementEditorInput(SessionType.AgentHostCopilot));
		const modalWidget = stubWidget();
		const modalPane = await modal.activeGroup.openEditor(input, { pinned: true });
		assert.ok(modalPane instanceof ModelsManagementEditor);
		assert.strictEqual(modalWidget.renderedSessionType, SessionType.AgentHostCopilot);

		const newScope = store.add(new ModelsManagementEditorInput(SessionType.AgentHostCodex));
		const reopenedPane = await modal.activeGroup.openEditor(newScope, { pinned: true });
		assert.strictEqual(reopenedPane, modalPane);
		modalPane.setSessionType(SessionType.AgentHostCodex);
		assert.strictEqual(modalWidget.sessionType, SessionType.AgentHostCodex);

		const mainWidget = stubWidget();
		const moved = await instantiationService.invokeFunction(accessor => new MoveModalEditorToMainWindowAction().run(accessor));
		const mainPane = await parts.mainPart.activeGroup.openEditor(input);
		assert.deepStrictEqual({ moved, hasNewPane: mainPane instanceof ModelsManagementEditor && mainPane !== modalPane, sameInput: mainPane?.input === input, sessionType: mainWidget.renderedSessionType }, {
			moved: true, hasNewPane: true, sameInput: true, sessionType: SessionType.AgentHostCodex,
		});
	});

	test('restores the current harness scope from serialized input and clears it for legacy input', async () => {
		stubWidget();
		const pane = store.add(instantiationService.createInstance(ModelsManagementEditor, new TestEditorGroupView(0)));
		pane.create(document.createElement('div'));
		const input = store.add(new ModelsManagementEditorInput());
		await pane.setInput(input, undefined, { newInGroup: true }, CancellationToken.None);
		pane.setSessionType(SessionType.AgentHostCopilot);

		const serializer = Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).getEditorSerializer(input);
		assert.ok(serializer);
		const serialized = serializer.serialize(input);
		assert.ok(typeof serialized === 'string');
		const restored = serializer.deserialize(instantiationService, serialized);
		assert.ok(restored instanceof ModelsManagementEditorInput);

		const widget = stubWidget();
		const restoredPane = store.add(instantiationService.createInstance(ModelsManagementEditor, new TestEditorGroupView(1)));
		restoredPane.create(document.createElement('div'));
		await restoredPane.setInput(store.add(restored), undefined, { newInGroup: true }, CancellationToken.None);
		assert.strictEqual(widget.renderedSessionType, SessionType.AgentHostCopilot);

		const legacy = serializer.deserialize(instantiationService, '');
		assert.ok(legacy instanceof ModelsManagementEditorInput);
		restoredPane.clearInput();
		await restoredPane.setInput(store.add(legacy), undefined, { newInGroup: true }, CancellationToken.None);
		assert.strictEqual(widget.renderedSessionType, undefined);
	});
});
