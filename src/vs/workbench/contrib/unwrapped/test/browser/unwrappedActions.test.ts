/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { TestColorTheme } from '../../../../../platform/theme/test/common/testThemeService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import '../../browser/unwrapped.contribution.js';
import { OPEN_UNWRAPPED_COMMAND_ID, renderUnwrappedCard } from '../../browser/unwrappedCard.js';
import { UnwrappedEditor, UnwrappedEditorInput } from '../../browser/unwrappedEditor.js';
import { legacyUnwrappedEnabledSettings, UnwrappedEnabled, unwrappedEnabledSetting, unwrappedImmersiveSetting } from '../../common/unwrappedConfiguration.js';

suite('VS Code Unwrapped opening', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let configurationService: TestConfigurationService;
	setup(() => {
		configurationService = new TestConfigurationService({ [unwrappedEnabledSetting]: true });
		store.add(configurationService.onDidChangeConfigurationEmitter);
	});
	teardown(() => sinon.restore());

	function runOpenCommand(instantiationService: TestInstantiationService) {
		instantiationService.stub(IConfigurationService, configurationService);
		return instantiationService.invokeFunction(CommandsRegistry.getCommand(OPEN_UNWRAPPED_COMMAND_ID)!.handler);
	}

	async function setEnabled(enabled: boolean, setting = unwrappedEnabledSetting) {
		await configurationService.setUserConfiguration(setting, enabled);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([setting]),
			change: { keys: [setting], overrides: [] },
			affectsConfiguration: key => key === setting,
		});
	}

	test('reuses the editor without opening a redundant sidebar and restarts the recap, whether or not AI is enabled', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const editor = sinon.createStubInstance(UnwrappedEditor);
		const input = store.add(UnwrappedEditorInput.instance);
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
		store.add(UnwrappedEditorInput.instance);
		instantiationService.stub(IEditorService, { openEditor: async () => undefined });
		const setPartHidden = sinon.stub();
		instantiationService.stub(IWorkbenchLayoutService, { setPartHidden });

		await runOpenCommand(instantiationService);

		assert.strictEqual(setPartHidden.callCount, 0);
	});

	test('does not open an editor when Unwrapped is disabled', async () => {
		await setEnabled(false);
		const instantiationService = store.add(new TestInstantiationService());
		const openEditor = sinon.stub();
		instantiationService.stub(IEditorService, { openEditor });

		await runOpenCommand(instantiationService);

		assert.strictEqual(openEditor.callCount, 0);
	});

	for (const legacySetting of legacyUnwrappedEnabledSettings) {
		test(`honors an opt-out in ${legacySetting} before the setting is migrated`, async () => {
			const contextKeys = store.add(new ContextKeyService(configurationService));
			const initiallyEnabled = contextKeys.contextMatchesRules(UnwrappedEnabled);
			await configurationService.setUserConfiguration(legacySetting, false);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([legacySetting]),
				change: { keys: [legacySetting], overrides: [] },
				affectsConfiguration: key => key === legacySetting,
			});
			const instantiationService = store.add(new TestInstantiationService());
			const openEditor = sinon.stub();
			instantiationService.stub(IEditorService, { openEditor });
			await runOpenCommand(instantiationService);

			assert.deepStrictEqual([initiallyEnabled, contextKeys.contextMatchesRules(UnwrappedEnabled), openEditor.callCount], [true, false, 0]);
		});
	}

	test('closes the tab without starting the recap if Unwrapped is disabled during opening', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const editor = sinon.createStubInstance(UnwrappedEditor);
		const tab = { editor: store.add(UnwrappedEditorInput.instance), groupId: 1 };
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
		store.add(renderUnwrappedCard(container, new class extends mock<ICommandService>() { }, configurationService, store.add(new TestInstantiationService()), () => { }));

		const cards = container.getElementsByClassName('welcome-unwrapped-card');
		const cardCounts = [cards.length];
		for (const enabled of [true, false, true]) {
			await setEnabled(enabled);
			cardCounts.push(cards.length);
		}

		assert.deepStrictEqual({ cardCounts, neighborPreserved: container.lastElementChild === otherContent },
			{ cardCounts: [0, 1, 0, 1], neighborPreserved: true });
	});

	test('switches a mounted card to a single banner target and disconnects its action on opt-out', async () => {
		const services = store.add(new TestInstantiationService());
		const executeCommand = sinon.stub().resolves();
		const commands = services.stub(ICommandService, { executeCommand });
		services.stub(IThemeService, { getColorTheme: () => new TestColorTheme(), onDidColorThemeChange: Event.None });
		services.stub(IAccessibilityService, new TestAccessibilityService());
		const container = mainWindow.document.createElement('div');
		const neighbor = container.appendChild(mainWindow.document.createElement('p'));
		store.add(renderUnwrappedCard(container, commands, configurationService, services, () => { }));
		await setEnabled(true, unwrappedImmersiveSetting);
		const banner = container.firstElementChild;
		assert.ok(banner instanceof mainWindow.HTMLButtonElement);
		banner.click();
		await setEnabled(false, unwrappedImmersiveSetting);
		banner.click();
		assert.deepStrictEqual({
			calls: executeCommand.args,
			legacy: container.firstElementChild?.classList.contains('welcome-unwrapped-card'),
			neighbor: neighbor.previousElementSibling === container.firstElementChild,
		}, { calls: [[OPEN_UNWRAPPED_COMMAND_ID, { entrance: 'mirage' }]], legacy: true, neighbor: true });
	});
});
