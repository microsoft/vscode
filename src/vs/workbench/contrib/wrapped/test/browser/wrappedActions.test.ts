/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import '../../browser/wrapped.contribution.js';
import { OPEN_WRAPPED_COMMAND_ID, renderWrappedCard } from '../../browser/wrappedCard.js';
import { WrappedEditor, WrappedEditorInput } from '../../browser/wrappedEditor.js';
import { wrappedEnabledSetting } from '../../common/wrappedConfiguration.js';

suite('VS Code Wrapped opening', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let configurationService: TestConfigurationService;
	setup(() => {
		configurationService = new TestConfigurationService({ [wrappedEnabledSetting]: true });
		store.add(configurationService.onDidChangeConfigurationEmitter);
	});
	teardown(() => sinon.restore());

	function runOpenCommand(instantiationService: TestInstantiationService) {
		instantiationService.stub(IConfigurationService, configurationService);
		return instantiationService.invokeFunction(CommandsRegistry.getCommand(OPEN_WRAPPED_COMMAND_ID)!.handler);
	}

	async function setEnabled(enabled: boolean) {
		await configurationService.setUserConfiguration(wrappedEnabledSetting, enabled);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([wrappedEnabledSetting]),
			change: { keys: [wrappedEnabledSetting], overrides: [] },
			affectsConfiguration: key => key === wrappedEnabledSetting,
		});
	}

	test('reuses the editor without opening a redundant sidebar and restarts the recap, whether or not AI is enabled', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const editor = sinon.createStubInstance(WrappedEditor);
		const input = store.add(WrappedEditorInput.instance);
		const calls: string[] = [];
		const openEditor = sinon.stub().callsFake(async () => {
			calls.push('editor');
			return editor;
		});
		instantiationService.stub(IEditorService, { openEditor });
		const openView = sinon.stub().resolves(null);
		instantiationService.stub(IViewsService, { openView });
		instantiationService.stub(IWorkbenchLayoutService, {
			setPartHidden: (hidden, part) => {
				assert.deepStrictEqual([hidden, part], [true, Parts.SIDEBAR_PART]);
				calls.push('hideSidebar');
			},
		});
		editor.restart.callsFake(() => calls.push('restart'));
		await runOpenCommand(instantiationService);

		assert.deepStrictEqual({ calls, editorArgs: openEditor.args, sidebarOpenCalls: openView.callCount },
			{ calls: ['editor', 'hideSidebar', 'restart'], editorArgs: [[input, { pinned: true, revealIfOpened: true }]], sidebarOpenCalls: 0 });
	});
	test('does not change the sidebar if opening the editor is cancelled', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		store.add(WrappedEditorInput.instance);
		instantiationService.stub(IEditorService, { openEditor: async () => undefined });
		const setPartHidden = sinon.stub();
		instantiationService.stub(IWorkbenchLayoutService, { setPartHidden });

		await runOpenCommand(instantiationService);

		assert.strictEqual(setPartHidden.callCount, 0);
	});

	test('does not open an editor when Wrapped is disabled', async () => {
		await setEnabled(false);
		const instantiationService = store.add(new TestInstantiationService());
		const openEditor = sinon.stub();
		instantiationService.stub(IEditorService, { openEditor });

		await runOpenCommand(instantiationService);

		assert.strictEqual(openEditor.callCount, 0);
	});

	test('closes the tab without starting the recap if Wrapped is disabled during opening', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const editor = sinon.createStubInstance(WrappedEditor);
		const tab = { editor: store.add(WrappedEditorInput.instance), groupId: 1 };
		const opening = new DeferredPromise<typeof editor>();
		const closeEditors = sinon.stub().resolves();
		const openEditor = sinon.stub().returns(opening.p);
		instantiationService.stub(IEditorService, { openEditor, getEditors: () => [tab], closeEditors });
		const setPartHidden = sinon.stub();
		instantiationService.stub(IWorkbenchLayoutService, { setPartHidden });

		const command = runOpenCommand(instantiationService);
		await setEnabled(false);
		await opening.complete(editor);
		await command;

		assert.deepStrictEqual({ closed: closeEditors.args, sidebarChanges: setPartHidden.callCount, restarts: editor.restart.callCount },
			{ closed: [[[tab]]], sidebarChanges: 0, restarts: 0 });
	});

	test('already rendered launch cards follow the setting without replacing neighboring content', async () => {
		await setEnabled(false);
		const container = mainWindow.document.createElement('div');
		const otherContent = container.appendChild(mainWindow.document.createElement('p'));
		store.add(renderWrappedCard(container, new class extends mock<ICommandService>() { }, configurationService, () => { }));

		const cardCounts = [container.querySelectorAll('.welcome-wrapped-card').length];
		for (const enabled of [true, false, true]) {
			await setEnabled(enabled);
			cardCounts.push(container.querySelectorAll('.welcome-wrapped-card').length);
		}

		assert.deepStrictEqual({ cardCounts, neighborPreserved: container.lastElementChild === otherContent },
			{ cardCounts: [0, 1, 0, 1], neighborPreserved: true });
	});
});
