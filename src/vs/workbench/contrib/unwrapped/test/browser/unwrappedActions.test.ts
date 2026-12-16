/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { $, append } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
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
import { IActiveEditorChangeEvent } from '../../../../common/editor.js';
import { IEditorGroup, IEditorGroupsService, IEditorPart } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IPartVisibilityChangeEvent, IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import { IChatWidget } from '../../../chat/browser/chat.js';
import { ChatInputPart } from '../../../chat/browser/widget/input/chatInputPart.js';
import { ChatAgentLocation } from '../../../chat/common/constants.js';
import '../../browser/unwrapped.contribution.js';
import { OPEN_UNWRAPPED_COMMAND_ID, renderUnwrappedCard } from '../../browser/unwrappedCard.js';
import { UnwrappedChatWelcome } from '../../browser/unwrappedChatWelcome.js';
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

	function runOpenCommand(instantiationService: TestInstantiationService, options?: { entrance: 'mirage' }) {
		instantiationService.stub(IConfigurationService, configurationService);
		return instantiationService.invokeFunction(CommandsRegistry.getCommand(OPEN_UNWRAPPED_COMMAND_ID)!.handler, options);
	}

	function bannerServices(root: HTMLElement, reduced = true) {
		const services = store.add(new TestInstantiationService());
		const executeCommand = sinon.stub().resolves();
		const commands = services.stub(ICommandService, { executeCommand });
		services.stub(IConfigurationService, configurationService);
		services.stub(IWorkbenchLayoutService, { getContainer: () => root });
		services.stub(IThemeService, { getColorTheme: () => new TestColorTheme(), onDidColorThemeChange: Event.None });
		services.stub(IAccessibilityService, new class extends TestAccessibilityService {
			override isMotionReduced() { return reduced; }
		});
		return { services, commands, executeCommand };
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

	test('mirage restores split editors and only the parts it still owns when the story closes', async () => {
		await setEnabled(true, unwrappedImmersiveSetting);
		const services = store.add(new TestInstantiationService());
		const input = store.add(UnwrappedEditorInput.instance);
		const active = store.add(new Emitter<IActiveEditorChangeEvent>());
		const group = upcastPartial<IEditorGroup>({ activeEditor: input, onDidActiveEditorChange: active.event, onWillDispose: Event.None });
		const visible = new Set([Parts.PANEL_PART, Parts.CHAT_PART, Parts.AUXILIARYBAR_PART]);
		let visibleAtSplitRestore: Set<Parts> | undefined;
		let maximized = false;
		const part = upcastPartial<IEditorPart>({
			count: 2, hasMaximizedGroup: () => maximized, onDidChangeGroupMaximized: Event.None,
			toggleMaximizeGroup: () => {
				maximized = !maximized;
				if (!maximized) {
					visibleAtSplitRestore = new Set(visible);
				}
			},
		});
		services.stub(IEditorGroupsService, { mainPart: part, getPart: () => part });
		const editor = Object.assign(sinon.createStubInstance(UnwrappedEditor), { group });
		services.stub(IEditorService, { openEditor: sinon.stub().resolves(editor) });
		const visibility = store.add(new Emitter<IPartVisibilityChangeEvent>());
		const maximizeChat = sinon.stub().returns(true);
		services.stub(IWorkbenchLayoutService, {
			isVisible: id => visible.has(id),
			setPartHidden: (hide, id) => hide ? visible.delete(id) : visible.add(id),
			isAuxiliaryBarMaximized: () => true, setAuxiliaryBarMaximized: maximizeChat,
			hasChatPart: () => true, onDidChangeChatPartVisibility: Event.None, onDidChangePartVisibility: visibility.event,
		});
		await runOpenCommand(services, { entrance: 'mirage' });
		const during = { maximized, visible: [...visible] };
		visibility.fire({ partId: Parts.PANEL_PART, visible: true });
		visibility.fire({ partId: Parts.PANEL_PART, visible: false });
		input.dispose();
		const early = maximizeChat.called;
		active.fire({ editor: undefined });
		const restored = new Set([Parts.CHAT_PART, Parts.AUXILIARYBAR_PART]);
		assert.deepStrictEqual({ during, maximized, visible, visibleAtSplitRestore, early, maximizeChat: maximizeChat.args }, {
			during: { maximized: true, visible: [] }, maximized: false, visible: restored, visibleAtSplitRestore: restored,
			early: false, maximizeChat: [[true]],
		});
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

	test('the mounted banner handles Enter before Chat and disconnects its action on opt-out', async () => {
		const container = mainWindow.document.createElement('div');
		const { services, commands, executeCommand } = bannerServices(container);
		const neighbor = container.appendChild(mainWindow.document.createElement('p'));
		store.add(renderUnwrappedCard(container, commands, configurationService, services, () => { }));
		await setEnabled(true, unwrappedImmersiveSetting);
		const banner = container.firstElementChild;
		assert.ok(banner instanceof mainWindow.HTMLButtonElement);
		const enter = new mainWindow.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true });
		banner.dispatchEvent(enter);
		await setEnabled(false, unwrappedImmersiveSetting);
		banner.click();
		assert.deepStrictEqual({
			calls: executeCommand.args,
			handled: enter.defaultPrevented,
			legacy: container.firstElementChild?.classList.contains('welcome-unwrapped-card'),
			neighbor: neighbor.previousElementSibling === container.firstElementChild,
		}, { calls: [[OPEN_UNWRAPPED_COMMAND_ID, { entrance: 'mirage' }]], handled: true, legacy: true, neighbor: true });
	});

	test('stacked sessions reserve space for the same banner and release it outside the empty chat', async () => {
		await setEnabled(true, unwrappedImmersiveSetting);
		const pane = $('.chat-viewpane.has-sessions-control.sessions-control-orientation-stacked');
		const { services } = bannerServices(pane);
		const domNode = append(pane, $('.interactive-session'));
		const welcome = append(domNode, $('.chat-welcome-content-item'));
		const stack = append(domNode, $('.interactive-input-part'));
		const anchor = append(stack, $('.chat-input-persistent-content'));
		const widget = upcastPartial<IChatWidget>({
			domNode, location: ChatAgentLocation.Chat, onDidChangeActiveInputEditor: Event.None,
			inputPart: upcastPartial<ChatInputPart>({ element: stack, persistentContentContainerElement: anchor }),
		});
		const visible = observableValue('visible', true);
		const contribution = store.add(services.createInstance(UnwrappedChatWelcome));
		store.add(contribution.render(welcome, { widget, visible }));
		const banner = anchor.nextElementSibling;
		assert.ok(banner instanceof mainWindow.HTMLButtonElement);
		pane.classList.remove('has-sessions-control');
		await Promise.resolve();
		const atTop = welcome.firstElementChild === banner;
		pane.classList.add('has-sessions-control');
		await Promise.resolve();
		const stacked = anchor.nextElementSibling === banner;
		visible.set(false, undefined);
		assert.deepStrictEqual({ atTop, stacked, released: !stack.contains(banner) }, { atTop: true, stacked: true, released: true });
	});

	test('disposing during a double activation cancels the flood and restores the host filter', async () => {
		await setEnabled(true, unwrappedImmersiveSetting);
		const root = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add(toDisposable(() => root.remove()));
		const panel = root.appendChild(mainWindow.document.createElement('div'));
		panel.className = 'part';
		panel.style.filter = 'contrast(1.2)';
		const { services, commands, executeCommand } = bannerServices(root, false);
		const card = store.add(renderUnwrappedCard(panel, commands, configurationService, services, () => { }));
		const banner = panel.firstElementChild;
		assert.ok(banner instanceof mainWindow.HTMLButtonElement);
		banner.click();
		banner.click();
		const during = root.childElementCount;
		card.dispose();
		await Promise.resolve();
		assert.deepStrictEqual({ during, after: root.childElementCount, filter: panel.style.filter, calls: executeCommand.callCount },
			{ during: 2, after: 1, filter: 'contrast(1.2)', calls: 0 });
	});
});
